// SPDX-License-Identifier: MIT

// The module, with its buffers turned into text and objects.

const INTERFACE_VERSION = 2;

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
  memory(host, region) {
    return new Uint8Array(this.sim.memory.buffer, this.sim.sim_memory(host) + region.addr, region.len);
  }
}
