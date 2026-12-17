// SPDX-License-Identifier: MIT

// The drawing: two hosts with the blocks of their NICs, and the switch. At
// rest every block shows its state in grey. A beat lights only what it
// touches, in causal order, and leaves one block of a host solid.

import { pressable, refill, svg } from "./elements.js";
import { BLOCK_RESTS, BLOCK_VALUES, missing } from "./story.js";
import { BOXES, HOSTS, kilobytes, packetName, percent } from "./words.js";

const WIDTH = 1416;
const HEIGHT = 396;
const ROLES = { sq: "host", cq: "host", rq: "host", memory: "host", limiter: "state", keys: "state", replay: "state", context: "state" };
const NAMES = { limiter: "DCQCN", keys: "MR", context: "PSN", replay: "PSN", cqe: "CQE", cq: "CQE", sq: "WQE", rq: "WQE", fetch: "WQE", memory: "Memory", dma: "Memory", cnp: "DCQCN" };
// Host a, in the arrangement of the rnic.io diagrams. Host b is its mirror
// image, so that both face the switch.
const BLOCKS = {};
["cq", "sq", "memory", "rq"].forEach((id, i) => { BLOCKS[id] = { name: BOXES[id][0], x: 18 + i * 104, y: 22, w: 98, h: 50 }; });
["fetch", "limiter", "build", "keys", "dma", "replay", "cqe", "psn", "parse", "context", "respond", "cnp"]
  .forEach((id, i) => { BLOCKS[id] = { name: BOXES[id][0], x: 18 + (i % 3) * 142, y: 118 + Math.floor(i / 3) * 70, w: 122, h: 54 }; });
const ROUTES = {
  "sq fetch": "M131 70V115", "fetch limiter": "M140 145H157", "limiter build": "M282 145H299", "fetch build": "M140 145H299", "fetch keys": "M79 172V185", "replay keys": "M336 188V178H79V185", "respond keys": "M160 355H150V206H143",
  "memory dma": "M292 70V205H285", "dma memory": "M282 205H292V73", "dma build": "M262 188V180H336V175", "memory build": "M316 70V115",
  "build replay": "M390 172V185", "keys dma": "M140 226H157", "replay dma": "M302 226H285", "parse replay": "M363 258V245", "parse psn": "M302 285H285",
  "parse limiter": "M302 272H292V160H285", "psn keys": "M160 274H150V206H143", "replay cqe": "M330 242V250H79V255", "psn cqe": "M160 296H143",
  "cqe cq": "M18 285H8V46H15", "psn respond": "M221 312V325", "respond build": "M221 382V388H432V158H427", "parse cnp": "M363 312V325", "cnp build": "M424 355H432V158H427",
};
const CABLES = { out: 145, in: 285, near: [442, 631], far: [785, 974] };
const SWITCH = { x: 633, y: 98, w: 150, h: 236 };
// The charts above the switch. They stay in view through the whole run.
const CHARTS = { x: 452, w: 512, top: 22, bottom: 76, gap: 22 };
const TANK = { top: 142, bottom: 284, w: 38, xs: [643, 735] };
const STAGE_MS = 200;
// How much of the drawing a small screen shows: one host and its port.
const NARROW = 512;

const text = (x, y, content, className, anchor = "start") => svg("text", { x, y, class: className, "text-anchor": anchor }, content);
const mirror = (h, x, w = 0) => (h === 0 ? x : WIDTH - x - w);

export class Stage {
  constructor({ onPacket, onBlock }) {
    this.onPacket = onPacket;
    this.onBlock = onBlock;
    this.chosen = null;
    this.art = svg("g");
    this.middle = svg("g");
    this.packets = svg("g");
    this.root = svg("svg", { class: "rs-stage", role: "group", "aria-label": "Host a on the left, host b on the right and the switch between them" },
      svg("defs", {}, ["rest", "lit"].map((kind) => svg("marker", { id: `rs-tip-${kind}`, viewBox: "0 0 8 8", refX: 6, refY: 4, markerUnits: "userSpaceOnUse", markerWidth: 10, markerHeight: 10, orient: "auto" }, svg("path", { d: "M0 0L8 4L0 8z", class: `rs-tip-${kind}` })))),
      this.art, this.middle, this.packets);
    // On a small screen the graphs stay in view beside either host.
    this.strip = svg("svg", { class: "rs-strip", viewBox: `${CHARTS.x - 4} 0 ${CHARTS.w + 8} 92`, "aria-hidden": "true" });
    this.look("all");
  }

