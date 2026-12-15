// SPDX-License-Identifier: MIT

const std = @import("std");
const link = @import("rnic_sim").link;

const expectEqual = std.testing.expectEqual;

var wire: link.Link = undefined;

fn send(from: u1, at: u64, n: u24) link.Outcome {
    return wire.send(from, at, .{ .psn = n }, "data");
}

fn land() ?u24 {
    const slot = wire.next() orelse return null;
    wire.remove(slot);
    return wire.flights[slot].packet.psn;
}

test "packets arrive in the order they were sent" {
    wire.reset(10);
    _ = send(0, 5, 1);
    _ = send(1, 5, 2);
    _ = send(0, 6, 3);
    try expectEqual(1, land().?);
    try expectEqual(2, land().?);
    try expectEqual(3, land().?);
    try expectEqual(null, land());
}

test "a fault counts only its own host's packets" {
    wire.reset(10);
    try wire.arm(.{ .kind = .drop, .host = 0, .countdown = 2 });
    try expectEqual(false, send(0, 1, 1).dropped);
    try expectEqual(false, send(1, 1, 2).dropped);
    try expectEqual(true, send(0, 2, 3).dropped);
    try expectEqual(false, send(0, 3, 4).dropped);
}

test "a delayed packet is overtaken and a duplicated one lands twice" {
    wire.reset(10);
    try wire.arm(.{ .kind = .delay, .host = 0, .countdown = 1, .delay = 50 });
    try wire.arm(.{ .kind = .duplicate, .host = 0, .countdown = 2 });
    _ = send(0, 1, 1);
    _ = send(0, 2, 2);
    try expectEqual(2, land().?);
    try expectEqual(2, land().?);
    try expectEqual(1, land().?);
}
