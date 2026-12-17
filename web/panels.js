// SPDX-License-Identifier: MIT

// The state behind the drawing, one structure at a time, field by field.
// Every panel fits its space: it shows the entry a beat touched and counts
// the others.

import { el, svg } from "./elements.js";
import { HOSTS, hex, kilobytes, OPCODES, OPERATIONS, packetName, percent, PHASES, plural, size, STATUSES, SYNDROMES, WAITING } from "./words.js";

const PSN_MASK = 0xffffff;
const yes = (flag) => (flag ? "yes" : "no");
const entries = (n) => (n === 1 ? "1 entry" : `${n} entries`);
const empty = (text) => el("p", { class: "rs-empty" }, text);
const heading = (title, hint) => el("h4", {}, title, hint && el("span", {}, hint));
const column = (title, hint, ...rows) => el("div", { class: "rs-column" }, heading(title, hint), rows);

/** A field, and what it was when the beat began if that differs. */
function row(name, value, was = value, bad = false) {
  const changed = String(value) !== String(was);
  return el("div", { class: `rs-row${changed ? " rs-changed" : ""}${bad ? " rs-fault" : ""}` }, el("span", {}, name), el("span", {}, changed && [el("s", {}, String(was)), " → "], String(value)));
}

/** A structure as consecutive segments. [name, length, rows, whether used] */
const layout = (segments) => el("div", { class: "rs-layout" }, segments.filter(Boolean).map(([name, bytes, rows, off]) =>
  el("div", { class: `rs-segment${off ? " rs-off" : ""}` }, heading(name, bytes), rows.filter(Boolean).map(([field, value]) => el("div", { class: "rs-row" }, el("span", {}, field), el("span", {}, String(value)))))));

/** One of several entries, with a way to the others. */
function pager(items, view, draw, none) {
  if (items.length === 0) return [empty(none)];
  const first = Math.max(0, items.findIndex((item) => item.touched));
  const at = Math.min(view.page ?? first, items.length - 1);
  // At its ends a button stays focusable, or the keyboard would lose its place.
  const turn = (by) => () => { if (items[at + by]) view.turn(at + by); };
  return [el("div", { class: "rs-pager" }, heading(items[at].title, items[at].hint),
    items.length > 1 && el("span", {}, el("button", { type: "button", "data-key": "previous", "aria-disabled": String(at === 0), onclick: turn(-1) }, "Previous"), ` ${at + 1} of ${items.length} `, el("button", { type: "button", "data-key": "next", "aria-disabled": String(at === items.length - 1), onclick: turn(1) }, "Next"))),
  draw(items[at].entry, items[at])];
}

// What a beat removed is still shown for that beat, marked as gone.
const withGone = (now, before, id) => [...before.filter((e) => !now.some((n) => n[id] === e[id])).map((e) => [e, true]), ...now.map((e) => [e, false])];

function wqe({ before, after, h, beat, view }) {
  const [was, is] = [before.hosts[h], after.hosts[h]];
  const touched = (w, queue) => {
    const old = was[queue].find((o) => o.id === w.id);
    return !old || old.packets_built !== w.packets_built;
  };
  const progress = (w) => (w.operation === "read" ? (w.packets_built > 0 ? "requested" : "not requested yet") : `${w.packets_built} of ${plural(w.packets, "packet")} built`);
  const items = [
    ...withGone(is.sends, was.sends, "id").map(([w, gone]) => ({ entry: w, touched: gone || touched(w, "sends"), title: `WQE ${w.id} in the send queue`, hint: `${OPERATIONS[w.operation]}, ${gone ? "finished in this step" : progress(w)}` })),
    ...withGone(is.receives, was.receives, "id").map(([w, gone]) => ({ entry: w, touched: gone || touched(w, "receives") || beat?.notes.some((n) => n.kind === "receive_taken" && n.value === w.id), title: `WQE ${w.id} in the receive queue`, hint: gone ? "used in this step" : "waiting for a SEND or a WRITE with immediate", receive: true })),
  ];
  const none = `No work is posted on host ${HOSTS[h]}.${beat?.notes.some((n) => n.kind === "receive_missing" && n.host === h) ? " That is why the message was refused." : ""}`;
  return pager(items, view, (w, item) => {
    if (item.receive) return layout([["Data segment", "16 B", [["addr", hex(w.addr, 8)], ["lkey", hex(w.key, 8)], ["byte_count", w.len]]]]);
    const far = w.operation !== "send";
    return layout([
      ["Control segment", "16 B", [["opcode", OPERATIONS[w.operation].replace(" with immediate", ", imm")], ["wqe_index", w.index], ["qpn", hex(is.qp.number, 6)], ["signaled", yes(w.signaled)], ["fence", yes(w.fence)], w.operation === "write_imm" && ["immediate", hex(w.immediate, 8)]]],
      far && ["Remote address segment", "16 B", [["raddr", hex(w.remote_addr, 8)], ["rkey", hex(w.remote_key, 8)]]],
      ["Data segment", "16 B", [["addr", hex(w.local_addr, 8)], ["lkey", hex(w.local_key, 8)], ["byte_count", w.len]]],
    ]);
  }, none);
}