  /** Shows everything, or on a small screen only one place. */
  look(place) {
    const views = { all: [0, WIDTH], 0: [0, NARROW], 1: [WIDTH - NARROW, NARROW], switch: [440, 536] };
    this.narrow = place !== "all";
    this.place = place;
    this.hideOthers();
    this.drawStrip();
    this.root.setAttribute("viewBox", `${views[place][0]} 0 ${views[place][1]} ${HEIGHT}`);
  }

  /** What a small screen does not show must not take the focus either. */
  hideOthers() {
    for (const group of this.root.querySelectorAll("[data-place]")) group.setAttribute("visibility", this.narrow && group.dataset.place !== String(this.place) ? "hidden" : "visible");
  }

  /** A new run. What it never uses is left out from the start, so that
      nothing appears halfway through. */
  open(states, beats, everything) {
    this.states = states;
    this.beats = beats;
    this.shown = [0, 1].map((h) => new Set(everything ? Object.keys(BLOCKS) : states.at(-1).hosts[h].regions.length > 0 ? ["memory", "keys", "context"] : ["context"]));
    for (const walk of beats.flatMap((beat) => beat.parts).flatMap((part) => part.walks)) for (const id of walk.stages.flat()) this.shown[walk.host].add(id);
    const { marking } = states[0].config;
    this.tanks = [0, 1].filter((to) => {
      const port = states.at(-1).ports[to];
      return everything || port.dropped + port.pauses > 0 || (marking.enabled && port.peak >= marking.low);
    });
    const cut = [0, 1].filter((h) => states.at(-1).hosts[h].limiter.cuts > 0);
    const full = [0, 1].filter((h) => states.some((s) => s.hosts[h].qp.waiting === "replay_full"));
    this.charts = [
      ...this.tanks.map((to) => ({ title: `Queue to ${HOSTS[to]}`, open: ["Switch", null], read: (s) => s.ports[to].bytes, show: kilobytes, held: (s) => s.hosts[1 - to].qp.paused,
        // PFC counts only what one sender has queued. It needs a line of its
        // own once others are in the queue too.
        share: states.some((s) => s.ports[to].bytes !== s.ports[to].from_peer) ? (s) => s.ports[to].from_peer : null, says: `thin: ${HOSTS[1 - to]}'s own, which PFC counts`,
        top: Math.max(states.at(-1).ports[to].peak, ...this.levels().map(([, at]) => at), 1) * 1.08, levels: this.levels() })),
      ...cut.map((h) => ({ title: `Sending rate of ${HOSTS[h]}`, open: ["DCQCN", h], read: (s) => s.hosts[h].limiter.rate, show: percent, held: (s) => s.hosts[h].qp.paused, top: 65536, levels: [] })),
      ...(this.tanks.length + cut.length > 0 ? [] : full).map((h) => ({ title: `Replay buffer of ${HOSTS[h]}`, open: ["PSN", h], read: (s) => s.hosts[h].replay.length, show: (n) => `${n} of ${states[0].config.replay}`,
        held: (s) => s.hosts[h].qp.waiting === "replay_full", shade: "shaded: full, so nothing can be sent", top: states[0].config.replay * 1.08, levels: [["full", states[0].config.replay, "rs-mark"]] })),
    ].slice(0, 3);
  }

  /** The thresholds a queue is held against, lowest first. */
  levels() {
    const { marking, pausing, buffer } = this.states[0].config;
    return [
      marking.enabled && ["Kmin", marking.low, "rs-mark"], marking.enabled && ["Kmax", marking.high, "rs-mark"],
      pausing.enabled && ["XON", pausing.go, "rs-stop"], pausing.enabled && ["XOFF", pausing.stop, "rs-stop"],
    ].filter(Boolean).filter(([, bytes]) => bytes <= buffer).sort((p, q) => p[1] - q[1]);
  }

