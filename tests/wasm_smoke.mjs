// SPDX-License-Identifier: MIT

// Drives the built module the way a page does. The unit tests cover the
// model; this covers only what they cannot: the exports, the buffers, and
// that the freestanding build runs without importing anything.

import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const here = new URL(".", import.meta.url);
const { instance } = await WebAssembly.instantiate(
  await readFile(new URL("../zig-out/bin/rnic-sim.wasm", here)), {});
const sim = instance.exports;

const load = (text) => {
  const bytes = new TextEncoder().encode(text);
  new Uint8Array(sim.memory.buffer, sim.sim_program(), bytes.length).set(bytes);
  sim.sim_load(bytes.length);
};
const state = () => {
  const length = sim.sim_state();
  assert.notEqual(length, 0, "the state did not fit its buffer");
  return JSON.parse(new TextDecoder().decode(
    new Uint8Array(sim.memory.buffer, sim.sim_state_at(), length)));
};

assert.equal(sim.sim_version(), 2);

load(await readFile(new URL("../examples/lost-packet.rnic", here), "utf8"));
while (state().wire.length === 0) assert.equal(sim.sim_step(1), 1);
const before = state();
sim.sim_step(1);
sim.sim_back();
assert.deepEqual(state(), before);

sim.sim_step(100000);
const end = state();
assert.equal(end.status, "done");
assert.equal(end.hosts[0].counters.packets_resent, 3);
const bytes = (host, region) => new Uint8Array(
  sim.memory.buffer, sim.sim_memory(host) + region.addr, region.len).slice();
assert.deepEqual(bytes(0, end.hosts[0].regions[0]), bytes(1, end.hosts[1].regions[0]));

load("nonsense");
assert.equal(state().status, "invalid");
sim.sim_load(sim.sim_program_capacity() + 1);
assert.equal(state().status, "invalid");

console.log("wasm smoke test passed");
