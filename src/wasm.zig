// SPDX-License-Identifier: MIT

//! The browser's view of the simulator.
//!
//! Text crosses through one shared buffer in each direction: the page writes
//! a program into the first and reads the state back from the second. There
//! is one session, as there is one page.

const std = @import("std");
const verboce = @import("verboce");

const Session = verboce.session.Session;

/// Raised whenever a call or the JSON changes shape, so that a page and a
/// module from different releases can tell.
const interface_version = 2;

var session: Session = undefined;
// One byte over the limit, so that a program that is too long arrives as
// such and is reported instead of being cut short.
var program: [verboce.session.max_source + 1]u8 = undefined;
var output: [256 * 1024]u8 = undefined;

export fn sim_version() u32 {
    return interface_version;
}

export fn sim_program() [*]u8 {
    return &program;
}

export fn sim_program_capacity() u32 {
    return program.len;
}

/// Loads a program of this length from the program buffer.
export fn sim_load(len: u32) void {
    session.load(program[0..@min(len, program.len)]);
}

/// Runs up to `count` steps and says how many there were to run.
export fn sim_step(count: u32) u32 {
    var ran: u32 = 0;
    while (ran < count and session.step()) ran += 1;
    return ran;
}

export fn sim_back() void {
    session.back();
}

export fn sim_go_to(step: u32) void {
    session.goTo(step);
}

export fn sim_lose(flight: u32) bool {
    return session.lose(flight);
}

/// Writes the state as JSON and returns its length.
export fn sim_state() u32 {
    var out = std.Io.Writer.fixed(&output);
    // Every list in the state has a fixed limit, and the buffer is larger
    // than all of them full.
    verboce.snapshot.write(&session, &out) catch return 0;
    return @intCast(out.end);
}

export fn sim_state_at() [*]const u8 {
    return &output;
}

/// One host's memory, live. Valid until the module is unloaded.
export fn sim_memory(host: u32) [*]const u8 {
    return &session.sim.hosts[host & 1].memory.bytes;
}

export fn sim_memory_size() u32 {
    return verboce.memory.size;
}