  /** Draws beat number "count", the count of beats told so far. Returns how
      long it takes, when played, until its main block turns solid. */
  draw(count, { resting = false, still = false, tempo = 1 } = {}) {
    const beat = this.beats[count - 1];
    const after = this.states[beat ? (resting ? beat.from : beat.to) : 0];
    const before = this.states[beat ? beat.from : 0];
    const gap = STAGE_MS * tempo;
    this.sizes = new Map();
    const parts = [];
    const arrows = [];
    const badges = [];
    let end = 0;
    for (const h of [0, 1]) {
      const walk = (!resting && beat?.walks.find((w) => w.host === h)) || { host: h, stages: [], peak: null, faults: new Set() };
      // When each block lights: in the order the beat first reaches it.
      const lights = new Map();
      for (const id of walk.stages.flat()) if (!lights.has(id)) lights.set(id, lights.size * gap);
      const own = lights.size * gap;
      end = Math.max(end, own);
      parts.push(svg("g", { "data-place": h }, this.drawHost(h, after, before, beat, walk, lights, own)));
      this.drawWalk(walk, lights, gap, arrows, badges);
    }
    parts.push(...this.drawCables(after));
    this.art.replaceChildren(...parts, ...arrows, ...badges, ...this.drawMissing(resting ? count - 1 : count));
    this.drawMiddle(beat ? (resting ? beat.from : beat.to) : 0, resting ? null : beat);
    this.root.classList.toggle("rs-still", still);
    this.hideOthers();
    return still ? 0 : end;
  }

  /** The switch and its charts as they were in one recorded state. */
  drawMiddle(index, beat = null) {
    refill(this.middle, this.drawSwitch(this.states[index], beat), ...this.drawCharts(index));
    if (this.narrow) this.hideOthers();
    this.index = index;
    this.drawStrip();
  }

  drawStrip() {
    const shown = this.narrow && this.place !== "switch" && this.charts?.length > 0;
    this.strip.toggleAttribute("hidden", !shown);
    if (!shown) return;
    this.strip.replaceChildren(...this.drawCharts(this.index ?? 0));
    // The same graphs can be reached by keyboard under Switch.
    for (const chart of this.strip.children) { chart.removeAttribute("tabindex"); chart.removeAttribute("data-place"); }
  }

  /** The arrows between the blocks of a walk, and the numbers of its stages. */
  drawWalk(walk, lights, gap, arrows, badges) {
    const used = new Map();
    walk.stages.forEach((stage, i) => {
      for (let k = 1; k < stage.length; k++) {
        const route = ROUTES[`${stage[k - 1]} ${stage[k]}`];
        if (!route) continue;
        arrows.push(svg("path", { d: route, pathLength: 1, class: "rs-arrow", "marker-end": "url(#rs-tip-lit)", transform: walk.host === 0 ? null : `translate(${WIDTH} 0) scale(-1 1)`, style: `--at:${Math.max(0, lights.get(stage[k]) - gap * 0.6)}ms` }));
      }
      if (walk.stages.length > 1) {
        const b = BLOCKS[stage.at(-1)];
        const same = used.get(stage.at(-1)) ?? 0;
        used.set(stage.at(-1), same + 1);
        badges.push(svg("g", { class: "rs-badge", transform: `translate(${mirror(walk.host, b.x, b.w) + b.w - 6 - same * 20} ${b.y + 1})`, style: `--at:${lights.get(stage.at(-1))}ms` }, svg("circle", { r: 9 }), text(0, 4, String(i + 1), null, "middle")));
      }
    });
  }

