// SPDX-License-Identifier: MIT

// The simulator's page. It draws what the module reports and decides nothing
// about the hardware: if a fact is missing here, the module should report it.

const INTERFACE_VERSION = 1;
const HOSTS = ["a", "b"];
const SVG = "http://www.w3.org/2000/svg";

const el = (tag, attrs = {}, ...children) => fill(document.createElement(tag), attrs, children);
const svg = (tag, attrs = {}, ...children) => fill(document.createElementNS(SVG, tag), attrs, children);
function fill(node, attrs, children) {
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value !== null && value !== false) node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat(2).filter((c) => c !== null && c !== undefined));
  return node;
}

const hex = (n, width = 4) => "0x" + n.toString(16).toUpperCase().padStart(width, "0");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const OPCODES = {
  send_first: "SEND First", send_middle: "SEND Middle", send_last: "SEND Last", send_only: "SEND Only",
  write_first: "WRITE First", write_middle: "WRITE Middle", write_last: "WRITE Last", write_only: "WRITE Only",
  write_last_imm: "WRITE Last with Immediate", write_only_imm: "WRITE Only with Immediate",
  read_request: "READ Request", read_response_first: "READ Response First",
  read_response_middle: "READ Response Middle", read_response_last: "READ Response Last",
  read_response_only: "READ Response Only", acknowledge: "Acknowledge",
};
const SYNDROMES = {
  ack: "ACK", receiver_not_ready: "RNR NAK", sequence_error: "NAK, sequence error",
  invalid_request: "NAK, invalid request", remote_access_error: "NAK, remote access error",
  remote_operation_error: "NAK, remote operational error",
};
const OPERATIONS = { send: "SEND", write: "WRITE", write_imm: "WRITE with immediate", read: "READ", recv: "receive" };
const STATUSES = {
  success: "success", local_protection_error: "local protection error", local_length_error: "local length error",
  remote_access_error: "remote access error", remote_invalid_request: "remote invalid request",
  remote_operation_error: "remote operation error", retry_exceeded: "retries exhausted",
  rnr_retry_exceeded: "receiver-not-ready retries exhausted", flushed: "flushed",
};
const STALLS = {
  idle: "nothing to send",
  failed: "the queue pair is in its error state",
  receiver_not_ready: "backing off: the peer had no receive posted",
  replay_full: "waiting for room in the replay buffer",
  too_many_reads: "waiting: too many READs are outstanding",
  bad_local_buffer: "waiting for older work before failing: a local buffer was refused",
};

const isAnswer = (opcode) => opcode === "acknowledge" || opcode.startsWith("read_response");
// Packets and the notes about them carry the same two fields.
const packetName = (p) => (p.opcode === "acknowledge" ? SYNDROMES[p.syndrome] : OPCODES[p.opcode]);
function packetClass(p) {
  if (p.opcode === "acknowledge") return p.syndrome === "ack" ? "ack" : "nak";
  return p.opcode === "read_request" ? "request" : "data";
}