const CQE_OPCODES = { send: "SEND", write: "RDMA_WRITE", write_imm: "RDMA_WRITE", read: "RDMA_READ" };

function cqe({ before, after, h, view }) {
  const [was, is] = [before.hosts[h], after.hosts[h]];
  const items = withGone(is.completions, was.completions, "index").map(([c, gone]) => ({
    entry: c, touched: gone || !was.completions.some((o) => o.index === c.index), title: `CQE ${c.index}`, hint: gone ? "taken by software in this step" : "waiting to be polled",
  }));
  const lost = is.completions_lost > 0 ? ` ${plural(is.completions_lost, "completion")} lost because the queue was full.` : "";
  return [...pager(items, view, (c) => {
    const failed = c.status !== "success";
    const received = c.operation === "recv";
    return layout([
      ["Always valid", "", [["wr_id", c.work_id], ["status", STATUSES[c.status]], ["qp_num", hex(is.qp.number, 6)], ["owner", c.owner]]],
      [failed ? "Not defined: the status is an error" : "Valid on success", "", [["opcode", received ? (c.immediate === null ? "RECV" : "RECV_RDMA_WITH_IMM") : CQE_OPCODES[c.operation]], ["byte_len", received || c.operation === "read" ? c.bytes : "only for RECV and READ"], c.immediate !== null && ["imm_data", hex(c.immediate, 8)]].filter(Boolean).map(([name, v]) => [name, failed ? "undefined" : v]), failed],
    ]);
  }, `No completion is waiting on host ${HOSTS[h]}.${lost}`), items.length > 0 && lost && el("p", { class: "rs-empty" }, lost)];
}

function mr({ after, h, beat, narrow }) {
  const { regions } = after.hosts[h];
  if (regions.length === 0) return [empty(`Nothing is registered on host ${HOSTS[h]}.`)];
  const refused = beat?.notes.find((n) => n.kind === "key_refused" && n.host === h);
  const used = beat?.notes.find((n) => n.kind === "key_accepted" && n.host === h);
  const heads = ["region", "lkey = rkey", "index", "key byte", "start", "length", "PD", "LOCAL_WRITE", "REMOTE_WRITE", "REMOTE_READ", "valid"];
  const cells = (r) => [r.name, hex(r.key, 8), r.key >> 8, hex(r.key & 0xff, 2), hex(r.addr, 8), r.len, r.domain, yes(r.local_write), yes(r.remote_write), yes(r.remote_read), yes(r.valid)];
  const state = (r) => (refused?.value === r.key ? "rs-changed rs-fault" : used?.value === r.key ? "rs-changed" : null);
  if (narrow) return regions.map((r) => el("div", { class: "rs-column" }, heading(r.name, state(r)?.includes("rs-fault") ? "refused in this step" : null), cells(r).slice(1).map((v, i) => row(heads[i + 1], v))));
  return [heading(`Key table of host ${HOSTS[h]}`, `${regions.length} of 8 entries`), el("table", {},
    el("thead", {}, el("tr", {}, heads.map((name) => el("th", { scope: "col" }, name)))),
    el("tbody", {}, regions.map((r) => el("tr", { class: state(r) }, cells(r).map((v) => el("td", {}, String(v)))))))];
}

