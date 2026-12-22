// SPDX-License-Identifier: MIT

// Tells the story of every example, and of programs that reach the rarer
// events, and checks that no step is left without words, values or an end.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { Engine } from "../web/engine.js";
import { addStatement, change, STATEMENTS, verbs } from "../web/language.js";
import { PANELS } from "../web/panels.js";
import { beatsOf, BLOCK_RESTS, BLOCK_VALUES, MAX_TEXT, missing, tally } from "../web/story.js";
import { isBad, NOTES } from "../web/words.js";

// The panels build elements. Nothing here looks at them.
const node = () => ({ append() {}, setAttribute() {}, addEventListener() {}, dataset: {} });
globalThis.document = { createElement: node, createElementNS: node };

// What a page may count of a reader's program: the statements it knows,
// never other words or the comments.
assert.deepEqual(verbs("# Ada Lovelace\nreg a.s 64\nsend a.s # Ada\nAda wrote this\nreg b.d 64\npoll a"), ["poll", "reg", "send"]);

const { instance } = await WebAssembly.instantiate(await readFile(new URL("../zig-out/bin/verboce.wasm", import.meta.url)), {});
const engine = new Engine(instance.exports);

const programs = {
  "no retries left": "retry 1\nreg a.s 64\nreg b.d 64 write\ndrop a 1\ndrop a 2\nwrite a.s b.d\npoll a",
  "no receive, ever": "rnr_retry 1\nreg a.s 64\nsend a.s\npoll a",
  "a receive that is too small": "reg a.s 64\nreg b.i 16\nrecv b.i\nsend a.s\npoll a",
  "a bad local key": "reg a.s 64 pd 2\nreg b.d 64 write\nwrite a.s b.d\npoll a",
  "a full completion queue": "cq 1\nreg a.s 64\nreg b.d 64 write\nwrite a.s b.d\nwrite a.s b.d\nwait 500",
  "both hosts send": "reg a.s 4096 write\nreg b.d 4096 write\nwrite a.s b.d\nwrite b.d a.s\npoll a\npoll b",
  "a duplicate and a late packet": "reg a.s 4096\nreg b.d 4096 write\ndup a 2\ndelay a 3 50\nwrite a.s b.d\npoll a",
  "immediate data": "reg a.s 64\nreg b.d 64 write\nrecv b.d 0\nwrite_imm a.s b.d 64 7\npoll b",
  "a burst that does not fit": "buffer 4k\npfc off\nreg a.s 64\nburst b 12\nwait 100",
  "a repeated ACK": "reg a.s 1024\nreg b.d 1024 write\ndup b 1\nwrite a.s b.d\nwait 200\npoll a",
  "an ACK lost before a refusal": "reg a.s 1024\nreg b.y 1024 write\nreg b.n 1024 read\ndrop b 1\nwrite a.s b.y\nwrite a.s b.n\npoll a 2",
  "receives flushed with the pair": "reg a.s 64\nreg b.i 64\nreg b.n 64 read\nrecv b.i\nrecv b.i\nwrite a.s b.n\npoll a",
  "immediate data with no receive": "reg a.s 64\nreg b.d 64 write\nwrite_imm a.s b.d 64 7\nwait 60\npoll a",
  "a key withdrawn during a READ": "reg a.d 16k\nreg b.s 16k read\nread a.d b.s\nwait 30\ndereg b.s\npoll a",
  "a key withdrawn before a READ is repeated": "timeout 100\nreg a.d 1024\nreg b.s 1024 read\ndrop b 1\nread a.d b.s\nwait 40\ndereg b.s\npoll a",
  "READ data overtaken by an RNR NAK": "reg a.d 1024\nreg b.s 1024 read\nreg a.s 64\ndrop b 1\nread a.d b.s\nsend a.s\nwait 80\npoll a 2",
  "READ data overtaken by an ACK": "reg a.d 1024\nreg b.s 1024 read\nreg b.d 64 write\nreg a.s 64\ndrop b 1\nread a.d b.s\nwrite a.s b.d\npoll a 2",
  "work posted after a failure": "reg a.s 64\nreg b.n 64 read\nwrite a.s b.n\npoll a\nwrite a.s b.n\npoll a",
  "a lost notification": "replay 32\nslow b 4\ndrop b 1\nreg a.s 32k\nreg b.d 32k write\nwrite a.s b.d\npoll a",
  "a gap while the port is busy": "reg a.s 8k\nreg b.d 8k write\nreg b.s 8k\nreg a.d 8k write\ndrop a 2\nwrite a.s b.d\nwait 18\nwrite b.s a.d\npoll a\npoll b",
  "rate steps by bytes": "replay 32\nslow b 4\nrate_bytes 4k\nreg a.s 48k\nreg b.d 48k write\nwrite a.s b.d\npoll a",
  "a READ whose CQE does not fit": "cq 1\nreg a.d 64\nreg b.s 64 read\nread a.d b.s\nread a.d b.s\nwait 200",
  "READ data that acknowledges a WRITE": "reg a.s 64\nreg b.d 64 write\nreg b.s 64 read\nreg a.d 64\ndrop b 1\nwrite a.s b.d\nread a.d b.s\npoll a 2",
  "a gap in a marked packet": "reg a.s 4096\nreg b.d 4096 write\nburst b 20\ndrop a 1\nwrite a.s b.d\npoll a",
  "a repeat in a marked packet": "ecn 0 0\ntimeout 60\nreg a.s 64\nreg b.d 64 write\ndrop b 1\nwrite a.s b.d\nwait 50\nburst b 12\npoll a",
  "a poll that never ends": "poll a",
  "a mistake": "nonsense",
  "nothing": "",
};
for (const file of await readdir(new URL("../examples/", import.meta.url))) if (file.endsWith(".roce")) programs[file] = await readFile(new URL(`../examples/${file}`, import.meta.url), "utf8");

