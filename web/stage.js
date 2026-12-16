// SPDX-License-Identifier: MIT

// The drawing: two hosts, each with the blocks of its NIC, and the switch
// between them. Blocks keep the names and colours of the book's own diagram.

import { el, pressable, svg } from "./elements.js";
import { HOSTS, hex, isBad, kilobytes, noteBlocks, packetClass, packetName, percent, PHASES, size, WAITING } from "./words.js";

const WIDTH = 1480;
const HEIGHT = 484;
const HOST = { x: 10, w: 480 };
const ROWS = [156, 234, 312, 390];
const COLUMNS = [34, 185, 336];
const BOX = { w: 134, h: 62 };
const at = (column, row) => ({ x: COLUMNS[column], y: ROWS[row], ...BOX });

// Host a. Host b is the mirror image, so that both face the switch.
const BLOCKS = {
  cq: { name: "Completion Q", role: "host", x: 34, y: 34, w: 102, h: 82, panel: "CQE" },
  sq: { name: "Send Q", role: "host", x: 146, y: 34, w: 102, h: 82, panel: "WQE" },
  memory: { name: "Memory", role: "host", x: 258, y: 34, w: 102, h: 82, panel: "Memory" },
  rq: { name: "Receive Q", role: "host", x: 370, y: 34, w: 100, h: 82, panel: "WQE" },
  fetch: { name: "WQE Fetch", role: "path", ...at(0, 0), panel: "WQE" },
  limiter: { name: "Rate Limiter", role: "state", ...at(1, 0), panel: "DCQCN" },
  build: { name: "Packet Build", role: "path", ...at(2, 0), panel: "PSN" },
  keys: { name: "MR / Key Table", role: "state", ...at(0, 1), panel: "MR" },
  dma: { name: "DMA Engine", role: "path", ...at(1, 1), panel: "Memory" },
  replay: { name: "Replay / Retry", role: "state", ...at(2, 1), panel: "PSN" },
  cqe: { name: "CQE Gen", role: "path", ...at(0, 2), panel: "CQE" },
  psn: { name: "PSN Check", role: "path", ...at(1, 2), panel: "PSN" },
  parse: { name: "RX Parser", role: "path", ...at(2, 2), panel: "PSN" },
  context: { name: "QP Context", role: "state", ...at(0, 3), panel: "PSN" },
  respond: { name: "Response Gen", role: "path", ...at(1, 3), panel: "PSN" },
  cnp: { name: "CNP Gen", role: "path", ...at(2, 3), panel: "DCQCN" },
};
// [from, to, points, dashed, both ways]
const LINKS = [
  ["sq", "fetch", [[157, 116], [157, 156]]],
  ["fetch", "limiter", [[168, 187], [185, 187]]],
  ["limiter", "build", [[319, 187], [336, 187]], true],
  ["memory", "dma", [[327.5, 116], [327.5, 265], [319, 265]], false, true],
  ["dma", "build", [[300, 234], [300, 226], [356, 226], [356, 218]]],
  ["build", "replay", [[430, 218], [430, 234]]],
  ["keys", "dma", [[168, 265], [185, 265]]],
  ["parse", "replay", [[430, 312], [430, 296]]],
  ["replay", "cqe", [[356, 296], [356, 304], [120, 304], [120, 312]], true],
  ["parse", "psn", [[336, 343], [319, 343]]],
  ["psn", "dma", [[252, 312], [252, 296]]],
  ["psn", "cqe", [[185, 343], [168, 343]]],
  ["cqe", "cq", [[34, 343], [22, 343], [22, 75], [34, 75]]],
  ["psn", "respond", [[252, 374], [252, 390]]],
  ["parse", "cnp", [[403, 374], [403, 390]]],
  ["respond", "build", [[252, 452], [252, 463], [480, 463], [480, 204], [470, 204]]],
  ["cnp", "build", [[470, 421], [480, 421], [480, 204], [470, 204]]],
];
const LANE_OUT = 175;
const LANE_IN = 343;
const SWITCH = { x: 640, y: 130, w: 200, h: 344 };
const TANK = { top: 222, bottom: 356, w: 58, xs: [652, 770] };

const label = (x, y, text, className, anchor = "start") => svg("text", { x, y, class: className, "text-anchor": anchor }, text);

