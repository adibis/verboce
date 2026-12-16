// SPDX-License-Identifier: MIT

const std = @import("std");
const network_switch = @import("rnic_sim").network_switch;

const expectEqual = std.testing.expectEqual;
const Port = network_switch.Port;

fn verdicts(port: *Port, marking: network_switch.Marking, count: u32) [3]u32 {
    var seen: [3]u32 = @splat(0);
    for (0..count) |_| seen[@backingInt(port.admit(.{ .flight = 0, .bytes = 1000 }, 100_000, marking))] += 1;
    return seen;
}

test "nothing is marked below the low threshold and everything above the high" {
    var port: Port = .{};
    const marking: network_switch.Marking = .{ .low = 5000, .high = 5000 };
    try expectEqual([3]u32{ 6, 0, 0 }, verdicts(&port, marking, 6));
    try expectEqual([3]u32{ 0, 10, 0 }, verdicts(&port, marking, 10));
}

test "between the thresholds the share of marks follows the queue" {
    // Held at the middle of the range, where half of 40 percent is due.
    var port: Port = .{ .bytes = 10_000 };
    const marking: network_switch.Marking = .{ .low = 5_000, .high = 15_000, .percent = 40 };
    var marked: u32 = 0;
    for (0..100) |_| {
        if (port.admit(.{ .flight = 0, .bytes = 1000 }, 100_000, marking) == .marked) marked += 1;
        _ = port.release();
    }
    // One short of twenty, because each chance is rounded down.
    try std.testing.expect(marked == 19 or marked == 20);
}

test "a full queue drops what arrives, and other traffic takes the same room" {
    var port: Port = .{};
    const off: network_switch.Marking = .{ .enabled = false };
    try expectEqual(.queued, port.admit(.{ .flight = null, .bytes = 900 }, 1000, off));
    try expectEqual(.dropped, port.admit(.{ .flight = 0, .bytes = 101 }, 1000, off));
    try expectEqual(.queued, port.admit(.{ .flight = 0, .bytes = 100 }, 1000, off));
    try expectEqual(100, port.from_peer);
}

test "a host is stopped once and let go once as its share rises and falls" {
    var port: Port = .{};
    const pausing: network_switch.Pausing = .{ .stop = 3000, .go = 1000 };
    var signals: [2]u32 = @splat(0);
    for (0..5) |_| {
        _ = port.admit(.{ .flight = 0, .bytes = 1000 }, 100_000, .{});
        if (port.signal(pausing)) |s| signals[@backingInt(s)] += 1;
    }
    try expectEqual([2]u32{ 1, 0 }, signals);
    for (0..5) |_| {
        _ = port.release();
        if (port.signal(pausing)) |s| signals[@backingInt(s)] += 1;
    }
    try expectEqual([2]u32{ 1, 1 }, signals);
}

test "other hosts' packets never get this one paused" {
    var port: Port = .{};
    for (0..50) |_| _ = port.admit(.{ .flight = null, .bytes = 1000 }, 100_000, .{});
    try expectEqual(null, port.signal(.{}));
}
