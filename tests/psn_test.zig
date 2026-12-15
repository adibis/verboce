// SPDX-License-Identifier: MIT

const std = @import("std");
const psn = @import("rnic_sim").psn;

const expectEqual = std.testing.expectEqual;

test "distance is signed" {
    try expectEqual(3, psn.distance(10, 7));
    try expectEqual(-3, psn.distance(7, 10));
    try expectEqual(0, psn.distance(7, 7));
}

test "distance and advance cross the 24-bit wrap" {
    try expectEqual(2, psn.distance(1, 0xFFFFFF));
    try expectEqual(-2, psn.distance(0xFFFFFF, 1));
    try expectEqual(1, psn.advance(0xFFFFFF, 2));
}

test "a message takes whole packets, and an empty one takes one" {
    try expectEqual(1, psn.packetsFor(0, 1024));
    try expectEqual(1, psn.packetsFor(1024, 1024));
    try expectEqual(2, psn.packetsFor(1025, 1024));
}