const ahead = (a, b) => ((a - b + 0x1800000) & PSN_MASK) - 0x800000;

function psn({ before, after, from, beat, lost, rows }) {
  const to = 1 - from;
  const [was, is] = [before.hosts[from], after.hosts[from]];
  const [wasPeer, peer] = [before.hosts[to].qp, after.hosts[to].qp];
  const q = is.qp;
  // One direction's numbers are used by its requests and by the READ data
  // that answers them.
  const gone = new Set(lost.filter((l) => (l.from === from ? l.kind === "data" : l.kind === "read data")).map((l) => l.psn));
  const reads = new Set(is.sends.filter((w) => w.operation === "read").map((w) => w.id));
  const isRead = (n) => is.replay.some((e) => reads.has(e.work_id) && ahead(n, e.psn) >= 0 && ahead(n, e.psn) < e.span);
  const first = after.config.first_psn;
  const base = (first + Math.max(0, ahead(q.oldest_unacked, first) - 4)) & PSN_MASK;
  const cells = Array.from({ length: 16 }, (_, i) => {
    const n = (base + i) & PSN_MASK;
    const [kind, says] = ahead(n, q.oldest_unacked) < 0 ? ["done", "acknowledged"] : ahead(n, q.next_psn) >= 0 ? ["", "not used yet"] : gone.has(n) ? ["lost", "lost"]
      : ahead(n, q.send_psn) >= 0 ? ["again", "to be resent"] : isRead(n) ? ["flying", "READ data awaited"] : ahead(n, peer.expected_psn) < 0 ? ["landed", "received, not yet acknowledged"] : ["flying", "sent"];
    const expected = n === peer.expected_psn;
    return el("li", { class: `rs-psn-${kind || "unused"}${expected ? " rs-expected" : ""}`, title: `PSN ${n}: ${says}${expected ? `. Host ${HOSTS[to]} expects it next` : ""}` }, i === 0 ? n : String(n % 100).padStart(2, "0"));
  });
  const timer = (host) => (host.qp.timer === null ? "off" : `at tick ${host.qp.timer}`);
  const held = (e) => (!e ? "not held" : e.waiting_to_resend ? "to be resent" : `sent ${e.transmissions}×`);
  const span = (e) => (e.span > 1 ? `PSN ${e.psn} to ${(e.psn + e.span - 1) & PSN_MASK}` : `PSN ${e.psn}`);
  const starved = q.wait_until !== null || was.qp.wait_until !== null;
  const changedEntry = is.replay.findIndex((e) => held(e) !== held(was.replay.find((o) => o.psn === e.psn)));
  const start = Math.max(0, Math.min(changedEntry, is.replay.length - rows));
  const shown = is.replay.slice(start, start + rows);
  const bad = (h, ...kinds) => beat?.notes.some((n) => n.host === h && kinds.includes(n.kind)) ?? false;
  const rnr = (host) => (after.config.rnr_retries === 7 ? "no limit" : host.qp.receiver_retries_left);
  return [
    el("div", { class: "rs-wide" }, heading(`PSN, ${HOSTS[from]} to ${HOSTS[to]}`, `underlined: expected next by host ${HOSTS[to]}`), el("ol", { class: "rs-psns" }, cells)),
    el("div", { class: "rs-columns" },
      column(`Sender, host ${HOSTS[from]}`, q.waiting && q.waiting !== "idle" ? WAITING[q.waiting].split(":")[0] : null,
        row("oldest unacknowledged", q.oldest_unacked, was.qp.oldest_unacked), row("sends next", q.send_psn, was.qp.send_psn),
        starved ? row("RNR back-off", q.wait_until === null ? "over" : `until ${q.wait_until}`, was.qp.wait_until === null ? "no" : `until ${was.qp.wait_until}`) : row("retry timer", timer(is), timer(was), bad(from, "timer_expired")),
        starved ? row("RNR retries left", rnr(is), rnr(was)) : row("retries left", q.retries_left, was.qp.retries_left)),
      column(`Replay buffer, ${is.replay.length} of ${after.config.replay}`, is.replay.length > rows ? `${start + 1} to ${start + rows} shown` : null,
        shown.length > 0 ? shown.map((e) => row(`${span(e)}, WQE ${e.work_id}`, held(e), held(was.replay.find((o) => o.psn === e.psn)))) : empty("Nothing waits for an acknowledgement.")),
      column(`Receiver, host ${HOSTS[to]}`, null,
        row("expects PSN", peer.expected_psn, wasPeer.expected_psn), row("NAK outstanding", yes(peer.complained), yes(wasPeer.complained), bad(to, "gap_seen", "receive_missing")),
        row("MSN", peer.msn, wasPeer.msn), row("QP state", peer.state === "failed" ? "ERROR" : "RTS", wasPeer.state === "failed" ? "ERROR" : "RTS", bad(to, "pair_failed")))),
  ];
}