export class Stage {
  constructor({ onPacket, onBlock }) {
    this.onPacket = onPacket;
    this.selected = null;
    this.hosts = HOSTS.map((name, h) => this.drawHost(name, h, onBlock));
    this.packets = svg("g");
    this.drawing = svg("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: "rs-stage", role: "group", "aria-label": "Host a on the left, host b on the right and the switch between them" },
      svg("defs", {}, ["idle", "lit"].map((kind) => svg("marker", { id: `rs-tip-${kind}`, viewBox: "0 0 8 8", refX: 7, refY: 4, markerUnits: "userSpaceOnUse", markerWidth: kind === "lit" ? 11 : 9, markerHeight: kind === "lit" ? 11 : 9, orient: "auto-start-reverse" }, svg("path", { d: "M0 0L8 4L0 8z", class: `rs-tip rs-${kind}` })))),
      this.hosts.map((host) => host.group), this.drawSwitch(onBlock), this.drawCables(), this.packets);
    this.root = el("div", { class: "rs-scroll", tabindex: 0, role: "region", "aria-label": "Diagram" }, this.drawing);
  }

  drawHost(name, h, onBlock) {
    const left = (x, w) => (h === 0 ? x : WIDTH - x - w);
    const frame = (y, height, className) => svg("rect", { x: left(HOST.x, HOST.w), y, width: HOST.w, height, rx: 8, class: className });
    const nic = frame(132, 342, "rs-frame");
    const title = left(HOST.x, HOST.w) + 12;
    const group = svg("g", {}, frame(8, 116, "rs-frame rs-host"), nic,
      label(title, 25, `Host ${name}`, "rs-title"), label(title + HOST.w - 24, 25, "host memory", "rs-hint", "end"),
      label(title, 149, `NIC ${name}`, "rs-title"));
    const links = LINKS.map(([from, to, points, dashed, both]) => {
      const path = svg("path", {
        d: points.map(([x, y], i) => `${i ? "L" : "M"}${h === 0 ? x : WIDTH - x} ${y}`).join(""),
        class: `rs-link${dashed ? " rs-dashed" : ""}`, "marker-end": "url(#rs-tip-idle)", "marker-start": both ? "url(#rs-tip-idle)" : null,
      });
      group.append(path);
      return { from, to, path, both };
    });
    const blocks = {};
    for (const [id, b] of Object.entries(BLOCKS)) {
      const x = left(b.x, b.w);
      const box = svg("rect", { x, y: b.y, width: b.w, height: b.h, rx: 6, class: `rs-box rs-${b.role}` });
      const body = svg("g", { class: "rs-body" });
      group.append(svg("g", { class: "rs-block", ...pressable(`${b.name} of host ${name}: show its state`, () => onBlock(h, b.panel)) },
        box, label(x + 8, b.y + 17, b.name, `rs-name rs-${b.role}`), body));
      blocks[id] = { box, body, x, y: b.y, w: b.w };
    }
    return { group, nic, blocks, links };
  }

  drawSwitch(onBlock) {
    const { x, y, w, h } = SWITCH;
    this.switchBox = svg("rect", { x, y, width: w, height: h, rx: 8, class: "rs-frame" });
    this.tanks = svg("g");
    return svg("g", { class: "rs-block", ...pressable("Switch: show its queues", () => onBlock(null, "Switch")) }, this.switchBox,
      label(x + 12, y + 19, "Switch", "rs-title"),
      // The crossbar: what enters from one side queues towards the other.
      svg("path", { d: `M${x} ${LANE_OUT}L${TANK.xs[1] + TANK.w / 2} ${TANK.top - 5}`, class: "rs-link", "marker-end": "url(#rs-tip-idle)" }),
      svg("path", { d: `M${x + w} ${LANE_OUT}L${TANK.xs[0] + TANK.w / 2} ${TANK.top - 5}`, class: "rs-link", "marker-end": "url(#rs-tip-idle)" }),
      this.tanks);
  }

  drawCables() {
    const cable = (x1, x2, y) => svg("line", { x1, x2, y1: y, y2: y, class: "rs-cable", "marker-end": "url(#rs-tip-idle)" });
    const end = HOST.x + HOST.w;
    this.ports = HOSTS.map((_, h) => svg("g", { class: "rs-stopped", transform: `translate(${h === 0 ? end + 8 : WIDTH - end - 8} ${LANE_OUT})` },
      svg("line", { y1: -17, y2: 17 }), label(h === 0 ? 8 : -8, -19, "paused", "rs-stopped-name", h === 0 ? "start" : "end")));
    return svg("g", {},
      cable(470, SWITCH.x - 1, LANE_OUT), cable(WIDTH - 470, SWITCH.x + SWITCH.w + 1, LANE_OUT),
      cable(SWITCH.x, 471, LANE_IN), cable(SWITCH.x + SWITCH.w, WIDTH - 471, LANE_IN), this.ports);
  }

