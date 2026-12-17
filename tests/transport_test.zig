// SPDX-License-Identifier: MIT

const std = @import("std");
const verboce = @import("verboce");
const Harness = @import("harness.zig").Harness;

const expectEqual = std.testing.expectEqual;
const expectEqualSlices = std.testing.expectEqualSlices;

test "several requests posted at once each complete once, in order" {
    const h = try Harness.create(.{}, 8192);
    defer h.destroy();
    try h.post(.write, 0, 2048);
    try h.post(.write, 2048, 2048);
    try h.post(.write, 4096, 100);
    try h.settle();
    try h.expectStatus(0, &.{ .success, .success, .success });
    try expectEqualSlices(u8, h.bytes(0, 0, 4196), h.bytes(1, 0, 4196));
    try expectEqual(5, h.sim.hosts[0].qp.counters.packets_sent);
}

test "requests are pipelined rather than sent one at a time" {
    const h = try Harness.create(.{ .latency = 250 }, 4096);
    defer h.destroy();
    for (0..4) |i| try h.post(.write, @intCast(i * 1024), 1024);
    try h.settle();
    // One round trip is 1000 ticks; four separate ones would be 4000.
    try std.testing.expect(h.sim.now < 1100);
}

test "a READ takes one sequence number for each response packet" {
    const h = try Harness.create(.{ .mtu = 4096 }, 12288);
    defer h.destroy();
    try h.post(.read, 0, 12288);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try expectEqualSlices(u8, h.bytes(1, 0, 12288), h.bytes(0, 0, 12288));
    try expectEqual(1003, h.sim.hosts[0].qp.requester.next_psn);
    try expectEqual(1003, h.sim.hosts[1].qp.responder.expected_psn);
}

test "a long write drains a small replay buffer without help from the timer" {
    const h = try Harness.create(.{ .replay = 4 }, 49152);
    defer h.destroy();
    try h.post(.write, 0, 49152);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try expectEqual(0, h.resent());
    try expectEqual(0, h.sim.hosts[0].qp.counters.timeouts);
}

test "the timer stays quiet on a long link" {
    const h = try Harness.create(.{ .latency = 2500 }, 8192);
    defer h.destroy();
    try h.post(.write, 0, 8192);
    try h.post(.read, 0, 8192);
    try h.settle();
    try h.expectStatus(0, &.{ .success, .success });
    try expectEqual(0, h.sim.hosts[0].qp.counters.timeouts);
}

test "a lost packet draws one NAK and a resend from that packet on" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.sim.link.arm(.{ .kind = .drop, .host = 0, .countdown = 2 });
    try h.post(.write, 0, 4096);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try expectEqualSlices(u8, h.bytes(0, 0, 4096), h.bytes(1, 0, 4096));
    try expectEqual(3, h.resent());
    try expectEqual(2, h.sim.hosts[1].qp.counters.packets_sent);
    try expectEqual(0, h.sim.hosts[0].qp.counters.timeouts);
}

test "a lost last packet, or a lost answer, is found by the timer" {
    for ([_]u1{ 0, 1 }) |loser| {
        const h = try Harness.create(.{}, 1024);
        defer h.destroy();
        try h.sim.link.arm(.{ .kind = .drop, .host = loser, .countdown = 1 });
        try h.post(.write, 0, 1024);
        try h.settle();
        try h.expectStatus(0, &.{.success});
        try expectEqual(1, h.sim.hosts[0].qp.counters.timeouts);
        try expectEqual(1, h.sim.hosts[1].qp.responder.msn);
    }
}

test "a READ that loses part of its answer asks again only for the rest" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.sim.link.arm(.{ .kind = .drop, .host = 1, .countdown = 3 });
    try h.post(.read, 0, 4096);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try expectEqualSlices(u8, h.bytes(1, 0, 4096), h.bytes(0, 0, 4096));
    // Four packets, one of them lost, then the last two again.
    try expectEqual(6, h.sim.hosts[1].qp.counters.packets_sent);
}

test "an answer that overtakes a READ's data means the data was lost" {
    const h = try Harness.create(.{}, 2048);
    defer h.destroy();
    try h.sim.link.arm(.{ .kind = .drop, .host = 1, .countdown = 1 });
    try h.post(.read, 0, 1024);
    try h.post(.write, 1024, 1024);
    try h.settle();
    try h.expectStatus(0, &.{ .success, .success });
    try expectEqual(0, h.sim.hosts[0].qp.counters.timeouts);
}

test "READ data acknowledges the write before it, whose own answer was lost" {
    const h = try Harness.create(.{}, 2048);
    defer h.destroy();
    try h.sim.link.arm(.{ .kind = .drop, .host = 1, .countdown = 1 });
    try h.post(.write, 0, 1024);
    try h.post(.read, 1024, 1024);
    try h.settle();
    try h.expectStatus(0, &.{ .success, .success });
    try expectEqual(0, h.resent());
}

test "a SEND waits for a receive, and the packets behind it draw no NAK" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.post(.send, 0, 3072);
    while (h.sim.hosts[0].qp.requester.wait_until == null) h.sim.run(h.sim.next().?);
    try h.receive(0, 4096);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try h.expectStatus(1, &.{.success});
    try expectEqualSlices(u8, h.bytes(0, 0, 3072), h.bytes(1, 0, 3072));
    // The refusal and the final acknowledgement, nothing else.
    try expectEqual(2, h.sim.hosts[1].qp.counters.packets_sent);
}

