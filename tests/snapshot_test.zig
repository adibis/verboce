// SPDX-License-Identifier: MIT

const std = @import("std");
const verboce = @import("verboce");

const gpa = std.testing.allocator;

const State = struct {
    status: verboce.session.Status,
    now: u64,
    hosts: [2]struct {
        regions: []struct { name: []const u8, valid: bool, remote_write: bool },
        qp: struct { next_psn: u32, waiting: ?verboce.sim.Waiting },
        replay: []struct { psn: u32, waiting_to_resend: bool },
    },
    wire: []struct { id: u32, from: u1, packet: struct { opcode: verboce.packet.Opcode, psn: u32 } },
};

test "every state of every example is valid JSON that says what the model holds" {
    const s = try gpa.create(verboce.session.Session);
    defer gpa.destroy(s);
    const buffer = try gpa.alloc(u8, 256 * 1024);
    defer gpa.free(buffer);
    inline for (.{ "write", "lost-packet", "read", "refused-key", "small-replay", "congestion", "pause", "overflow", "burst", "fence" }) |name| {
        s.load(@embedFile(name));
        while (true) {
            var out = std.Io.Writer.fixed(buffer);
            try verboce.snapshot.write(s, &out);
            const parsed = try std.json.parseFromSlice(State, gpa, out.buffered(), .{ .ignore_unknown_fields = true });
            defer parsed.deinit();
            const state = parsed.value;
            try std.testing.expectEqual(s.status, state.status);
            try std.testing.expectEqual(s.sim.now, state.now);
            for (state.hosts, &s.sim.hosts) |shown, *held| {
                try std.testing.expectEqual(held.qp.requester.next_psn, shown.qp.next_psn);
                try std.testing.expectEqual(held.qp.requester.replay.count, shown.replay.len);
            }
            try std.testing.expectEqual(std.mem.count(bool, &s.sim.link.occupied, &.{true}), state.wire.len);
            if (!s.step()) break;
        }
    }
}