  render(state, engine) {
    state.hosts.forEach((host, h) => this.renderHost(state, host, h, engine));
    this.renderSwitch(state);
    this.drawWire(state.wire, state.now);
  }

  renderHost(state, host, h, engine) {
    const { blocks, nic, links } = this.hosts[h];
    const q = host.qp;
    const failed = q.state === "failed";
    nic.classList.toggle("rs-failed", failed);
    const work = host.sends.find((s) => s.packets_built < s.packets) ?? null;

    this.slots(blocks.cq, host.completions.map((c) => (c.status === "success" ? "rs-good" : "rs-bad")), state.config.completions, `${host.completions.length} of ${state.config.completions}`);
    this.slots(blocks.sq, host.sends.map((s) => (s.packets_built > 0 ? "rs-active" : "rs-used")), 16, `${host.sends.length} of 16`);
    this.slots(blocks.rq, host.receives.map(() => "rs-used"), 16, `${host.receives.length} of 16`);
    this.lines(blocks.fetch, [work ? `WQE ${work.id} ${work.packets_built}/${work.packets}` : "no WQE", q.waiting ? WAITING[q.waiting][1] : "sending"]);
    this.gauge(blocks.limiter, host.limiter);
    this.lines(blocks.build, [`next PSN ${q.send_psn}`, q.send_psn === q.next_psn ? "" : "resending"]);
    this.lines(blocks.keys, [`${host.regions.length} in table`, `${host.regions.filter((r) => r.valid).length} valid`]);
    const moved = state.notes.filter((n) => n.host === h && (n.kind === "payload_read" || n.kind === "payload_written")).at(-1);
    this.lines(blocks.dma, moved ? [`${moved.kind === "payload_read" ? "read" : "wrote"} ${moved.bytes} B`, `at ${hex(moved.value)}`] : ["idle"]);
    this.slots(blocks.replay, host.replay.map((e) => (e.waiting_to_resend ? "rs-again" : "rs-active")), state.config.replay,
      q.timer === null ? `${q.retries_left} retries` : `${q.retries_left} left, t${q.timer}`, 16);
    this.lines(blocks.cqe, [`${q.completions_written} written`, host.completions_lost ? `${host.completions_lost} lost` : ""]);
    this.lines(blocks.psn, [`expects ${q.expected_psn}`, q.complained ? "NAK sent" : `MSN ${q.msn}`]);
    const heard = state.notes.find((n) => n.host === h && n.kind === "packet_arrived");
    this.lines(blocks.parse, [`${host.counters.packets_received} received`, heard ? (heard.opcode === "congestion_notification" ? "CNP" : `PSN ${heard.value}`) : ""]);
    this.lines(blocks.context, [`QP ${hex(q.number, 2)}`, failed ? "ERROR" : "RTS"]);
    const next = host.answers[0];
    this.lines(blocks.respond, [`${host.answers.length} waiting`, !next ? "" : next.read ? `READ ${next.read.sent}/${next.read.packets}` : next.acknowledge.syndrome === "ack" ? `ACK ${next.acknowledge.psn}` : `NAK ${next.acknowledge.psn}`]);
    this.lines(blocks.cnp, [`${host.counters.notifications_sent} sent`, q.notify ? (q.notify_after > state.now ? `due t${q.notify_after}` : "due now") : ""]);
    this.drawMemory(blocks.memory, host, h, engine);
    this.ports[h].classList.toggle("rs-on", q.paused);

    const lit = new Map();
    for (const note of state.notes) if (note.host === h) for (const id of noteBlocks(note)) lit.set(id, lit.get(id) || isBad(note));
    for (const [id, block] of Object.entries(blocks)) {
      block.box.classList.toggle("rs-lit", lit.has(id));
      block.box.classList.toggle("rs-alarm", lit.get(id) === true);
    }
    for (const { from, to, path, both } of links) {
      const on = lit.has(from) && lit.has(to);
      path.classList.toggle("rs-lit", on);
      path.setAttribute("marker-end", `url(#rs-tip-${on ? "lit" : "idle"})`);
      if (both) path.setAttribute("marker-start", `url(#rs-tip-${on ? "lit" : "idle"})`);
    }
  }