// Which block a note belongs to, and how to say it.
const NOTES = {
  work_posted: ["sends", (n) => `posts work request ${n.value} (${plural(n.bytes, "byte")})`],
  receive_posted: ["receives", (n) => `posts receive ${n.value} (${plural(n.bytes, "byte")})`],
  completion_polled: ["completions", (n) => `takes the completion of work request ${n.value}: ${STATUSES[n.status]}`],
  work_fetched: ["sends", (n) => `fetches work request ${n.value} from the send queue`],
  payload_read: ["memory", (n) => `reads ${plural(n.bytes, "byte")} from memory at ${hex(n.value)}`],
  packet_sent: [(n) => (isAnswer(n.opcode) ? "answers" : "replay"), (n) => `sends ${packetName(n)}, PSN ${n.value}`],
  packet_resent: ["replay", (n) => `resends ${packetName(n)}, PSN ${n.value}`],
  packet_lost: ["wire", (n) => `loses PSN ${n.value} (${packetName(n)}) on the wire`],
  packet_duplicated: ["wire", (n) => `has PSN ${n.value} duplicated on the wire`],
  packet_delayed: ["wire", (n) => `has PSN ${n.value} held up on the wire`],
  packet_arrived: [(n) => (isAnswer(n.opcode) ? "requester" : "check"), (n) => `receives ${packetName(n)}, PSN ${n.value}`],
  packet_ignored: ["requester", (n) => `ignores PSN ${n.value}`],
  duplicate_seen: ["check", (n) => `has seen PSN ${n.value} before, and only answers it again`],
  gap_seen: ["check", (n) => `expected an earlier packet than PSN ${n.value}, and drops it`],
  receive_missing: ["receives", (n) => `has no receive posted for PSN ${n.value}`],
  receive_taken: ["receives", (n) => `uses receive ${n.value} for this message`],
  key_accepted: ["keys", (n) => `finds key ${hex(n.value)} valid for this access`],
  key_refused: ["keys", (n) => `refuses the access through key ${hex(n.value)}`],
  payload_written: ["memory", (n) => `writes ${plural(n.bytes, "byte")} to memory at ${hex(n.value)}`],
  acknowledged: ["replay", (n) => `frees the replay entry of PSN ${n.value}`],
  went_back: ["requester", (n) => `moves its sending position to PSN ${n.value}`],
  timer_expired: ["requester", (n) => `has waited too long for an answer to PSN ${n.value}`],
  wait_over: ["requester", () => "has finished backing off"],
  completion_written: ["completions", (n) => `writes the completion of work request ${n.value}: ${STATUSES[n.status]}`],
  completion_lost: ["completions", (n) => `has no room for the completion of work request ${n.value}`],
  pair_failed: ["requester", () => "moves its queue pair to the error state"],
};
const noteBlock = (n) => {
  const block = NOTES[n.kind][0];
  return typeof block === "function" ? block(n) : block;
};
const noteText = (n) => `Host ${HOSTS[n.host]} ${NOTES[n.kind][1](n)}.`;
// One line has to stand for a step in the list of steps: what went wrong if
// anything did, else the packet, else whatever came first.
const headline = (notes) => notes.find((n) => BAD_NOTES.has(n.kind)) ?? notes.find((n) => n.kind.startsWith("packet_")) ?? notes[0];
const BAD_NOTES = new Set(["packet_lost", "gap_seen", "receive_missing", "key_refused", "timer_expired", "completion_lost", "pair_failed"]);

class Engine {
  static async open(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`the simulator could not be downloaded (${response.status})`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    const version = instance.exports.sim_version();
    if (version !== INTERFACE_VERSION) throw new Error("the simulator and this page are from different releases");
    return new Engine(instance.exports);
  }
  constructor(sim) {
    this.sim = sim;
  }
  load(source) {
    // One byte more than the limit is enough for it to be refused.
    const bytes = new TextEncoder().encode(source).subarray(0, this.sim.sim_program_capacity());
    new Uint8Array(this.sim.memory.buffer, this.sim.sim_program(), bytes.length).set(bytes);
    this.sim.sim_load(bytes.length);
  }
  state() {
    const length = this.sim.sim_state();
    return JSON.parse(new TextDecoder().decode(new Uint8Array(this.sim.memory.buffer, this.sim.sim_state_at(), length)));
  }
  memory(host, region) {
    return new Uint8Array(this.sim.memory.buffer, this.sim.sim_memory(host) + region.addr, region.len);
  }
}

// The stage is one drawing, 900 by 452. Host b mirrors host a, so that the
// blocks next to the wire are the same on both sides.
const STAGE = { width: 900, height: 452, wireFrom: 300, wireTo: 600 };
const BLOCKS = {
  sends: { label: "Sends", x: 22, y: 44, w: 78, h: 58, slots: 16 },
  receives: { label: "Receives", x: 106, y: 44, w: 78, h: 58, slots: 16 },
  completions: { label: "Completions", x: 190, y: 44, w: 94, h: 58, slots: 32 },
  memory: { label: "Registered memory", x: 22, y: 112, w: 262, h: 92 },
  requester: { label: "Requester", x: 22, y: 248, w: 126, h: 78 },
  replay: { label: "Replay buffer", x: 158, y: 248, w: 126, h: 78, slots: 32 },
  check: { label: "Responder", x: 22, y: 340, w: 82, h: 86 },
  keys: { label: "Key table", x: 112, y: 340, w: 82, h: 86, slots: 8 },
  answers: { label: "Answers", x: 202, y: 340, w: 82, h: 86, slots: 16 },
};
const LANES = [286, 384];

