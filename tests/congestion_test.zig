// SPDX-License-Identifier: MIT

//! The switch, the two hosts and their rates acting on each other.

const std = @import("std");
const verboce = @import("verboce");
const Harness = @import("harness.zig").Harness;

const expectEqual = std.testing.expectEqual;
const expect = std.testing.expect;

const len = 49152;

fn transfer(config: verboce.sim.Config) !*Harness {
    const h = try Harness.create(config, len);
    errdefer h.destroy();
    try h.post(.write, 0, len);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try std.testing.expectEqualSlices(u8, h.bytes(0, 0, len), h.bytes(1, 0, len));
    return h;
}

test "an uncongested switch neither marks nor pauses" {
    const h = try transfer(.{ .replay = 32 });
    defer h.destroy();
    const port = h.sim.ports[1];
    try expectEqual(0, port.marked + port.pauses + port.dropped);
    try expectEqual(0, h.sim.hosts[0].qp.limiter.cuts);
}

test "marks come back as notifications and cut the sender's rate" {
    const h = try transfer(.{ .replay = 32, .slowdown = .{ 1, 4 }, .pausing = .{ .enabled = false }, .buffer = 64 * 1024 });
    defer h.destroy();
    const sender = &h.sim.hosts[0].qp;
    const receiver = &h.sim.hosts[1].qp;
    try expect(h.sim.ports[1].marked > 0);
    try expectEqual(h.sim.ports[1].marked, receiver.counters.congested_received);
    try expectEqual(receiver.counters.notifications_sent, sender.limiter.cuts);
    try expect(sender.limiter.cuts > 0);
    try expect(sender.limiter.cuts <= receiver.counters.congested_received);
    try expectEqual(0, h.sim.ports[1].dropped);
}

test "notifications to one sender are never closer than the interval" {
    const h = try Harness.create(.{ .replay = 32, .slowdown = .{ 1, 4 } }, len);
    defer h.destroy();
    try h.post(.write, 0, len);
    var last: ?u64 = null;
    while (h.sim.next()) |event| {
        const before = h.sim.hosts[1].qp.counters.notifications_sent;
        h.sim.trace.clear();
        h.sim.run(event);
        if (h.sim.hosts[1].qp.counters.notifications_sent == before) continue;
        if (last) |at| try expect(h.sim.now - at >= 50);
        last = h.sim.now;
    }
    try expect(last != null);
}

test "rate control keeps the queue shorter than the window would" {
    const base: verboce.sim.Config = .{ .replay = 32, .slowdown = .{ 1, 4 }, .pausing = .{ .enabled = false }, .buffer = 64 * 1024 };
    var off = base;
    off.congestion.enabled = false;
    const with = try transfer(base);
    defer with.destroy();
    const without = try transfer(off);
    defer without.destroy();
    try expectEqual(0, without.sim.hosts[0].qp.limiter.cuts);
    // The peak is set before the first notification is back, so compare how
    // often the queue was still long enough to mark.
    try expect(with.sim.ports[1].marked < without.sim.ports[1].marked);
}

test "pausing prevents the loss that the same buffer suffers without it" {
    var config: verboce.sim.Config = .{
        .replay = 32,
        .slowdown = .{ 1, 8 },
        .retries = 7,
        .buffer = 24 * 1024,
        .congestion = .{ .enabled = false },
    };
    config.pausing = .{ .stop = 8 * 1024, .go = 4 * 1024 };
    const lossless = try transfer(config);
    defer lossless.destroy();
    try expect(lossless.sim.ports[1].pauses > 0);
    try expectEqual(0, lossless.sim.ports[1].dropped);
    try expectEqual(0, lossless.resent());
    try expectEqual(false, lossless.sim.hosts[0].paused);

    config.pausing.enabled = false;
    const lossy = try transfer(config);
    defer lossy.destroy();
    try expect(lossy.sim.ports[1].dropped > 0);
    try expect(lossy.resent() > 0);
}

test "a pause that comes too late for the cable still loses packets" {
    // Between the pause leaving the switch and the last packet arriving, two
    // cables' worth lands; only a kilobyte of room was left for it.
    const h = try transfer(.{
        .replay = 32,
        .latency = 20,
        .slowdown = .{ 1, 8 },
        .retries = 7,
        .buffer = 9 * 1024,
        .pausing = .{ .stop = 8 * 1024, .go = 4 * 1024 },
        .congestion = .{ .enabled = false },
    });
    defer h.destroy();
    try expect(h.sim.ports[1].pauses > 0);
    try expect(h.sim.ports[1].dropped > 0);
}

test "a paused host holds its data but still sends notifications" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    h.sim.hosts[0].paused = true;
    try h.post(.write, 0, 1024);
    try expectEqual(null, h.sim.next());
    try expectEqual(.paused, h.sim.waiting(0).?);
    h.sim.hosts[0].qp.responder.notify = true;
    h.sim.run(h.sim.next().?);
    try expectEqual(1, h.sim.hosts[0].qp.counters.notifications_sent);
    try expectEqual(0, h.sim.hosts[0].qp.requester.replay.count);
}

test "a READ's data is limited by the rate of the host that sends it" {
    const h = try Harness.create(.{ .slowdown = .{ 4, 1 }, .replay = 32 }, len);
    defer h.destroy();
    try h.post(.read, 0, len);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try expect(h.sim.hosts[1].qp.limiter.cuts > 0);
    try expectEqual(0, h.sim.hosts[0].qp.limiter.cuts);
}

test "a burst from other hosts delays this one's packets" {
    var times: [2]u64 = undefined;
    for (&times, [_]u32{ 0, 20 }) |*time, count| {
        const h = try Harness.create(.{}, 1024);
        defer h.destroy();
        h.sim.burst(1, count);
        try h.post(.write, 0, 1024);
        try h.settle();
        time.* = h.sim.now;
    }
    try expect(times[1] > times[0] + 20);
}