  /** The past of each queue and rate, up to one state. The axis is the length
      of the whole run, and a tint covers the time the sender was paused. */
  drawCharts(index) {
    const n = this.charts.length;
    const wide = (CHARTS.w - (n - 1) * CHARTS.gap) / Math.max(1, n);
    const past = this.states.slice(0, index + 1);
    const total = Math.max(1, this.states.at(-1).now);
    const { top, bottom } = CHARTS;
    return this.charts.map((chart, i) => {
      const left = CHARTS.x + i * (wide + CHARTS.gap);
      const right = left + wide - (chart.levels.length > 0 ? 38 : 0);
      const x = (tick) => left + (tick / total) * (right - left);
      const y = (v) => bottom - (Math.min(v, chart.top) / chart.top) * (bottom - top);
      let last = chart.read(past[0]);
      let d = `M${left} ${y(last)}`;
      let own = chart.share && `M${left} ${y(chart.share(past[0]))}`;
      const held = [];
      let since = null;
      for (const state of past) {
        const v = chart.read(state);
        if (v !== last) d += `H${x(state.now).toFixed(1)}V${y(v).toFixed(1)}`;
        last = v;
        if (own) own += `H${x(state.now).toFixed(1)}V${y(chart.share(state)).toFixed(1)}`;
        if (chart.held(state)) since ??= state.now;
        else if (since !== null) { held.push([since, state.now]); since = null; }
      }
      const now = past.at(-1).now;
      if (since !== null) held.push([since, now]);
      let floor = Infinity;
      return svg("g", { class: "rs-history", "data-place": "switch", "data-key": chart.title, ...pressable(`${chart.title}, now ${chart.show(last)}: show its state`, () => this.onBlock(...chart.open)) },
        svg("rect", { x: left - 4, y: 0, width: wide + 8, height: 90, rx: 4, class: "rs-hit" }),
        text(left, 13, chart.title, "rs-title"), text(right, 13, chart.show(last), "rs-figure", "end"),
        held.map(([from, to]) => svg("rect", { x: x(from), y: top, width: Math.max(1.5, x(to) - x(from)), height: bottom - top, class: `rs-held${chart.shade ? " rs-waits" : ""}` })),
        chart.levels.map(([name, at, kind]) => {
          floor = Math.min(y(at) + 4, floor - 11);
          return [svg("line", { x1: left, x2: right, y1: y(at), y2: y(at), class: `rs-level ${kind}` }), text(right + 5, floor, name, `rs-level-name ${kind}`)];
        }),
        svg("line", { x1: left, x2: right, y1: bottom, y2: bottom, class: "rs-axis" }),
        own && svg("path", { d: own, class: "rs-trace rs-own" }),
        svg("path", { d: `${d}H${x(now).toFixed(1)}`, class: "rs-trace" }), svg("circle", { cx: x(now), cy: y(last), r: 3.5, class: "rs-now" }),
        (chart.share || held.length > 0) && text(left, bottom + 13, chart.share ? chart.says : chart.shade ?? "shaded: paused by PFC", "rs-level-name"));
    });
  }

  drawHost(h, after, before, beat, walk, lights, end) {
    const left = h === 0 ? 0.5 : WIDTH - 439.5;
    const parts = [
      svg("rect", { x: left, y: 0.5, width: 439, height: 78, rx: 8, class: "rs-frame rs-dashed" }), text(left + 17, 15, `Host ${HOSTS[h]}`, "rs-title"),
      svg("rect", { x: left, y: 88.5, width: 439, height: 306, rx: 8, class: "rs-frame" }), text(left + 17, 108, `NIC ${HOSTS[h]}`, "rs-title"),
    ];
    const find = (...kinds) => beat.notes.findLast((n) => kinds.includes(n.kind));
    for (const [id, b] of Object.entries(BLOCKS)) {
      const [rest, share] = BLOCK_RESTS[id](after, h);
      if (!this.shown[h].has(id)) continue;
      const x = mirror(h, b.x, b.w);
      const lit = walk.host === h && lights.has(id);
      const classes = ["rs-block", `rs-${ROLES[id] ?? "path"}`, lit && "rs-lit", lit && walk.faults.has(id) && "rs-fault", lit && walk.peak === id && "rs-peak"];
      parts.push(svg("g", { class: classes.filter(Boolean).join(" "), style: lit ? `--at:${lights.get(id)}ms;--end:${end}ms` : null, ...pressable(`${b.name} of host ${HOSTS[h]}: show its state`, () => this.onBlock(NAMES[id] ?? "PSN", h)) },
        svg("rect", { x, y: b.y, width: b.w, height: b.h, rx: 6, class: "rs-box" }),
        svg("path", { d: `M${x + 3} ${b.y + 7}V${b.y + b.h - 7}`, class: "rs-edge" }),
        svg("title", {}, `${b.name}: ${BOXES[id][1]}`),
        text(x + 11, b.y + 19, b.name, "rs-name"),
        lit ? svg("text", { x: x + 11, y: b.y + 37, class: "rs-value" }, value(BLOCK_VALUES[id](before, h, find), BLOCK_VALUES[id](after, h, find))) : text(x + 11, b.y + 37, rest, "rs-rest"),
        share !== undefined && [
          svg("rect", { x: x + 11, y: b.y + b.h - 7, width: b.w - 22, height: 3, rx: 1.5, class: "rs-meter" }),
          share > 0 && svg("rect", { x: x + 11, y: b.y + b.h - 7, width: Math.max(2, (b.w - 22) * share), height: 3, rx: 1.5, class: "rs-full" }),
        ]));
    }
    return parts;
  }