class Stage {
  constructor(onLose) {
    this.onLose = onLose;
    this.hosts = HOSTS.map((name, h) => this.drawHost(name, h));
    this.packets = svg("g");
    this.clock = svg("text", { x: 450, y: 30, class: "rs-clock", "text-anchor": "middle" });
    this.root = svg("svg", { viewBox: `0 0 ${STAGE.width} ${STAGE.height}`, class: "rs-stage", role: "img", "aria-label": "Host a on the left and host b on the right, joined by a wire with the packets now in flight" },
      svg("defs", {}, svg("marker", { id: "rs-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: "auto" }, svg("path", { d: "M0 0L8 4L0 8z", class: "rs-arrowhead" }))),
      ...this.hosts.map((host) => host.group),
      svg("text", { x: 450, y: LANES[0] - 34, class: "rs-small", "text-anchor": "middle" }, "a to b"),
      svg("line", { x1: 300, x2: 598, y1: LANES[0], y2: LANES[0], class: "rs-wire", "marker-end": "url(#rs-arrow)" }),
      svg("text", { x: 450, y: LANES[1] + 42, class: "rs-small", "text-anchor": "middle" }, "b to a"),
      svg("line", { x1: 600, x2: 302, y1: LANES[1], y2: LANES[1], class: "rs-wire", "marker-end": "url(#rs-arrow)" }),
      this.packets, this.clock);
  }

  drawHost(name, h) {
    const place = (x, w) => (h === 0 ? x : STAGE.width - x - w);
    const nic = svg("rect", { x: place(12, 282), y: 222, width: 282, height: 214, rx: 8, class: "rs-nic" });
    const group = svg("g", {},
      svg("rect", { x: place(12, 282), y: 10, width: 282, height: 204, rx: 8, class: "rs-host" }),
      nic,
      svg("text", { x: place(12, 282) + 10, y: 30, class: "rs-title" }, `Host ${name}`),
      svg("text", { x: place(12, 282) + 10, y: 240, class: "rs-title" }, `NIC ${name}`));
    const blocks = {};
    for (const [id, b] of Object.entries(BLOCKS)) {
      const x = place(b.x, b.w);
      const box = svg("rect", { x, y: b.y, width: b.w, height: b.h, rx: 5, class: "rs-block" });
      const body = svg("g");
      group.append(svg("g", {}, box, svg("text", { x: x + 7, y: b.y + 15, class: "rs-label" }, b.label), body));
      blocks[id] = { box, body, x, y: b.y, w: b.w, h: b.h, slots: b.slots };
    }
    return { group, nic, blocks };
  }

  slots(block, kinds, limit = block.slots) {
    const columns = Math.min(8, limit);
    const size = (block.w - 14) / columns;
    const cells = [];
    for (let i = 0; i < limit; i++) {
      cells.push(svg("rect", {
        x: block.x + 7 + (i % columns) * size, y: block.y + 24 + Math.floor(i / columns) * 11,
        width: size - 2, height: 9, rx: 1.5, class: `rs-slot ${kinds[i] ?? ""}`,
      }));
    }
    block.body.replaceChildren(...cells);
  }

  lines(block, rows) {
    block.body.replaceChildren(...rows.map((row, i) => svg("text", { x: block.x + 7, y: block.y + 35 + i * 16, class: "rs-value" }, row)));
  }

  render(state, engine) {
    state.hosts.forEach((host, h) => {
      const { blocks, nic } = this.hosts[h];
      const failed = host.qp.state === "failed";
      nic.classList.toggle("rs-failed", failed);
      this.slots(blocks.sends, host.sends.map((w) => (w.packets_built > 0 ? "rs-active" : "rs-used")));
      this.slots(blocks.receives, host.receives.map(() => "rs-used"));
      this.slots(blocks.completions, host.completions.map((c) => (c.status === "success" ? "rs-good" : "rs-bad")), state.config.completions);
      this.slots(blocks.replay, host.replay.map((e) => (e.waiting_to_resend ? "rs-again" : "rs-active")), state.config.replay);
      this.slots(blocks.keys, host.regions.map((r) => (r.valid ? "rs-used" : "rs-bad")));
      this.slots(blocks.answers, host.answers.map((a) => (a.acknowledge && a.acknowledge.syndrome !== "ack" ? "rs-bad" : "rs-active")));
      this.lines(blocks.requester, failed ? ["error state"] : [
        `sends ${host.qp.send_psn}`, `oldest ${host.qp.oldest_unacked}`,
        host.qp.wait_until !== null ? `wait to ${host.qp.wait_until}` : host.qp.timer !== null ? `timer ${host.qp.timer}` : "timer off",
      ]);
      this.lines(blocks.check, failed ? ["error state"] : ["expects", String(host.qp.expected_psn), `MSN ${host.qp.msn}`]);
      this.drawMemory(blocks.memory, host, h, engine);
      const lit = new Map();
      for (const note of state.notes) if (note.host === h) lit.set(noteBlock(note), lit.get(noteBlock(note)) || BAD_NOTES.has(note.kind));
      for (const [id, block] of Object.entries(blocks)) {
        block.box.classList.toggle("rs-lit", lit.has(id));
        block.box.classList.toggle("rs-alarm", lit.get(id) === true);
      }
    });
    this.drawWire(state.wire, state.now);
  }

  // Each region is a strip of samples shaded by value: a transfer shows as
  // the same pattern growing on the other side.
  drawMemory(block, host, h, engine) {
    const shown = host.regions.slice(0, 4);
    const rows = shown.map((region, row) => {
      const bytes = engine.memory(h, region);
      const cells = Math.min(40, region.len);
      const y = block.y + 23 + row * 17;
      const width = (block.w - 84) / cells;
      return [
        svg("text", { x: block.x + 7, y: y + 10, class: "rs-value" }, region.name.length > 10 ? region.name.slice(0, 9) + "…" : region.name),
        ...Array.from({ length: cells }, (_, i) => {
          const at = Math.floor((i * region.len) / cells);
          let total = 0;
          const end = Math.max(at + 1, Math.floor(((i + 1) * region.len) / cells));
          for (let k = at; k < end; k++) total += bytes[k];
          const mean = total / (end - at);
          return svg("rect", { x: block.x + 76 + i * width, y, width: Math.max(width - 0.6, 0.6), height: 12, class: "rs-cell", style: `--rs-level:${(mean === 0 ? 0 : 0.2 + (mean / 255) * 0.8).toFixed(2)}` });
        }),
      ];
    });
    if (host.regions.length > shown.length) rows.push(svg("text", { x: block.x + 130, y: block.y + 15, class: "rs-small" }, `and ${host.regions.length - shown.length} more`));
    block.body.replaceChildren(...rows.flat());
  }

  drawWire(wire, now) {
    this.clock.textContent = `tick ${Math.floor(now)}`;
    this.packets.replaceChildren(...wire.filter((f) => f.sent_at <= now || f.arrives_at > now).map((f) => {
      const done = Math.min(1, Math.max(0, (now - f.sent_at) / Math.max(1, f.arrives_at - f.sent_at)));
      const along = STAGE.wireFrom + 24 + done * (STAGE.wireTo - STAGE.wireFrom - 48);
      const x = f.from === 0 ? along : STAGE.width - along;
      const name = `${packetName(f.packet)}, PSN ${f.packet.psn}. Click to lose it.`;
      const lose = () => this.onLose(f.id);
      return svg("g", {
        class: `rs-packet rs-${packetClass(f.packet)}`, transform: `translate(${x} ${LANES[f.from]})`, tabindex: 0, role: "button", "aria-label": name, onclick: lose,
        onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); lose(); } },
      }, svg("title", {}, name), svg("rect", { x: -20, y: -12, width: 40, height: 24, rx: 4 }), svg("text", { y: 4, "text-anchor": "middle" }, String(f.packet.psn)));
    }));
  }
}