/** A value over the whole run so far. The axis is the length of the run. */
function chart(title, states, count, read, top, show, levels = []) {
  const [w, h, left, right] = [330, 150, 56, 38];
  const total = Math.max(1, states.at(-1).now);
  const x = (now) => left + (now / total) * (w - left - right);
  const y = (value) => h - 20 - (Math.min(value, top) / top) * (h - 34);
  const past = states.slice(0, count + 1);
  let d = `M${x(0)} ${y(read(past[0]))}`;
  for (const state of past) d += `H${x(state.now).toFixed(1)}V${y(read(state)).toFixed(1)}`;
  const now = past.at(-1);
  return el("div", { class: "rs-column" }, heading(title, show(read(now))), svg("svg", { viewBox: `0 0 ${w} ${h}`, class: "rs-chart", role: "img", "aria-label": `${title}: now ${show(read(now))}` },
    svg("line", { x1: left, x2: w - right, y1: y(0), y2: y(0), class: "rs-axis" }),
    [0, top].map((v) => svg("text", { x: left - 6, y: y(v) + 4, "text-anchor": "end" }, show(v))),
    svg("text", { x: left, y: h - 4 }, "tick 0"), svg("text", { x: w - right, y: h - 4, "text-anchor": "end" }, total),
    levels.filter(([, v]) => v <= top).map(([name, v, kind]) => [svg("line", { x1: left, x2: w - right, y1: y(v), y2: y(v), class: `rs-level ${kind}` }), svg("text", { x: w - right + 4, y: y(v) + 4, class: `rs-level-name ${kind}` }, name)]),
    svg("path", { d, class: "rs-trace" }), svg("circle", { cx: x(now.now), cy: y(read(now)), r: 4, class: "rs-now" })));
}

function dcqcn({ states, before, after, from, upTo }) {
  const to = 1 - from;
  const [was, is] = [before.hosts[from].limiter, after.hosts[from].limiter];
  const [wasPeer, peer] = [before.hosts[to], after.hosts[to]];
  const limited = is.phase !== "unlimited";
  const kept = (l, text) => (l.phase === "unlimited" ? "not kept" : text);
  const steps = (l) => kept(l, `${l.timer_steps} by time, ${l.byte_steps} by bytes`);
  const { enabled, notify_interval } = after.config.congestion;
  if (!enabled) return [empty("DCQCN is off in this program. Nobody answers a CE mark.")];
  return [el("div", { class: "rs-columns" },
    chart(`Sending rate of host ${HOSTS[from]}`, states, upTo, (s) => s.hosts[from].limiter.rate, 65536, percent),
    column(`Rate limiter, host ${HOSTS[from]}`, PHASES[is.phase],
      row("current rate", percent(is.rate), percent(was.rate), is.rate < was.rate), row("target rate", percent(is.target), percent(was.target)),
      row("alpha", kept(is, (is.alpha / 65536).toFixed(3)), kept(was, (was.alpha / 65536).toFixed(3))), row("recovery steps", steps(is), steps(was)),
      row("next step", limited ? `at tick ${is.timer}` : "none", is.phase === was.phase && is.timer === was.timer ? undefined : was.phase === "unlimited" ? "none" : `at tick ${was.timer}`), row("rate cuts", is.cuts, was.cuts)),
    column(`Notifications, host ${HOSTS[to]}`, `one in ${notify_interval} ticks at most`,
      row("CE packets received", peer.counters.congested_received, wasPeer.counters.congested_received), row("CNP owed", yes(peer.qp.notify), yes(wasPeer.qp.notify)),
      row("CNPs sent", peer.counters.notifications_sent, wasPeer.counters.notifications_sent)))];
}