  drawSwitch(after, beat) {
    const { x, y, w, h } = SWITCH;
    const { buffer, slowdown } = after.config;
    const own = beat?.parts.filter((part) => part.place === "switch") ?? [];
    const acts = own.length > 0;
    const bad = own.some((part) => part.bad);
    const inside = svg("g", { "data-place": "switch", "data-key": "switch", class: `rs-switch${acts ? " rs-lit" : ""}${bad ? " rs-fault" : ""}`, ...pressable("Switch: show its queues", () => this.onBlock("Switch", null)) },
      svg("rect", { x, y, width: w, height: h, rx: 8, class: "rs-frame" }), text(x + 12, y + 19, "Switch", "rs-title"));
    if (acts) {
      const of = (kind) => beat.notes.find((n) => n.kind === kind);
      const says = of("packet_dropped") ? `drops ${own.length > 1 ? `${own.length}×` : of("packet_dropped").value}` : of("pause_sent") ? `pauses ${HOSTS[of("pause_sent").host]}` : of("unpause_sent") ? `resumes ${HOSTS[of("unpause_sent").host]}`
        : of("packet_marked") ? `marks ${of("packet_marked").value}` : of("other_dropped") ? "drops" : "burst";
      inside.append(svg("rect", { x: x + 63, y: y + 5, width: 81, height: 21, rx: 5, class: "rs-pill" }), text(x + 103.5, y + 20, says, "rs-pill-text", "middle"));
    }
    // The first packet in each queue is already going out; only the rest wait.
    const sending = after.ports.filter((port) => port.queue.length > 0).length;
    const waiting = after.ports.reduce((sum, port) => sum + port.queue.length, 0) - sending;
    if (this.tanks.length === 0) {
      if (sending > 0) inside.append(text(x + w / 2, y + h / 2 + 12, `${sending} sending${waiting > 0 ? `, ${waiting} waiting` : ""}`, "rs-note", "middle"));
      return inside;
    }
    const levels = this.levels();
    const peak = Math.max(...this.states.at(-1).ports.map((p) => p.peak), ...levels.map(([, bytes]) => bytes));
    const scale = Math.min(buffer, peak * 1.1);
    const at = (bytes) => TANK.bottom - Math.min(1, bytes / scale) * (TANK.bottom - TANK.top);
    const marked = new Set(after.wire.filter((f) => f.packet.ecn === "congested").map((f) => f.id));
    for (const to of this.tanks) {
      const port = after.ports[to];
      const tx = TANK.xs[to];
      let filled = 0;
      inside.append(svg("rect", { x: tx, y: TANK.top, width: TANK.w, height: TANK.bottom - TANK.top, rx: 4, class: "rs-tank" }));
      for (const entry of port.queue) {
        const low = at(filled);
        filled += entry.bytes;
        inside.append(svg("rect", { x: tx + 3, y: at(filled), width: TANK.w - 6, height: Math.max(0.8, low - at(filled) - 0.8), class: entry.flight === null ? "rs-other" : marked.has(entry.flight) ? "rs-queued rs-ce" : "rs-queued" }));
      }
      for (const [, bytes, kind] of levels) inside.append(svg("line", { x1: tx, x2: tx + TANK.w, y1: at(bytes), y2: at(bytes), class: `rs-level ${kind}` }));
      const end = to === 0 ? [tx, "start"] : [tx + TANK.w, "end"];
      inside.append(text(end[0], TANK.bottom + 18, kilobytes(port.bytes), "rs-note", end[1]), text(end[0], TANK.bottom + 34, `to ${HOSTS[to]}${slowdown[to] > 1 ? `, 1/${slowdown[to]} speed` : ""}`, "rs-note", end[1]));
    }
    // Names of levels that nearly coincide are pushed apart.
    let floor = Infinity;
    for (const [name, bytes, kind] of levels) {
      floor = Math.min(at(bytes) + 4, floor - 13);
      inside.append(text(TANK.xs[1] - 6, floor, name, `rs-level-name ${kind}`, "end"));
    }
    return inside;
  }