function table(caption, heads, rows, empty) {
  return el("section", { class: "rs-table" }, el("h4", {}, caption),
    rows.length === 0 ? el("p", { class: "rs-empty" }, empty) : el("div", { class: "rs-scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, heads.map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, rows.map((row) => el("tr", { class: row.className ?? null }, row.cells.map((c) => el("td", {}, String(c)))))))));
}

const PANELS = {
  Connection: (state, host) => {
    const q = host.qp;
    const row = (name, value) => ({ cells: [name, value] });
    return [
      table("Requester", ["Field", "Value"], [
        row("State", q.state === "failed" ? "error" : "ready to send (RTS)"),
        row("Sending now", q.stall === null ? "yes" : STALLS[q.stall]),
        row("Next new PSN", q.next_psn), row("Sends next", q.send_psn), row("Oldest unacknowledged", q.oldest_unacked),
        row("Retry timer", q.timer === null ? "off" : `expires at tick ${q.timer}`),
        row("Retries left", q.retries_left),
        row("Receiver-not-ready retries left", q.receiver_retries_left === 7 ? "no limit" : q.receiver_retries_left),
      ]),
      table("Responder", ["Field", "Value"], [
        row("Expected PSN", q.expected_psn), row("Messages completed (MSN)", q.msn),
        row("Has sent a NAK and waits", q.complained ? "yes" : "no"),
      ]),
      table("Counted so far", ["Packets", "Count"], [
        row("Sent", host.counters.packets_sent), row("Of those, resent", host.counters.packets_resent),
        row("Received", host.counters.packets_received), row("Timer expiries", host.counters.timeouts),
      ]),
    ];
  },
  Queues: (state, host) => [
    table("Send queue", ["Id", "Operation", "Bytes", "Packets"], host.sends.map((w) => ({ cells: [w.id, OPERATIONS[w.operation], w.len, `${w.packets_built} of ${w.packets} built`] })), "Empty"),
    table("Receive queue", ["Id", "Address", "Bytes"], host.receives.map((w) => ({ cells: [w.id, hex(w.addr), w.len] })), "Empty"),
    table("Completion queue", ["Id", "Operation", "Status", "Bytes"], host.completions.map((c) => ({ className: c.status === "success" ? null : "rs-bad-row", cells: [c.work_id, OPERATIONS[c.operation] + (c.immediate === null ? "" : ` (${hex(c.immediate)})`), STATUSES[c.status], c.bytes] })), "Empty"),
    host.completions_lost > 0 ? el("p", { class: "rs-empty" }, `${plural(host.completions_lost, "completion")} lost: the queue was full`) : null,
  ],
  Replay: (state, host) => [
    table("Replay buffer", ["PSN", "Work", "Sent", "Where"], host.replay.map((e) => ({
      className: e.waiting_to_resend ? "rs-bad-row" : null,
      cells: [e.span > 1 ? `${e.psn} to ${(e.psn + e.span - 1) & 0xffffff}` : e.psn, e.work_id, plural(e.transmissions, "time"), e.waiting_to_resend ? "to be resent" : "awaiting an answer"],
    })), "Nothing is unacknowledged"),
    table("Answers waiting to leave", ["Answer", "PSN"], host.answers.map((a) => ({
      cells: a.acknowledge ? [SYNDROMES[a.acknowledge.syndrome], a.acknowledge.psn] : [`READ data, ${a.read.sent} of ${a.read.packets} sent`, (a.read.psn + a.read.sent) & 0xffffff],
    })), "None"),
  ],
  Keys: (state, host) => [
    table("Key table", ["Region", "Key", "Address", "Bytes", "Peer may"], host.regions.map((r) => ({
      className: r.valid ? null : "rs-bad-row",
      cells: [r.name, hex(r.key), hex(r.addr), r.len, !r.valid ? "deregistered" : [r.remote_write && "write", r.remote_read && "read"].filter(Boolean).join(", ") || "nothing"],
    })), "Nothing registered yet"),
  ],
  Memory: (state, host, h, engine) => host.regions.length === 0 ? [el("p", { class: "rs-empty" }, "Nothing registered yet")] : host.regions.map((r) => {
    const bytes = engine.memory(h, r).subarray(0, 128);
    const rows = [];
    for (let at = 0; at < bytes.length; at += 8) rows.push(`${hex(r.addr + at)}  ${Array.from(bytes.subarray(at, at + 8), (b) => b.toString(16).padStart(2, "0")).join(" ")}`);
    return el("section", { class: "rs-table" }, el("h4", {}, r.name + (r.len > 128 ? `, first 128 of ${r.len} bytes` : "")), el("pre", {}, rows.join("\n")));
  }),
};

const STATEMENTS = [
  ["reg a.src 4096 write read", "Register memory; write and read are what the peer may do"],
  ["fill a.src count", "Fill it with 0, 1, 2, … or with one byte"],
  ["write a.src b.dst 4096", "RDMA WRITE"],
  ["write_imm a.src b.dst 4096 7", "WRITE with immediate"],
  ["read a.dst b.src 4096", "RDMA READ, local region first"],
  ["send a.src 4096", "SEND"],
  ["recv b.inbox 4096", "Post a receive"],
  ["poll a 2", "Wait for two completions"],
  ["wait 50", "Let time pass"],
  ["dereg b.dst", "Withdraw a registration"],
  ["drop a 2", "Lose the second packet a sends from here on"],
  ["dup a 2", "Deliver it twice"],
  ["delay a 2 500", "Deliver it 500 ticks late"],
  ["mtu, latency, replay, cq, retry, rnr_retry, rnr_delay, timeout, psn", "Settings, each with a number, before everything else"],
];

const SPEEDS = { Slow: 60, Normal: 22, Fast: 6 };

export async function mount(root, { base, examples }) {
  const engine = await Engine.open(new URL("rnic-sim.wasm", base));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let state = null;
  let log = [];
  let running = false;
  let busy = false;
  let shownHost = 0;
  let shownPanel = "Connection";
  // Raised by anything that replaces the state, so that an animation still
  // running for the old one knows to give up.
  let generation = 0;

  const editor = el("textarea", { class: "rs-editor", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "off", "aria-label": "Program", oninput: () => load() });
  const marker = el("div", { class: "rs-marker", "aria-hidden": "true" });
  const gutter = el("div", { class: "rs-gutter", "aria-hidden": "true" });
  const verdict = el("p", { class: "rs-verdict", role: "status" });
  const stepText = el("div", { class: "rs-step", "aria-live": "polite" });
  const history = el("ol", { class: "rs-log", "aria-label": "Steps so far; choose one to return to it" });
  const panel = el("div", { class: "rs-panel" });
  const stage = new Stage((id) => {
    stop();
    // The packet drawn mid-flight may have landed in the state behind it.
    if (!engine.sim.sim_lose(id)) return;
    generation++;
    state = engine.state();
    const text = `${noteText(state.notes.at(-1))} You did that.`;
    log.push({ step: state.steps, now: state.now, texts: [text], headline: text, bad: true, byHand: true });
    render();
  });

  const button = (label, title, onclick) => el("button", { type: "button", class: "rs-button", title, onclick }, label);
  const backButton = button("Back", "One step back", () => { stop(); back(); });
  const stepButton = button("Step", "One step forward", () => { stop(); forward(true); });
  const runButton = button("Run", "Run until the end", () => (running ? stop() : run()));
  const endButton = button("To the end", "Run to the end at once", () => { stop(); toEnd(); });
  const resetButton = button("Restart", "Return to the start", () => { stop(); goTo(0); });
  runButton.classList.add("rs-primary");
  const speed = el("select", { "aria-label": "Speed" }, Object.keys(SPEEDS).map((name) => el("option", { selected: name === "Normal" }, name)));
  const chooser = el("select", { "aria-label": "Example program", onchange: () => choose(chooser.value) }, examples.map(([file, title]) => el("option", { value: file }, title)));

  const choice = (names, current, pick, label) => {
    const buttons = names.map((name, i) => el("button", { type: "button", class: "rs-tab", "aria-pressed": String(i === current), onclick: () => {
      buttons.forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
      pick(i);
      renderPanel();
    } }, name));
    return el("div", { class: "rs-tabs", role: "group", "aria-label": label }, buttons);
  };

  root.classList.add("rs");
  root.replaceChildren(
    el("div", { class: "rs-left" },
      el("label", { class: "rs-field" }, "Example", chooser),
      el("div", { class: "rs-code" }, gutter, el("div", { class: "rs-text" }, marker, editor)),
      verdict,
      el("details", { class: "rs-help" }, el("summary", {}, "Statements"),
        el("dl", {}, STATEMENTS.map(([code, text]) => [el("dt", {}, el("code", {}, code)), el("dd", {}, text)])))),
    el("div", { class: "rs-middle" },
      el("div", { class: "rs-controls" }, resetButton, backButton, stepButton, runButton, endButton, el("label", { class: "rs-field" }, "Speed", speed)),
      el("div", { class: "rs-scroll" }, stage.root), stepText, history),
    el("div", { class: "rs-right" },
      choice(["Host a", "Host b"], shownHost, (i) => { shownHost = i; }, "Host"),
      choice(Object.keys(PANELS), 0, (i) => { shownPanel = Object.keys(PANELS)[i]; }, "Structure"),
      panel));
  editor.addEventListener("scroll", placeMarker);
  root.addEventListener("keydown", (e) => {
    if (e.target === editor || e.target.tagName === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight") { e.preventDefault(); stepButton.click(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); backButton.click(); }
  });

  async function choose(file) {
    stop();
    const response = await fetch(new URL(`examples/${file}.rnic`, base));
    if (!response.ok) { verdict.textContent = "That example could not be downloaded."; return; }
    editor.value = await response.text();
    load();
  }

  function load() {
    stop();
    generation++;
    engine.load(editor.value);
    state = engine.state();
    log = [];
    render();
  }

  function advance() {
    const line = state.line;
    if (engine.sim.sim_step(1) === 0) return false;
    state = engine.state();
    const texts = state.notes.map(noteText);
    if (texts.length === 0) texts.push(`Line ${line} runs: ${editor.value.split("\n")[line - 1].split("#")[0].trim()}`);
    log.push({ step: state.steps, now: state.now, texts, headline: state.notes.length > 0 ? noteText(headline(state.notes)) : texts[0], bad: state.notes.some((n) => BAD_NOTES.has(n.kind)) });
    return true;
  }

  async function forward(animate) {
    if (busy || state.status !== "running") return;
    const before = state;
    if (!advance()) return;
    const mine = ++generation;
    const ticks = state.now - before.now;
    if (animate && ticks > 0 && before.wire.length > 0 && !reduced.matches) {
      busy = true;
      const length = Math.min(1400, Math.max(120, ticks * SPEEDS[speed.value]));
      await new Promise((resolve) => {
        const start = performance.now();
        const frame = (at) => {
          const done = Math.min(1, (at - start) / length);
          if (mine !== generation || done === 1) return resolve();
          stage.drawWire(before.wire, before.now + done * ticks);
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      busy = false;
      if (mine !== generation) return;
    }
    render();
  }

  function back() {
    if (state.steps > 0) goTo(state.steps - 1);
  }

  function goTo(step) {
    generation++;
    engine.sim.sim_go_to(step);
    state = engine.state();
    // Returning to a step undoes a loss made by hand just after it.
    log = log.filter((entry) => entry.step < step || (entry.step === step && !entry.byHand));
    render();
  }

  function toEnd() {
    generation++;
    while (state.status === "running" && advance());
    render();
  }

  async function run() {
    running = true;
    renderControls();
    while (running && state.status === "running") {
      await forward(true);
      const pause = reduced.matches ? 400 : SPEEDS[speed.value] * 14;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
    running = false;
    renderControls();
  }

  function stop() {
    running = false;
    renderControls();
  }

  function renderControls() {
    if (state === null) return;
    const over = state.status !== "running";
    runButton.textContent = running ? "Pause" : "Run";
    runButton.disabled = over && !running;
    stepButton.disabled = endButton.disabled = over;
    backButton.disabled = resetButton.disabled = state.steps === 0;
  }

  function placeMarker() {
    const height = parseFloat(getComputedStyle(editor).lineHeight);
    marker.style.transform = `translateY(${(state.line - 1) * height - editor.scrollTop}px)`;
    marker.hidden = state.line === 0;
    marker.classList.toggle("rs-wrong", state.status === "invalid" || state.status === "stuck" || state.status === "stopped");
    gutter.style.transform = `translateY(${-editor.scrollTop}px)`;
  }

  function renderPanel() {
    panel.replaceChildren(...PANELS[shownPanel](state, state.hosts[shownHost], shownHost, engine).filter(Boolean));
  }

  function render() {
    gutter.textContent = editor.value.split("\n").map((_, i) => i + 1).join("\n");
    placeMarker();
    verdict.textContent = {
      running: state.steps === 0 ? "Ready." : "", done: "The program has finished and the hardware is quiet.",
    }[state.status] ?? `Line ${state.line}: ${state.message}.`;
    verdict.classList.toggle("rs-wrong", !["running", "done"].includes(state.status));
    stage.render(state, engine);
    const last = log.at(-1);
    stepText.replaceChildren(...(last ? [el("strong", {}, `Step ${last.step}, tick ${last.now}`), el("ul", {}, last.texts.map((t) => el("li", {}, t)))] : [el("strong", {}, "Nothing has run yet."), el("p", {}, "Step through the program, or run it. Click a packet on the wire to lose it.")]));
    history.replaceChildren(...log.slice(-200).map((entry) => el("li", { class: entry.bad ? "rs-bad-row" : null }, el("button", { type: "button", onclick: () => { stop(); goTo(entry.step); } }, el("span", {}, `${entry.step}`), entry.headline))));
    history.scrollTop = history.scrollHeight;
    renderPanel();
    renderControls();
  }

  await choose(examples[0][0]);
}