function queues({ states, before, after, to, upTo }) {
  const { marking, pausing, buffer, slowdown } = after.config;
  const [was, is] = [before.ports[to], after.ports[to]];
  const levels = [marking.enabled && ["Kmin", marking.low, "rs-mark"], marking.enabled && ["Kmax", marking.high, "rs-mark"], pausing.enabled && ["XOFF", pausing.stop, "rs-stop"]].filter(Boolean);
  const top = Math.max(states.at(-1).ports[to].peak, ...levels.map(([, v]) => v), 4096) * 1.1;
  const peer = HOSTS[1 - to];
  return [el("div", { class: "rs-columns" },
    chart(`Queue to host ${HOSTS[to]}`, states, upTo, (s) => s.ports[to].bytes, top, kilobytes, levels),
    column(`Port to host ${HOSTS[to]}`, slowdown[to] > 1 ? `1/${slowdown[to]} of line rate` : "line rate",
      row(`queued from host ${peer}`, kilobytes(is.from_peer), kilobytes(was.from_peer)), row("marked CE", is.marked, was.marked), row("dropped", is.dropped, was.dropped, is.dropped > was.dropped),
      row("PFC pauses sent", is.pauses, was.pauses, is.pauses > was.pauses), row(`host ${peer} held`, yes(is.pausing), yes(was.pausing), is.pausing && !was.pausing)),
    column("Settings", null,
      row("ECN, Kmin to Kmax", marking.enabled ? `${size(marking.low)} to ${size(marking.high)}` : "off"), marking.enabled && row("ECN, Pmax", `${marking.percent}%`),
      row("PFC, XOFF and XON", pausing.enabled ? `${size(pausing.stop)}, ${size(pausing.go)}` : "off"), row("buffer", size(buffer)), pausing.enabled && row("headroom above XOFF", size(Math.max(0, buffer - pausing.stop)))))];
}

function headersOf(f) {
  if (f.frame !== "roce") return [
    ["Ethernet", "14 B", [["destination", "01:80:C2:00:00:01"], ["EtherType", "0x8808, MAC control"]], "A pause frame covers one cable and one priority. It names no queue pair."],
    ["PFC", "", [["opcode", "0x0101"], ["priority enable", "3 only"], ["pause time", f.frame === "pause" ? "0xFFFF" : "0, resume"]], "Time counts units of 512 bit times, and a real pause runs out unless it is repeated. Here it lasts until the resume."],
  ];
  const p = f.packet;
  const reth = ["write_first", "write_only", "write_only_imm", "read_request"].includes(p.opcode);
  const aeth = p.opcode === "acknowledge" || ["read_response_first", "read_response_last", "read_response_only"].includes(p.opcode);
  return [
    ["Ethernet", "14 B", [["EtherType", "0x0800, IPv4"], ["priority", f.priority]], "PFC pauses by priority. A routed packet carries it in the IP header, as the DSCP."],
    ["IPv4", "20 B", [["protocol", "17, UDP"], ["ECN", { not_capable: "00, Not-ECT", capable: "10, ECT(0)", congested: "11, CE" }[p.ecn]]], "A congested switch turns ECT into CE here. The DSCP, which this model does not number, sits beside these two bits."],
    ["UDP", "8 B", [["destination port", "4791, RoCEv2"]], "The source port varies by connection, so that networks can spread the load."],
    ["BTH", "12 B", [["opcode", `${hex(OPCODES[p.opcode][0], 2)}, ${OPCODES[p.opcode][1]}`], ["P_Key", "0xFFFF, the default"], ["DestQP", hex(f.dest_qp, 6)], ["PSN", p.psn], ["AckReq", yes(p.ack_request)], ["PadCnt", f.pad]], "The receiver checks the PSN before anything in the packet takes effect."],
    reth && ["RETH", "16 B", [["virtual address", hex(p.remote_addr, 8)], ["R_Key", hex(p.key, 8)], ["DMA length", p.message_len]], "Only the first packet of a message says where the data goes."],
    aeth && ["AETH", "4 B", [["syndrome", `${hex(SYNDROMES[p.syndrome][0], 2)}, ${SYNDROMES[p.syndrome][1]}`], ["MSN", p.msn]], p.syndrome === "receiver_not_ready" ? "The low bits of the syndrome ask for a wait. The model always sends code 14, and waits for rnr_delay instead." : p.syndrome === "ack" ? "0x1F means no credit count. A real QP with its own receive queue would report how many receives are posted." : "The syndrome tells an ACK from each kind of NAK."],
    OPCODES[p.opcode][1].includes("Immediate") && ["ImmDt", "4 B", [["immediate", hex(p.immediate, 8)]], "Handed to the receiver in its CQE."],
    p.opcode === "congestion_notification" && ["Reserved", "16 B", [], "A CNP is a BTH and sixteen reserved bytes."],
    p.payload_len > 0 && ["Payload", `${p.payload_len + f.pad} B`, [["data", `${p.payload_len} B`], ["pad", `${f.pad} B`]], "Padded to a multiple of four bytes."],
    ["ICRC", "4 B", [], "Covers what no switch may change, so the ECN bits are outside it."],
    ["FCS", "4 B", [], "Ethernet's own check, computed again on each cable."],
  ].filter(Boolean);
}