test "a SEND that never finds a receive fails the pair and flushes the rest" {
    const h = try Harness.create(.{ .rnr_retries = 2 }, 4096);
    defer h.destroy();
    try h.post(.send, 0, 1024);
    try h.post(.write, 0, 1024);
    try h.settle();
    try h.expectStatus(0, &.{ .rnr_retry_exceeded, .flushed });
    try expectEqual(.failed, h.sim.hosts[0].qp.state);
    // Work posted afterwards is answered too, not left hanging.
    try h.post(.write, 0, 1024);
    try h.expectStatus(0, &.{.flushed});
}

test "a WRITE with immediate takes a receive and hands over the value" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.receive(0, 0);
    try h.post(.write_imm, 0, 3000);
    try h.settle();
    const entry = h.sim.hosts[1].completions.pop().?;
    try expectEqual(0xCAFE, entry.immediate.?);
    try expectEqual(3000, entry.bytes);
    try expectEqualSlices(u8, h.bytes(0, 0, 3000), h.bytes(1, 0, 3000));
}

test "a peer that has gone silent exhausts the retries" {
    const h = try Harness.create(.{ .retries = 2 }, 1024);
    defer h.destroy();
    h.sim.failPair(1, .{});
    try h.post(.write, 0, 1024);
    try h.settle();
    try h.expectStatus(0, &.{.retry_exceeded});
    try expectEqual(2, h.resent());
}

test "a refused key reaches the requester and changes no memory" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    h.sim.hosts[1].memory.deregister(h.b.key);
    try h.receive(0, 4096);
    const before = h.bytes(1, 0, 1)[0];
    try h.post(.write, 0, 4096);
    try h.settle();
    try h.expectStatus(0, &.{.remote_access_error});
    try h.expectStatus(1, &.{.flushed});
    try expectEqual(before, h.bytes(1, 0, 1)[0]);
}

test "a message longer than its receive is refused on both sides" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.receive(0, 1500);
    try h.post(.send, 0, 4096);
    try h.settle();
    try h.expectStatus(0, &.{.remote_invalid_request});
    try h.expectStatus(1, &.{.local_length_error});
}

test "a bad local buffer fails only after the older work has completed" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.post(.write, 0, 4096);
    try h.post(.write, 2048, 4096);
    try h.post(.write, 0, 10);
    try h.settle();
    try h.expectStatus(0, &.{ .success, .local_protection_error, .flushed });
}

test "a full completion queue takes the pair down" {
    const h = try Harness.create(.{ .completions = 2 }, 4096);
    defer h.destroy();
    for (0..3) |_| try h.post(.write, 0, 8);
    try h.settle();
    try expectEqual(.failed, h.sim.hosts[0].qp.state);
    try expectEqual(1, h.sim.hosts[0].completions.lost);
}

test "sequence numbers carry on across the wrap" {
    const h = try Harness.create(.{ .first_psn = 0xFFFFFD }, 8192);
    defer h.destroy();
    try h.sim.link.arm(.{ .kind = .drop, .host = 0, .countdown = 3 });
    try h.post(.write, 0, 8192);
    try h.settle();
    try h.expectStatus(0, &.{.success});
    try expectEqualSlices(u8, h.bytes(0, 0, 8192), h.bytes(1, 0, 8192));
}

test "a READ into an address outside memory fails cleanly" {
    const h = try Harness.create(.{}, 1024);
    defer h.destroy();
    h.a.addr = verboce.memory.size + 5000;
    try h.post(.read, 0, 1024);
    try h.settle();
    try h.expectStatus(0, &.{.local_protection_error});
}

test "a fenced request waits for the READ before it, and a plain one does not" {
    for ([_]bool{ false, true }) |fence| {
        const h = try Harness.create(.{}, 4096);
        defer h.destroy();
        try h.post(.read, 0, 1024);
        try h.postWith(.write, 1024, 1024, .{ .fence = fence });
        h.sim.run(h.sim.next().?);
        try expectEqual(fence, h.sim.waiting(0) == .fenced);
        try h.settle();
        try h.expectStatus(0, &.{ .success, .success });
    }
}

test "an unsignaled request reports only its failure" {
    const h = try Harness.create(.{}, 4096);
    defer h.destroy();
    try h.postWith(.write, 0, 1024, .{ .signaled = false });
    try h.post(.write, 1024, 1024);
    try h.settle();
    const entry = h.sim.hosts[0].completions.pop().?;
    try expectEqual(2, entry.work_id);
    h.sim.hosts[1].memory.deregister(h.b.key);
    try h.postWith(.write, 0, 1024, .{ .signaled = false });
    try h.settle();
    try h.expectStatus(0, &.{.remote_access_error});
}

test "a completion's owner bit flips when the queue wraps" {
    const h = try Harness.create(.{ .completions = 2 }, 4096);
    defer h.destroy();
    for ([_]u1{ 0, 0, 1, 1, 0 }, 0..) |owner, index| {
        try h.post(.write, 0, 8);
        try h.settle();
        const entry = h.sim.hosts[0].completions.pop().?;
        try expectEqual(owner, entry.owner);
        try expectEqual(@as(u32, @intCast(index)), entry.index);
    }
}

test "a repeated READ whose key is gone is dropped, not refused" {
    const h = try Harness.create(.{}, 1024);
    defer h.destroy();
    try h.sim.link.arm(.{ .kind = .drop, .host = 1, .countdown = 1 });
    try h.post(.read, 0, 1024);
    while (h.sim.hosts[0].qp.counters.timeouts == 0) h.sim.run(h.sim.next().?);
    h.sim.hosts[1].memory.deregister(h.b.key);
    try h.settle();
    try h.expectStatus(0, &.{.retry_exceeded});
    try expectEqual(.ready_to_send, h.sim.hosts[1].qp.state);
    try expectEqual(0, h.sim.hosts[1].qp.counters.naks_sent);
}