  slots(block, kinds, limit, caption, columns = 8) {
    const across = Math.min(columns, limit);
    const cell = Math.min(14, (block.w - 14) / across);
    const down = Math.ceil(limit / across);
    const tall = Math.min(9, 22 / down);
    const cells = Array.from({ length: limit }, (_, i) => svg("rect", {
      x: block.x + 8 + (i % across) * cell, y: block.y + 24 + Math.floor(i / across) * tall, width: cell - 1.5, height: tall - 1.5, rx: 1, class: `rs-slot ${kinds[i] ?? ""}`,
    }));
    block.body.replaceChildren(...cells, label(block.x + 8, block.y + 24 + down * tall + 13, caption, "rs-value"));
  }

  lines(block, rows) {
    block.body.replaceChildren(...rows.map((row, i) => label(block.x + 8, block.y + 35 + i * 16, row, "rs-value")));
  }

  gauge(block, limiter) {
    const width = block.w - 16;
    const mark = block.x + 8 + (limiter.target / 65536) * width;
    const limited = limiter.phase !== "unlimited";
    block.body.replaceChildren(
      svg("rect", { x: block.x + 8, y: block.y + 25, width, height: 8, rx: 2, class: "rs-slot" }),
      svg("rect", { x: block.x + 8, y: block.y + 25, width: (limiter.rate / 65536) * width, height: 8, rx: 2, class: limited ? "rs-slot rs-again" : "rs-slot rs-good" }),
      limited && svg("line", { x1: mark, x2: mark, y1: block.y + 22, y2: block.y + 36, class: "rs-target" }),
      label(block.x + 8, block.y + 51, limited ? `${percent(limiter.rate)} ${PHASES[limiter.phase].split(" ")[0]}` : "line rate", "rs-value"));
  }

  // Each region is a strip of samples shaded by value: a transfer shows as
  // the same pattern growing on the other side.
  drawMemory(block, host, h, engine) {
    const shown = host.regions.slice(0, 3);
    const rows = shown.map((region, row) => {
      const bytes = engine.memory(h, region);
      const cells = Math.min(22, region.len);
      const y = block.y + 23 + row * 19;
      const width = (block.w - 16) / cells;
      return [
        label(block.x + 8, y + 8, region.name.length > 14 ? region.name.slice(0, 13) + "…" : region.name, "rs-tiny"),
        ...Array.from({ length: cells }, (_, i) => {
          const start = Math.floor((i * region.len) / cells);
          const end = Math.max(start + 1, Math.floor(((i + 1) * region.len) / cells));
          let total = 0;
          for (let k = start; k < end; k++) total += bytes[k];
          const mean = total / (end - start);
          return svg("rect", { x: block.x + 8 + i * width, y: y + 10, width: Math.max(width - 0.5, 0.5), height: 6, class: "rs-cell", style: `--rs-level:${(mean === 0 ? 0 : 0.2 + (mean / 255) * 0.8).toFixed(2)}` });
        }),
      ];
    });
    block.body.replaceChildren(...rows.flat(), host.regions.length > 3 ? label(block.x + block.w - 6, block.y + 17, `+${host.regions.length - 3}`, "rs-tiny", "end") : "");
  }