function packet({ before, after, packetId, view, beat, onLose, onRestore, laterLosses }) {
  // A packet the reader has just lost is gone from the cable but not from here.
  const f = (beat?.byHand ? before : after).wire.find((flight) => flight.id === packetId);
  if (!f) return [empty("Choose a packet on a cable to see its headers, or to lose it.")];
  const headers = headersOf(f);
  const chosen = headers.find(([name]) => name === view.header) ?? headers.find(([name]) => name === "BTH") ?? headers[1];
  return [
    el("div", { class: "rs-pager" }, heading(f.frame === "roce" ? `${packetName(f.packet)}${f.packet.opcode === "congestion_notification" ? "" : `, PSN ${f.packet.psn}`}` : `PFC ${f.frame === "pause" ? "pause" : "resume"}`, f.frame === "roce" ? `${HOSTS[f.from]} to ${HOSTS[1 - f.from]}, ${f.wire_length} B on the wire` : `to host ${HOSTS[1 - f.from]}`),
      beat?.byHand ? el("button", { type: "button", "data-key": "restore", onclick: onRestore }, laterLosses ? "Put it back, and undo later losses" : "Put it back")
        : f.hop !== "in_switch" && el("button", { type: "button", class: "rs-lose", onclick: () => onLose(f) }, "Lose this packet")),
    el("div", { class: "rs-headers", role: "group", "aria-label": "Headers" }, headers.map(([name, bytes]) => el("button", { type: "button", "data-key": name, "aria-pressed": String(name === chosen[0]), onclick: () => view.choose(name) }, name, el("span", {}, bytes)))),
    el("div", { class: "rs-columns" }, el("div", { class: "rs-column" }, chosen[2].map(([name, v]) => row(name, v))), el("p", { class: "rs-empty" }, chosen[3])),
  ];
}

/** The last thing written to a host's memory up to a state. */
const lastWrite = (states, upTo, h) => states.slice(0, upTo + 1).findLast((s) => !s.byHand && s.notes.some((n) => n.kind === "payload_written" && n.host === h))?.notes.find((n) => n.kind === "payload_written" && n.host === h);

