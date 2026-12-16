// SPDX-License-Identifier: MIT

// The module, with its buffers turned into text and objects.

const INTERFACE_VERSION = 2;
// Far beyond any run worth stepping through, and little enough to keep.
const MAX_STEPS = 4000;

export class Engine {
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

  /** Runs a program to its end and returns every state on the way. Each loss
      is a packet the reader removed: {step, flight}, oldest first. */
  record(source, losses) {
    this.source = source;
    this.losses = losses;
    this.load(source);
    const states = [{ ...this.state(), losses: 0 }];
    for (let done = 0; ;) {
      while (done < losses.length && losses[done].step === states.at(-1).steps) {
        this.sim.sim_lose(losses[done].flight);
        done += 1;
        states.push({ ...this.state(), losses: done, byHand: true });
      }
      if (states.length > MAX_STEPS || this.sim.sim_step(1) === 0) return states;
      states.push({ ...this.state(), losses: done });
    }
  }

  /** The bytes of a region as they were in a recorded state. */
  memory(state, host, region) {
    this.load(this.source);
    let steps = 0;
    for (const loss of this.losses.slice(0, state.losses)) {
      this.sim.sim_step(loss.step - steps);
      this.sim.sim_lose(loss.flight);
      steps = loss.step;
    }
    if (state.steps > steps) this.sim.sim_step(state.steps - steps);
    return new Uint8Array(this.sim.memory.buffer, this.sim.sim_memory(host) + region.addr, region.len);
  }
}
