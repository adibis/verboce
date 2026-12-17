// SPDX-License-Identifier: MIT

//! Random traffic, judged by the bytes that arrive. Whatever the link does,
//! each request must complete exactly once, in order, with the right data.

const std = @import("std");
const verboce = @import("verboce");
const Harness = @import("harness.zig").Harness;

const slot = 6000;
const slots = 8;

fn trial(seed: u64, faults: u32) !void {
    var prng = std.Random.DefaultPrng.init(seed);
    const random = prng.random();
    const mtus = [_]u32{ 256, 512, 1024, 2048, 4096 };
    const h = try Harness.create(.{
        .mtu = mtus[random.uintLessThan(usize, mtus.len)],
        .latency = random.intRangeAtMost(u32, 1, 400),
        .replay = random.intRangeAtMost(u32, 2, 32),
        .retries = 7,
        .first_psn = random.int(u24),
        .slowdown = .{ random.intRangeAtMost(u32, 1, 8), random.intRangeAtMost(u32, 1, 8) },
        // Room for every byte both hosts can have on the way, so that only
        // the faults asked for lose anything.
        .buffer = 1024 * 1024,
        .marking = .{ .enabled = random.boolean(), .percent = random.uintAtMost(u32, 100) },
        .pausing = .{ .enabled = random.boolean(), .stop = random.intRangeAtMost(u32, 2, 40_000), .go = random.uintAtMost(u32, 1) },
        .congestion = .{ .enabled = random.boolean(), .notify_interval = random.intRangeAtMost(u32, 1, 200) },
    }, slot * slots);
    defer h.destroy();

    var expected_a: [slot * slots]u8 = undefined;
    var expected_b: [slot * slots]u8 = undefined;
    @memcpy(&expected_a, h.bytes(0, 0, slot * slots));
    @memcpy(&expected_b, h.bytes(1, 0, slot * slots));

    const count = random.intRangeAtMost(u32, 1, slots);
    for (0..count) |i| {
        const offset: u32 = @intCast(i * slot);
        const len = random.uintAtMost(u32, slot);
        const operation = random.enumValue(enum { send, write, write_imm, read });
        if (operation == .send or operation == .write_imm) try h.receive(offset, slot);
        switch (operation) {
            .read => @memcpy(expected_a[offset..][0..len], expected_b[offset..][0..len]),
            else => @memcpy(expected_b[offset..][0..len], expected_a[offset..][0..len]),
        }
        try h.post(switch (operation) {
            .send => .send,
            .write => .write,
            .write_imm => .write_imm,
            .read => .read,
        }, offset, len);
    }
    for (0..faults) |_| try h.sim.link.arm(.{
        .kind = random.enumValue(verboce.link.FaultKind),
        .host = random.int(u1),
        .countdown = random.intRangeAtMost(u32, 1, 30),
        .delay = random.uintAtMost(u32, 3000),
    });

    if (random.boolean()) h.sim.burst(random.int(u1), random.uintAtMost(u32, 60));

    try h.settle();
    for (h.sim.hosts) |host| try std.testing.expect(!host.paused);
    for (h.sim.ports) |port| try std.testing.expectEqual(0, port.bytes);
    try std.testing.expectEqual(.ready_to_send, h.sim.hosts[0].qp.state);
    for (0..count) |i| {
        const entry = h.sim.hosts[0].completions.pop() orelse return error.MissingCompletion;
        try std.testing.expectEqual(verboce.completion.Status.success, entry.status);
        try std.testing.expectEqual(@as(u32, @intCast(i + 1)), entry.work_id);
    }
    try std.testing.expectEqual(null, h.sim.hosts[0].completions.pop());
    try std.testing.expectEqualSlices(u8, &expected_a, h.bytes(0, 0, slot * slots));
    try std.testing.expectEqualSlices(u8, &expected_b, h.bytes(1, 0, slot * slots));
    try std.testing.expectEqual(0, h.sim.hosts[0].qp.requester.replay.count);
    if (faults == 0) try std.testing.expectEqual(0, h.resent());
}

fn trials(count: u64, faults: u32) !void {
    for (0..count) |seed| trial(seed, faults) catch |err| {
        std.debug.print("seed {d} with {d} faults failed\n", .{ seed, faults });
        return err;
    };
}

test "a clean link needs no resend, whatever the sizes" {
    try trials(400, 0);
}

test "lost, repeated and late packets never corrupt or lose work" {
    for (1..7) |faults| try trials(400, @intCast(faults));
}