function memory({ states, upTo, after, h, beat, engine, view }) {
  const { regions } = after.hosts[h];
  if (regions.length === 0) return [empty(`Nothing is registered on host ${HOSTS[h]}.`)];
  const writes = beat?.notes.filter((n) => n.kind === "payload_written" && n.host === h) ?? [];
  const write = writes.at(-1);
  const total = writes.reduce((sum, n) => sum + n.bytes, 0);
  const holds = (r, n) => n && n.value >= r.addr && n.value < r.addr + r.len;
  // The region written to last is the one a reader wants to see.
  const recent = write ?? lastWrite(states, upTo, h);
  const region = regions[view.page] ?? regions.find((r) => holds(r, recent)) ?? regions[0];
  const bytes = engine.memory(after, h, region);
  const offset = holds(region, write) ? Math.max(0, (write.value - region.addr - 16) & ~15) : 0;
  const lines = [];
  for (let at = offset; at < Math.min(bytes.length, offset + 96); at += 16) {
    const fresh = writes.some((w) => region.addr + at >= w.value && region.addr + at < w.value + w.bytes);
    lines.push(el("div", { class: fresh ? "rs-changed" : null }, `${hex(region.addr + at, 8)}  ${Array.from(bytes.subarray(at, at + 16), (b) => b.toString(16).padStart(2, "0")).join(" ")}`));
  }
  return [regions.length > 1 && el("div", { class: "rs-headers", role: "group", "aria-label": "Region" }, regions.map((r, i) => el("button", { type: "button", "data-key": r.name, "aria-pressed": String(r === region), onclick: () => view.turn(i) }, r.name))),
    heading(`${region.name}, ${region.len.toLocaleString("en")} bytes`, holds(region, write) ? `${total.toLocaleString("en")} bytes written in this step, ${writes.length > 1 ? "the last " : ""}at ${hex(write.value)}` : `first ${Math.min(96, region.len)} bytes`), el("pre", {}, lines)];
}

const ENDINGS = { done: "finished", stuck: "stuck", stopped: "stopped", running: "cut short", invalid: "has a mistake" };

/** How a run ends, in the terms its examples are about. */
export function results(states) {
  const end = states.at(-1);
  const sum = (read) => end.hosts.reduce((total, host) => total + read(host), 0);
  const ports = (read) => end.ports.reduce((total, port) => total + read(port), 0);
  const failed = end.hosts.flatMap(({ qp }, h) => (qp.state === "failed" ? [HOSTS[h]] : []));
  return {
    "ends at tick": end.now, program: ENDINGS[end.status], "packets sent": sum((h) => h.counters.packets_sent), resent: sum((h) => h.counters.packets_resent),
    "dropped by the switch": ports((p) => p.dropped), "PFC pauses": ports((p) => p.pauses), "rate cuts": sum((h) => h.limiter.cuts), "QP in ERROR": failed.length > 0 ? `at ${failed.join(" and ")}` : "none",
  };
}

/** What to look for, what to change, and how the changed run compares. */
function about({ note, links = [], states, original, differs, onTry, onUndo, onDifference }) {
  const now = results(states);
  const was = original ?? now;
  const always = ["ends at tick", "packets sent"];
  const rows = Object.keys(now).filter((name) => always.includes(name) || ![now[name], was[name]].every((v) => v === 0 || v === "none" || v === "finished"));
  return [el("div", { class: "rs-columns rs-about" },
    note && column("What to watch", null, el("p", {}, note.watch)),
    note && column("Try this", null, note.try.map((t, i) => el("div", { class: "rs-try" }, el("button", { type: "button", "data-key": `try ${i}`, "aria-label": `Apply: ${t.say}`, onclick: () => onTry(t) }, "Apply"), el("p", {}, t.say)))),
    column("The whole run", original ? "as written → as changed" : null,
      rows.map((name) => row(name, now[name], was[name])),
      (differs ?? []).map((name) => row(`${name} ends up`, "different", "as written", true)),
      // A changed run has more rows to show, and the reader is past the reading.
      !original && links.length > 0 && [heading("Read more"), el("ul", { class: "rs-links" }, links.map(({ title, href }) => el("li", {}, el("a", { href }, title))))],
      original && el("div", { class: "rs-after" }, onDifference && el("button", { type: "button", "data-key": "difference", onclick: onDifference }, "Go to the first difference"), el("button", { type: "button", "data-key": "undo", onclick: onUndo }, "Undo"))))];
}

// "perHost" panels show one host, chosen by the reader or the beat. The
// others show both ends of one direction.
export const PANELS = {
  About: { draw: about, name: "This example" },
  WQE: { draw: wqe, perHost: true }, CQE: { draw: cqe, perHost: true }, MR: { draw: mr, perHost: true }, PSN: { draw: psn, name: "PSN and retry" },
  DCQCN: { draw: dcqcn }, Switch: { draw: queues, name: "PFC and ECN" }, Packet: { draw: packet }, Memory: { draw: memory, perHost: true },
};