  drawCables(after) {
    const cable = (x1, x2, y) => svg("line", { x1, x2, y1: y, y2: y, class: "rs-cable", "marker-end": "url(#rs-tip-rest)" });
    const [[n1, n2], [f1, f2]] = [CABLES.near, CABLES.far];
    return [
      cable(n1, n2, CABLES.out), cable(f2, f1, CABLES.out), cable(f1, f2, CABLES.in), cable(n2, n1, CABLES.in),
      after.hosts.map(({ qp }, h) => qp.paused && svg("g", { class: "rs-paused", transform: `translate(${h === 0 ? n1 + 4 : f2 - 4} ${CABLES.out})` }, svg("line", { y1: -20, y2: 20 }), text(h === 0 ? 8 : -8, 33, "paused by PFC", null, h === 0 ? "start" : "end"))).filter(Boolean),
    ].flat();
  }

  /** Where packets were lost, until something makes up for them. */
  drawMissing(count) {
    const groups = new Map();
    for (const lost of missing(this.beats, count, this.states)) {
      const key = `${lost.from} ${lost.hop === "to_host" ? "to_host" : "to_switch"}`;
      groups.set(key, [...(groups.get(key) ?? []), lost]);
    }
    return [...groups].map(([key, lost]) => {
      const [from, hop] = key.split(" ");
      // A small screen shows only the end of the cable at the host.
      const [start, stop] = hop === "to_switch" ? CABLES.near : CABLES.far;
      const middle = !this.narrow ? (start + stop) / 2 : hop === "to_switch" ? start + 22 : stop - 22;
      const name = ({ kind, psn }) => (kind === "congestion_notification" ? "CNP" : kind === "acknowledge" ? `ACK ${psn}` : psn === undefined ? kind : String(psn));
      // No room for a name on a small screen; the sentence gives it.
      const says = this.narrow ? "lost" : lost.length > 2 ? `${lost.length} lost` : `${lost.map(name).join(", ")} lost`;
      const wide = says.length * 7 + 16;
      return svg("g", { class: "rs-lost", transform: `translate(${mirror(Number(from), middle)} ${hop === "to_switch" ? CABLES.out : CABLES.in})` },
        svg("path", { d: "M-7 -7l14 14M7 -7l-14 14" }), svg("rect", { x: -wide / 2, y: 18, width: wide, height: 25, rx: 5 }), text(0, 35, says, null, "middle"));
    });
  }

  /** The packets on the cables at one moment. "focus" is the one this beat is
      about, "hidden" one that has yet to leave. */
  drawWire(wire, now, focus = null, hidden = null) {
    const cables = new Map();
    for (const f of wire) {
      if (f.hop === "in_switch" || f.id === hidden) continue;
      // The module gives the time the last bit leaves. A packet is drawn from
      // its first bit, or two in a row would sit on the same spot.
      const first = f.sent_at - Math.max(1, Math.ceil(f.wire_length / 1024));
      const done = Math.min(1, Math.max(0, (now - first) / (f.arrives_at - first)));
      const key = `${f.from} ${f.hop}`;
      cables.set(key, [...(cables.get(key) ?? []), { f, done }]);
    }
    const chips = [];
    for (const list of cables.values()) {
      const [start, stop] = list[0].f.hop === "to_switch" ? CABLES.near : CABLES.far;
      // A crowd is drawn as a few chips that each stand for several packets.
      list.sort((p, q) => p.done - q.done || q.f.id - p.f.id);
      const room = stop - start - 8;
      const each = list.length * 28 > room ? Math.ceil(list.length / Math.floor(room / 50)) : 1;
      // While a beat plays, chips may come to stand for more packets but not
      // for fewer, or their names would flicker.
      const key = `${list[0].f.from} ${list[0].f.hop}`;
      const size = Math.max(each, this.sizes?.get(key) ?? 1);
      this.sizes?.set(key, size);
      const groups = [];
      for (let i = 0; i < list.length; i += size) groups.push(list.slice(i, i + size));
      const placed = groups.map((group) => {
        const names = group.map(({ f }) => label(f));
        const says = group.length > 1 ? `${names.at(-1)}–${names[0]}` : names[0];
        const wide = says.length * 7 + 12;
        return { group, says, wide, x: start + 4 + wide / 2 + group.at(-1).done * (stop - start - wide - 12) };
      });
      // Neighbours are moved apart, first towards the far end, then back.
      for (let i = 1; i < placed.length; i++) placed[i].x = Math.max(placed[i].x, placed[i - 1].x + (placed[i - 1].wide + placed[i].wide) / 2 + 2);
      let limit = stop - 8;
      for (const chip of placed.toReversed()) {
        chip.x = Math.min(chip.x, limit - chip.wide / 2);
        limit = chip.x - chip.wide / 2 - 2;
      }
      for (const chip of placed) chips.push(this.drawChip(chip, focus));
    }
    // The one this beat is about goes on top.
    refill(this.packets, ...chips.sort((p, q) => p.solid - q.solid).map((chip) => chip.node));
  }

