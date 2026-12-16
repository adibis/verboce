// SPDX-License-Identifier: MIT

//! Public surface of the simulator core. The core allocates nothing and
//! touches no operating system interface, so the same code runs under the
//! unit tests and in a browser.

pub const completion = @import("completion.zig");
pub const link = @import("link.zig");
pub const memory = @import("memory.zig");
pub const network_switch = @import("network_switch.zig");
pub const packet = @import("packet.zig");
pub const program = @import("program.zig");
pub const psn = @import("psn.zig");
pub const queue_pair = @import("queue_pair.zig");
pub const rate_limiter = @import("rate_limiter.zig");
pub const requester = @import("requester.zig");
pub const ring = @import("ring.zig");
pub const session = @import("session.zig");
pub const sim = @import("sim.zig");
pub const snapshot = @import("snapshot.zig");
pub const trace = @import("trace.zig");