  renderSwitch(state) {
    const { marking, pausing, buffer, slowdown } = state.config;
    const levels = [
      marking.enabled && ["Kmin", marking.low, "rs-mark"], marking.enabled && ["Kmax", marking.high, "rs-mark"],
      pausing.enabled && ["XON", pausing.go, "rs-stop"], pausing.enabled && ["XOFF", pausing.stop, "rs-stop"],
    ].filter(Boolean).filter(([, bytes]) => bytes <= buffer);
    // Full scale is the buffer, unless every level of interest is far below.
    const fullest = Math.max(...state.ports.map((p) => p.peak), ...levels.map(([, bytes]) => bytes), 4096);
    const scale = Math.min(buffer, fullest * 1.15);
    const tall = TANK.bottom - TANK.top;
    const height = (bytes) => TANK.bottom - Math.min(1, bytes / scale) * tall;
    const marked = new Set(state.wire.filter((f) => f.packet.ecn === "congested").map((f) => f.id));
    const parts = [];
    const middle = SWITCH.x + SWITCH.w / 2;
    state.ports.forEach((port, to) => {
      const x = TANK.xs[to];
      parts.push(svg("rect", { x, y: TANK.top, width: TANK.w, height: tall, rx: 4, class: "rs-tank" }));
      let filled = 0;
      for (const entry of port.queue) {
        const bottom = height(filled);
        filled += entry.bytes;
        const top = height(filled);
        parts.push(svg("rect", { x: x + 3, y: top, width: TANK.w - 6, height: Math.max(0.8, bottom - top - 0.8), class: `rs-queued ${entry.flight === null ? "rs-other" : marked.has(entry.flight) ? "rs-marked" : ""}` }));
      }
    });
    // Labels of levels that nearly coincide are pushed apart.
    let lowest = Infinity;
    for (const [name, bytes, className] of levels.sort((a, b) => a[1] - b[1])) {
      const y = height(bytes);
      lowest = Math.min(y + 4, lowest - 12);
      parts.push(TANK.xs.map((x) => svg("line", { x1: x, x2: x + TANK.w, y1: y, y2: y, class: `rs-level ${className}` })), label(middle, lowest, name, `rs-level-name ${className}`, "middle"));
    }
    if (scale === buffer) parts.push(label(middle, TANK.top - 4, "full", "rs-tiny", "middle"));
    state.ports.forEach((port, to) => {
      const x = to === 0 ? SWITCH.x + 12 : SWITCH.x + SWITCH.w - 12;
      const rows = [`to ${HOSTS[to]}${slowdown[to] > 1 ? `, 1/${slowdown[to]}` : ""}`, kilobytes(port.bytes), `${port.marked} marked`, `${port.pauses} paused`, `${port.dropped} dropped`];
      rows.forEach((row, i) => parts.push(label(x, TANK.bottom + 20 + i * 18, row, i === 0 ? "rs-name" : `rs-value${(i === 4 && port.dropped) ? " rs-bad-text" : ""}`, to === 0 ? "start" : "end")));
    });
    this.tanks.replaceChildren(...parts.flat());
    const notes = state.notes.filter((n) => noteBlocks(n).includes("switch"));
    this.switchBox.classList.toggle("rs-lit", notes.length > 0);
    this.switchBox.classList.toggle("rs-alarm", notes.some(isBad));
  }

  select(flight) {
    this.selected = flight;
    for (const chip of this.packets.children) chip.classList.toggle("rs-chosen", Number(chip.dataset.flight) === flight);
  }

  drawWire(wire, now) {
    const start = HOST.x + HOST.w;
    const chips = wire.filter((f) => f.hop !== "in_switch" && (f.sent_at <= now || f.arrives_at > now)).map((f) => {
      const done = Math.min(1, Math.max(0, (now - f.sent_at) / Math.max(1, f.arrives_at - f.sent_at)));
      const control = f.frame !== "roce";
      // Two digits, as in the PSN panel: packets leave close together, and
      // four would cover each other.
      const text = control ? (f.frame === "pause" ? "XOFF" : "XON") : f.packet.opcode === "congestion_notification" ? "CNP" : String(f.packet.psn % 100).padStart(2, "0");
      const wide = text.length * 6.6 + 9;
      const run = SWITCH.x - start - wide - 6;
      // Measured from the sending end of whichever cable it is on, for a
      // frame that comes from the left; the other direction is its mirror.
      const along = f.hop === "to_switch" ? start + 3 + wide / 2 + done * run : SWITCH.x + SWITCH.w + 3 + wide / 2 + done * run;
      const name = control ? `PFC ${f.frame === "pause" ? "pause" : "resume"} frame` : `${packetName(f.packet)}, PSN ${f.packet.psn}`;
      const ce = !control && f.packet.ecn === "congested";
      return svg("g", {
        class: `rs-packet rs-${control ? (f.frame === "pause" ? "nak" : "ack") : packetClass(f.packet)}${control ? " rs-control" : ""}${f.id === this.selected ? " rs-chosen" : ""}`,
        transform: `translate(${f.from === 0 ? along : WIDTH - along} ${f.hop === "to_switch" ? LANE_OUT : LANE_IN})`, "data-flight": f.id,
        ...pressable(`${name}${ce ? ", marked CE" : ""}. Show its headers.`, () => this.onPacket(f.id)),
      }, svg("title", {}, name), svg("rect", { x: -wide / 2, y: -11, width: wide, height: 22, rx: 4 }), svg("text", { y: 4, "text-anchor": "middle" }, text),
      ce && svg("text", { y: -15, "text-anchor": "middle", class: "rs-ce" }, "CE"));
    });
    // The oldest is drawn last, so that a crowd hides its tail, not its head.
    this.packets.replaceChildren(...chips.reverse());
  }
}
