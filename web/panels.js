// SPDX-License-Identifier: MIT

// The inspector: one panel for each structure, field by field.

import { el, svg } from "./elements.js";
import { HOSTS, hex, kilobytes, OPCODES, OPERATIONS, packetName, percent, PHASES, plural, size, STATUSES, SYNDROMES, WAITING } from "./words.js";

const PSN_MASK = 0xffffff;
const section = (title, hint, ...body) => el("section", { class: "rs-section" }, el("h4", {}, title, hint && el("span", {}, hint)), body);
const empty = (text) => el("p", { class: "rs-empty" }, text);

/** Labelled values. A third entry says why a value should not be read. */
const fields = (rows) => el("dl", { class: "rs-fields" }, rows.filter(Boolean).map(([name, value, off]) => el("div", { class: off ? "rs-off" : null, title: off || null }, el("dt", {}, name), el("dd", {}, String(value)))));

/** A structure drawn as consecutive segments, each with its length. */
const layout = (segments) => el("div", { class: "rs-layout" }, segments.filter(Boolean).map(([name, bytes, rows, role]) =>
  el("div", { class: `rs-segment rs-${role ?? "path"}` }, el("h5", {}, name, el("span", {}, bytes)), rows.length > 0 && fields(rows))));

function table(heads, rows) {
  return el("div", { class: "rs-scroll" }, el("table", {},
    el("thead", {}, el("tr", {}, heads.map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, rows.map((row) => el("tr", { class: row.bad ? "rs-bad-row" : null }, row.cells.map((c) => el("td", {}, String(c))))))));
}

const yes = (flag) => (flag ? 1 : 0);

// A READ is one request, however many packets of data it asks for.
const progress = (w) => (w.operation === "read" ? (w.packets_built > 0 ? "requested" : "not requested yet") : `${w.packets_built} of ${plural(w.packets, "packet")} built`);

function wqe({ host }) {
  const queues = [];
  const one = (w) => {
    const far = w.operation !== "send";
    return el("details", { class: "rs-entry", open: w === host.sends[0] },
      el("summary", {}, `WQE ${w.id}`, el("span", {}, `${OPERATIONS[w.operation]}, ${progress(w)}`)),
      layout([
        ["Control segment", "16 B", [["opcode", OPERATIONS[w.operation]], ["wqe_index", w.index], ["qpn", hex(host.qp.number, 6)], ["size (16 B units)", far ? 3 : 2],
          ["signaled", yes(w.signaled)], ["fence", yes(w.fence)], w.operation === "write_imm" && ["immediate", hex(w.immediate, 8)]]],
        far && ["Remote address segment", "16 B", [["raddr", hex(w.remote_addr, 8)], ["rkey", hex(w.remote_key, 8)]], "host"],
        ["Data segment", "16 B", [["addr", hex(w.local_addr, 8)], ["lkey", hex(w.local_key, 8)], ["byte_count", w.len]], "state"],
      ]));
  };
  queues.push(section("Send queue", `producer ${host.qp.sends_posted}, done ${host.qp.sends_posted - host.sends.length}`, host.sends.length ? host.sends.map(one) : empty("No work request is posted and unfinished.")));
  queues.push(section("Receive queue", `producer ${host.qp.receives_posted}, used ${host.qp.receives_posted - host.receives.length}`, host.receives.length
    ? table(["WQE", "index", "addr", "lkey", "byte_count"], host.receives.map((w) => ({ cells: [w.id, w.index, hex(w.addr, 8), hex(w.key, 8), w.len] })))
    : empty("No receive is posted. A SEND that arrived now would draw an RNR NAK.")));
  return queues;
}

const CQE_OPCODES = { send: "SEND", write: "RDMA_WRITE", write_imm: "RDMA_WRITE", read: "RDMA_READ" };

function cqe({ state, host }) {
  const one = (c, i) => {
    const bad = c.status !== "success" ? "Not defined when the status is an error" : null;
    const received = c.operation === "recv";
    return el("details", { class: `rs-entry${bad ? " rs-bad-row" : ""}`, open: i === 0 },
      el("summary", {}, `CQE ${c.index}`, el("span", {}, `WQE ${c.work_id}, ${STATUSES[c.status]}`)),
      layout([
        ["Always valid", "", [["wr_id", c.work_id], ["status", STATUSES[c.status]], ["qp_num", hex(host.qp.number, 6)], ["owner", c.owner]]],
        ["Valid on success", "", [["opcode", received ? (c.immediate === null ? "RECV" : "RECV_RDMA_WITH_IMM") : CQE_OPCODES[c.operation], bad], ["byte_len", c.bytes, bad],
          c.immediate !== null && ["imm_data", hex(c.immediate, 8), bad]], "state"],
      ]));
  };
  return [section("Completion queue", `${host.completions.length} of ${state.config.completions} used, ${host.qp.completions_written} written`,
    host.completions.length ? host.completions.map(one) : empty("No completion is waiting to be polled.")),
  host.completions_lost > 0 && el("p", { class: "rs-bad-text" }, `${plural(host.completions_lost, "completion")} lost: the queue was full.`)];
}

function mr({ host }) {
  return [section("Key table", `${host.regions.length} of 8`, host.regions.length === 0 ? empty("Nothing is registered.") : host.regions.map((r) =>
    el("details", { class: `rs-entry${r.valid ? "" : " rs-bad-row"}`, open: true },
      el("summary", {}, r.name, el("span", {}, r.valid ? "valid" : "deregistered")),
      layout([
        ["Key", "32 bits", [["lkey", hex(r.key, 8)], ["rkey", hex(r.key, 8)], ["table index", r.key >> 8], ["key byte", hex(r.key & 0xff, 2)]], "state"],
        ["Region", "", [["start", hex(r.addr, 8)], ["length", r.len], ["pd", r.domain]], "state"],
        ["Access flags", "", [["LOCAL_WRITE", yes(r.local_write)], ["REMOTE_WRITE", yes(r.remote_write)], ["REMOTE_READ", yes(r.remote_read)]], "state"],
      ]))))];
}

/** The sequence space as one host's sender and the other's receiver see it. */
function psnStrip(state, from) {
  const sender = state.hosts[from];
  const expected = state.hosts[1 - from].qp.expected_psn;
  const ahead = (a, b) => ((a - b + 0x1800000) & PSN_MASK) - 0x800000;
  const { next_psn, oldest_unacked, send_psn } = sender.qp;
  const used = ahead(next_psn, state.config.first_psn);
  const count = 40;
  const from0 = Math.max(0, Math.min(ahead(oldest_unacked, state.config.first_psn) - 6, used + 4 - count));
  const cells = Array.from({ length: count }, (_, i) => {
    const psn = (state.config.first_psn + Math.max(0, from0) + i) & PSN_MASK;
    let kind = "unsent";
    if (ahead(psn, oldest_unacked) < 0) kind = "done";
    else if (ahead(psn, next_psn) < 0) kind = ahead(psn, send_psn) >= 0 ? "again" : ahead(psn, expected) < 0 ? "landed" : "flying";
    return el("li", { class: `rs-psn-${kind}${psn === expected ? " rs-psn-expected" : ""}`, title: `PSN ${psn}: ${PSN_KINDS[kind]}${psn === expected ? "; the receiver expects this one next" : ""}` }, String(psn % 100).padStart(2, "0"));
  });
  return section(`PSN, ${HOSTS[from]} to ${HOSTS[1 - from]}`, `last two digits, from ${(state.config.first_psn + Math.max(0, from0)) & PSN_MASK}`, el("ol", { class: "rs-psns" }, cells));
}
const PSN_KINDS = { done: "acknowledged", landed: "received, not yet acknowledged", flying: "sent", again: "to be resent", unsent: "not sent yet" };
const psnKey = () => el("ul", { class: "rs-key" }, Object.entries(PSN_KINDS).map(([kind, text]) => el("li", {}, el("i", { class: `rs-psn-${kind}` }), text)), el("li", {}, el("i", { class: "rs-psn-expected" }), "expected next by the receiver"));

function psn({ state, host, h }) {
  const q = host.qp;
  return [
    psnStrip(state, h), psnKey(),
    section("Requester", q.waiting === null ? "sending" : WAITING[q.waiting][0], fields([
      ["oldest unacknowledged", q.oldest_unacked], ["sends next", q.send_psn], ["next new PSN", q.next_psn],
      ["retry timer", q.timer === null ? "off" : `expires at ${q.timer}`], ["retries left", `${q.retries_left} of ${state.config.retries}`],
      ["RNR retries left", state.config.rnr_retries === 7 ? "no limit" : `${q.receiver_retries_left} of ${state.config.rnr_retries}`],
      ["RNR back-off", q.wait_until === null ? "no" : `until ${q.wait_until}`],
    ])),
    section("Replay buffer", `${host.replay.length} of ${state.config.replay}`, host.replay.length ? table(["PSN", "WQE", "sent", "AckReq", "state"], host.replay.map((e) => ({
      bad: e.waiting_to_resend,
      cells: [e.span > 1 ? `${e.psn}–${(e.psn + e.span - 1) & PSN_MASK}` : e.psn, e.work_id, `${e.transmissions}×`, yes(e.ack_request), e.waiting_to_resend ? "to be resent" : "awaiting ACK"],
    }))) : empty("Nothing is unacknowledged.")),
    section("Responder", q.complained ? "NAK sent, waiting for that PSN" : null, fields([["expected PSN", q.expected_psn], ["MSN", q.msn], ["NAKs sent", host.counters.naks_sent]])),
    section("Answers waiting to leave", null, host.answers.length ? table(["answer", "PSN"], host.answers.map((a) => ({
      cells: a.acknowledge ? [SYNDROMES[a.acknowledge.syndrome][1], a.acknowledge.psn] : [`READ data, ${a.read.sent} of ${a.read.packets} sent`, (a.read.psn + a.read.sent) & PSN_MASK],
    }))) : empty("None.")),
    section("Counted so far", null, fields([["sent", host.counters.packets_sent], ["resent", host.counters.packets_resent], ["received", host.counters.packets_received], ["timeouts", host.counters.timeouts]])),
  ];
}

/** A value over time, as steps, with named levels across it. */
function chart(title, samples, read, top, show, levels = []) {
  const [w, h, left, right] = [520, 110, 56, 44];
  const last = Math.max(1, samples.at(-1)?.now ?? 1);
  const x = (now) => left + (now / last) * (w - left - right);
  const y = (value) => h - 18 - (Math.min(value, top) / top) * (h - 30);
  let d = "";
  samples.forEach((s, i) => { d += i === 0 ? `M${x(s.now)} ${y(read(s))}` : `H${x(s.now).toFixed(1)}V${y(read(s)).toFixed(1)}`; });
  const now = samples.at(-1);
  return section(title, now ? show(read(now)) : null, svg("svg", { viewBox: `0 0 ${w} ${h}`, class: "rs-chart", role: "img", "aria-label": `${title} over time, now ${now ? show(read(now)) : "nothing"}` },
    svg("line", { x1: left, x2: w - right, y1: y(0), y2: y(0), class: "rs-axis" }),
    [0, top].map((v) => svg("text", { x: left - 5, y: y(v) + 4, "text-anchor": "end" }, show(v))),
    svg("text", { x: left, y: h - 3 }, "0"), svg("text", { x: w - right, y: h - 3, "text-anchor": "end" }, `tick ${last}`),
    levels.filter(([, v]) => v <= top).map(([name, v, className]) => [svg("line", { x1: left, x2: w - right, y1: y(v), y2: y(v), class: `rs-level ${className}` }), svg("text", { x: w - right + 4, y: y(v) + 4, class: `rs-level-name ${className}` }, name)]),
    d && svg("path", { d, class: "rs-trace" })));
}

function dcqcn({ state, host, h, samples }) {
  const l = host.limiter;
  const limited = l.phase !== "unlimited";
  const c = state.config.congestion;
  const off = limited ? null : "Only kept while the rate is being held down";
  return [
    chart(`Sending rate of host ${HOSTS[h]}`, samples, (s) => s.rates[h], 65536, percent),
    section("Rate limiter (reaction point)", PHASES[l.phase], fields([
      ["current rate RC", percent(l.rate)], ["target rate RT", percent(l.target), off], ["alpha", (l.alpha / 65536).toFixed(3), off],
      ["timer steps T", `${l.timer_steps} of 5`, off], ["byte steps BC", `${l.byte_steps} of 5`, off],
      ["next step", limited ? `at ${l.timer}` : "none", off], ["bytes counted", limited ? `${l.bytes} of ${c.bytes}` : 0, off], ["rate cuts", l.cuts],
    ])),
    section("CNP generation (notification point)", c.enabled ? `at most one in ${c.notify_interval} ticks` : "off", fields([
      ["CE packets received", host.counters.congested_received], ["CNPs sent", host.counters.notifications_sent],
      ["CNP owed", yes(host.qp.notify)], ["next allowed", host.qp.notify_after === null || host.qp.notify_after <= state.now ? "now" : `at ${host.qp.notify_after}`],
    ])),
  ];
}

function switchPanel({ state, samples }) {
  const { marking, pausing, buffer, slowdown } = state.config;
  const levels = [marking.enabled && ["Kmin", marking.low, "rs-mark"], marking.enabled && ["Kmax", marking.high, "rs-mark"], pausing.enabled && ["XOFF", pausing.stop, "rs-stop"]].filter(Boolean);
  return [1, 0].filter((to) => to === 1 || state.ports[to].peak > 0).map((to) => {
    const port = state.ports[to];
    const top = Math.max(port.peak, ...levels.map(([, v]) => v), 4096) * 1.1;
    return [
      chart(`Queue towards host ${HOSTS[to]}`, samples, (s) => s.queues[to], top, kilobytes, levels),
      section(`Port towards host ${HOSTS[to]}`, slowdown[to] > 1 ? `1/${slowdown[to]} of line rate` : "line rate", fields([
        ["queued", `${port.bytes} B`], [`of it from ${HOSTS[1 - to]}`, `${port.from_peer} B`], ["buffer", `${buffer} B`], ["highest", `${port.peak} B`],
        ["marked CE", port.marked], ["dropped", port.dropped], ["PFC pauses sent", port.pauses], [`holding ${HOSTS[1 - to]} paused`, yes(port.pausing)],
      ])),
    ];
  }).concat([section("Thresholds", null, fields([
    ["ECN", marking.enabled ? `${size(marking.low)} to ${size(marking.high)}, up to ${marking.percent}%` : "off"],
    ["PFC", pausing.enabled ? `XOFF ${size(pausing.stop)}, XON ${size(pausing.go)}` : "off"],
  ]))]);
}

function packet({ state, chosen, onLose }) {
  const f = state.wire.find((flight) => flight.id === chosen);
  if (!f) return [empty(chosen === null ? "Choose a packet on a cable to see its headers, or to lose it." : "That packet has arrived. Choose another, or step back.")];
  if (f.frame !== "roce") return [section(`PFC ${f.frame === "pause" ? "pause" : "resume"} frame`, `to host ${HOSTS[1 - f.from]}`, layout([
    ["Ethernet", "14 B", [["dst", "01:80:C2:00:00:01"], ["EtherType", "0x8808"]], "host"],
    ["MAC control", "", [["opcode", "0x0101"], ["priority enable", "3 only"], ["quanta", f.frame === "pause" ? "until resumed" : 0]]],
  ]), empty("It works on one cable and one priority. Nothing in it names a queue pair."))];
  const p = f.packet;
  const cnp = p.opcode === "congestion_notification";
  const has = (name) => OPCODES[p.opcode][1].includes(name);
  const reth = ["write_first", "write_only", "write_only_imm", "read_request"].includes(p.opcode);
  const aeth = p.opcode === "acknowledge" || ["read_response_first", "read_response_last", "read_response_only"].includes(p.opcode);
  const lost = f.hop !== "in_switch";
  return [section(packetName(p), `${HOSTS[f.from]} to ${HOSTS[1 - f.from]}, ${f.wire_length} B on the wire`,
    layout([
      ["Ethernet", "14 B", [["EtherType", "0x0800"], ["priority", f.priority]], "host"],
      ["IPv4", "20 B", [["protocol", "17 (UDP)"], ["ECN", { not_capable: "00 Not-ECT", capable: "10 ECT(0)", congested: "11 CE" }[p.ecn]]], "host"],
      ["UDP", "8 B", [["dst port", 4791]], "host"],
      ["BTH", "12 B", [["opcode", `${hex(OPCODES[p.opcode][0], 2)} ${OPCODES[p.opcode][1]}`], ["PadCnt", f.pad], ["DestQP", hex(f.dest_qp, 6)], ["AckReq", yes(p.ack_request)], ["PSN", p.psn]]],
      reth && ["RETH", "16 B", [["virtual address", hex(p.remote_addr, 8)], ["R_Key", hex(p.key, 8)], ["DMA length", p.message_len]]],
      aeth && ["AETH", "4 B", [["syndrome", `${hex(SYNDROMES[p.syndrome][0], 2)} ${SYNDROMES[p.syndrome][1]}`], ["MSN", p.msn]]],
      has("Immediate") && ["ImmDt", "4 B", [["immediate", hex(p.immediate, 8)]]],
      cnp && ["Reserved", "16 B", []],
      p.payload_len > 0 && ["Payload", `${p.payload_len + f.pad} B`, [["data", `${p.payload_len} B`], ["pad", `${f.pad} B`]], "state"],
      ["ICRC", "4 B", []], ["Ethernet FCS", "4 B", [], "host"],
    ])),
  el("button", { type: "button", class: "rs-lose", disabled: !lost, onclick: () => onLose(f.id) }, lost ? "Lose this packet" : "Held in the switch")];
}

function memory({ host, h, engine }) {
  if (host.regions.length === 0) return [empty("Nothing is registered.")];
  return host.regions.map((r) => {
    const bytes = engine.memory(h, r).subarray(0, 128);
    const rows = [];
    for (let at = 0; at < bytes.length; at += 16) rows.push(`${hex(r.addr + at)}  ${Array.from(bytes.subarray(at, at + 16), (b) => b.toString(16).padStart(2, "0")).join(" ")}`);
    return section(r.name, r.len > 128 ? `first 128 of ${r.len} bytes` : plural(r.len, "byte"), el("pre", { tabindex: 0 }, rows.join("\n")));
  });
}

// Whether a panel belongs to one host decides if the host buttons show.
export const PANELS = {
  WQE: { draw: wqe, perHost: true }, CQE: { draw: cqe, perHost: true }, MR: { draw: mr, perHost: true }, PSN: { draw: psn, perHost: true, name: "PSN and retry" },
  DCQCN: { draw: dcqcn, perHost: true }, Switch: { draw: switchPanel, name: "PFC and ECN" }, Packet: { draw: packet }, Memory: { draw: memory, perHost: true },
};