// What the page says about each example, and what it says a change will do.
const listing = JSON.parse(await readFile(new URL("../examples/examples.json", import.meta.url), "utf8"));
const notes = listing.flatMap((group) => group.examples);
assert.deepEqual(notes.map((e) => `${e.file}.roce`).sort(), Object.keys(programs).filter((name) => name.endsWith(".roce")).sort(), "every example is listed, once");
const note = notes[0];
for (const example of notes) {
  const source = programs[`${example.file}.roce`];
  const end = (text) => {
    const state = engine.record(text, []).at(-1);
    const each = (read) => state.hosts.map(read);
    const memory = Object.fromEntries(state.hosts.flatMap((h, i) => h.regions.map((r) => [r.name, engine.memory(state, i, r).join()])));
    return {
      memory, ticks: state.now, status: state.status, dropped: state.ports[1].dropped, pauses: state.ports[1].pauses, cuts: state.hosts[0].limiter.cuts,
      sent: each((h) => h.counters.packets_sent), resent: each((h) => h.counters.packets_resent), failed: [0, 1].filter((h) => state.hosts[h].qp.state === "failed"),
    };
  };
  const before = end(source);
  assert.equal(before.status, "done", `${example.file} finishes`);
  for (const suggestion of example.try) {
    const after = end(change(source, suggestion));
    for (const [what, value] of Object.entries(suggestion.expect)) {
      const where = `${example.file}, "${suggestion.say}": ${what}`;
      // For memory: whether a region ends up as it does in the example.
      if (what === "memory") for (const [region, same] of Object.entries(value)) assert.equal(after.memory[region] === before.memory[region], same, `${where} of ${region}`);
      else assert.deepEqual(after[what], value, where);
    }
    if (suggestion.expect.ticks) assert.ok(suggestion.expect.ticks === before.ticks || suggestion.say.includes(String(suggestion.expect.ticks)), `${example.file}: the text gives the tick that is checked`);
  }
}

const told = new Set();
function check(name, source, losses = [], every = false) {
  const states = engine.record(source, losses);
  tally(states);
  const beats = beatsOf(states, source, every);
  for (const state of states) for (const h of [0, 1]) for (const [id, rest] of Object.entries(BLOCK_RESTS)) {
    const [says, share = 0] = rest(state, h);
    assert.doesNotMatch(says, /undefined|null|NaN/, `${name}: ${id}`);
    assert.ok(says.length <= 16, `${name}: ${id} says ${says}, more than fits`);
    assert.ok(share >= 0 && share <= 1, `${name}: ${id} is ${share} full`);
  }
  let end = 0;
  beats.forEach((beat, i) => {
    const where = `${name}, beat ${i + 1}: ${beat.text}`;
    assert.equal(beat.from, end, `${where}: starts where the one before ended`);
    end = beat.to;
    assert.ok(beat.text.length > 0 && beat.text.length <= MAX_TEXT, `${where}: fits two lines`);
    assert.doesNotMatch(beat.text, /undefined|null|NaN/, where);
    assert.equal(beat.bad, beat.notes.some(isBad));
    const find = (...kinds) => beat.notes.findLast((n) => kinds.includes(n.kind));
    for (const walk of beat.walks) {
      const lit = new Set(walk.stages.flat());
      if (lit.size > 0) assert.ok(lit.has(walk.peak), `${where}: its main block is one it passes`);
      for (const id of walk.faults) assert.ok(lit.has(id), `${where}: ${id} is at fault but not lit`);
      for (const id of lit) assert.doesNotMatch(BLOCK_VALUES[id](states[beat.to], walk.host, find).join(" "), /undefined|null/, `${where}: ${id}`);
    }
    for (const { draw } of Object.values(PANELS)) for (const h of [0, 1]) draw({
      engine, states, before: states[beat.from], after: states[beat.to], beat, h, from: h, to: h, upTo: beat.to,
      lost: missing(beats, i + 1, states), rows: 4, packetId: states[beat.to].wire[0]?.id, view: {}, note, onLose() {},
    });
    for (const n of beat.notes) told.add(n.kind);
  });
  if (beats.length > 0) assert.equal(end, states.length - 1, `${name}: the story reaches the end`);
  return { states, beats };
}

