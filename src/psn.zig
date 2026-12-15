// SPDX-License-Identifier: MIT

//! Packet sequence numbers: 24 bits, wrapping.
//!
//! Order between two of them only has meaning when they are less than half
//! the number space apart, which a connection's window guarantees. Every
//! comparison goes through the signed distance so that a wrap inside the
//! window cannot turn "just after" into "far before".

const std = @import("std");

pub const Psn = u24;

/// How far `a` is ahead of `b`. Negative when it is behind.
pub fn distance(a: Psn, b: Psn) i32 {
    return @as(i24, @bitCast(a -% b));
}

pub fn advance(psn: Psn, by: u32) Psn {
    return psn +% @as(Psn, @truncate(by));
}

/// How many packets a message of this length takes. An empty message still
/// takes one: its headers have to travel.
pub fn packetsFor(len: u32, mtu: u32) u32 {
    return @max(1, std.math.divCeil(u32, len, mtu) catch unreachable);
}
