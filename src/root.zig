// SPDX-License-Identifier: MIT

//! Public surface of the simulator core. The core allocates nothing and
//! touches no operating system interface, so the same code runs under the
//! unit tests and in a browser.

pub const completion = @import("completion.zig");
pub const link = @import("link.zig");
pub const memory = @import("memory.zig");
pub const packet = @import("packet.zig");
pub const psn = @import("psn.zig");
pub const ring = @import("ring.zig");