for (const [name, source] of Object.entries(programs)) {
  const { states, beats } = check(name, source);
  const whole = check(name, source, [], true).beats;
  assert.equal(beats.reduce((sum, beat) => sum + beat.parts.length, 0), whole.length, `${name}: joining beats loses none`);
  if (name.endsWith(".roce")) assert.ok(beats.length <= 40, `${name}: ${beats.length} steps are too many for an example`);
  // Lose what is on the wire at a few moments, as a reader would.
  for (const beat of beats.filter((_, i) => i % 7 === 3)) {
    const state = states[beat.to];
    const flight = state.wire.find((f) => f.hop !== "in_switch");
    if (!flight) continue;
    const again = check(`${name}, with a loss`, source, [{ step: state.steps, flight: flight.id }]);
    assert.ok(again.beats.some((b) => b.byHand), `${name}: the loss is told`);
  }
}

// PFC frames carry no packet, so losing one must not be told as losing an ACK.
for (const frame of ["pause", "unpause"]) {
  const state = engine.record(programs["pause.roce"], []).find((s) => s.wire.some((f) => f.frame === frame));
  const loss = { step: state.steps, flight: state.wire.find((f) => f.frame === frame).id };
  const beat = check(`a lost ${frame}`, programs["pause.roce"], [loss]).beats.find((b) => b.byHand);
  assert.match(beat.text, frame === "pause" ? /PFC pause/ : /PFC resume/);
}

// The guide's statements against the parser's, their limits and defaults.
const parser = await readFile(new URL("../src/program.zig", import.meta.url), "utf8");
const known = ["Setting", "Verb"].flatMap((name) => parser.match(new RegExp(`const ${name} = enum \\{([^}]*)\\}`))[1].split(",").map((word) => word.trim()));
const listed = STATEMENTS.flatMap(([, , list]) => list);
assert.deepEqual([...new Set(listed.map((s) => s.add.split(" ")[0]))].sort(), known.sort(), "the guide lists what the parser knows");
const parses = (source) => engine.record(source, [])[0].status !== "invalid";
const { config } = engine.record("", [])[0];
for (const s of listed) {
  for (const [name, source] of [["an empty program", ""], ...Object.entries(programs).filter(([name]) => name.endsWith(".roce"))]) {
    const { text, line } = addStatement(source, s.add);
    assert.ok(parses(text), `${s.add} can be added to ${name}`);
    assert.ok(text.split("\n")[line].startsWith(s.add.split(" ")[0]), `${s.add}: the added line is found in ${name}`);
  }
  if (s.initial) assert.doesNotMatch(String(s.initial(config)), /undefined|NaN/, `${s.add} has a default`);
  if (s.low === undefined) continue;
  const line = (n) => (s.add.startsWith("reg") ? `reg a.x ${n}` : s.host ? `${s.add.split(" ").slice(0, 2).join(" ")} ${n}` : `${s.add.split(" ")[0]} ${n}`);
  for (const n of [s.low, s.high]) assert.ok(parses(line(n)), `${line(n)} is within limits`);
  for (const n of [s.low - 1, s.high + 1]) assert.ok(!parses(line(n)), `${line(n)} is past them`);
}

const carried = ["packet_queued", "packet_forwarded", "other_forwarded", "wait_over"];
const missed = Object.keys(NOTES).filter((kind) => !told.has(kind) && !carried.includes(kind));
assert.deepEqual(missed, [], "every kind of event is told by some program above");
console.log(`${Object.keys(programs).length} programs told, with every kind of event`);