  drawChip({ group, says, wide, x }, focus) {
    const pick = group.find(({ f }) => f.id === this.chosen) ?? group.find(({ f }) => f.id === focus) ?? group.at(-1);
    const { f } = pick;
    // Choosing a chip again moves on through the packets it stands for.
    const next = f.id === this.chosen ? group.at(group.indexOf(pick) - 1) : pick;
    const solid = group.some((p) => p.f.id === focus);
    const chosen = f.id === this.chosen;
    // One name at a time: the packet the reader chose, or else this beat's.
    // A small screen has no room for it, and the sentence says it too.
    const named = !this.narrow && (chosen || (solid && this.chosen === null));
    const control = f.frame !== "roce";
    const bad = f.frame === "pause" || (!control && f.packet.opcode === "acknowledge" && f.packet.syndrome !== "ack");
    const ce = !control && f.packet.ecn === "congested";
    const name = control ? `PFC ${f.frame === "pause" ? "pause" : "resume"}` : packetName(f.packet).split(",")[0];
    const number = control || f.packet.opcode === "congestion_notification" ? "" : ` ${f.packet.psn}`;
    // A name extends away from the host, never over its blocks.
    const away = (f.from === 0) === (f.hop === "to_switch");
    const full = `${name}${number}${ce ? ", CE" : ""}`;
    // Near the far end there is no room for that, and it turns round.
    const end = f.hop === "to_switch" ? CABLES.near[1] : CABLES.far[1];
    const leans = f.hop === "to_switch" && x - wide / 2 + full.length * 6.5 > end ? !away : away;
    const shown = !this.narrow || (this.place === "switch" ? true : Number(this.place) === (f.hop === "to_switch" ? f.from : 1 - f.from));
    return { solid: solid || chosen, node: svg("g", {
      visibility: shown ? "visible" : "hidden",
      class: `rs-packet${solid ? " rs-solid" : ""}${chosen ? " rs-chosen" : ""}${bad ? " rs-fault" : ""}${ce ? " rs-ce" : ""}`, "data-key": group.at(-1).f.id,
      transform: `translate(${mirror(f.from, x)} ${f.hop === "to_switch" ? CABLES.out : CABLES.in})`,
      ...pressable(`${name}${number && `, PSN${number}`}${ce ? ", marked CE" : ""}${group.length > 1 ? `, and ${group.length - 1} more` : ""}. Show its headers.`, () => this.onPacket(next.f.id)),
    }, svg("title", {}, `${name}${number}`), svg("rect", { x: -wide / 2, y: -13, width: wide, height: 26, rx: 5 }), text(0, 4.5, says, null, "middle"),
    (named || ce) && text(named ? (leans ? -wide / 2 : wide / 2) : 0, -20, named ? full : "CE", "rs-packet-name", !named ? "middle" : leans ? "start" : "end")) };
  }
}

// Two digits of the PSN: more would not fit a busy cable.
function label(f) {
  if (f.frame !== "roce") return f.frame === "pause" ? "XOFF" : "XON";
  return f.packet.opcode === "congestion_notification" ? "CNP" : String(f.packet.psn % 100).padStart(2, "0");
}

function value([, was], [prefix, is, suffix]) {
  const old = was !== is && was !== "" && is !== "";
  return [old && svg("tspan", { class: "rs-old" }, String(was)), old ? " → " : prefix && `${prefix} `, String(is), suffix && `${is === "" ? "" : " "}${suffix}`];
}
