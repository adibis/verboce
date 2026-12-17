// SPDX-License-Identifier: MIT

//! A connection with one buffer on each side, and the shorthand the
//! transport tests share.

const std = @import("std");
const verboce = @import("verboce");

pub const Region = verboce.memory.Region;
pub const Status = verboce.completion.Status;

pub const Harness = struct {
    sim: verboce.sim.Sim,
    a: Region,
    b: Region,

    pub fn create(config: verboce.sim.Config, len: u32) !*Harness {
        const h = try std.testing.allocator.create(Harness);
        errdefer std.testing.allocator.destroy(h);
        h.sim.reset(config);
        h.a = try h.sim.hosts[0].memory.register(len, .{ .remote_write = true, .remote_read = true }, 1);
        h.b = try h.sim.hosts[1].memory.register(len, .{ .remote_write = true, .remote_read = true }, 1);
        // Unlike contents, so that a copy in either direction shows.
        for (h.bytes(0, 0, len), 0..) |*byte, i| byte.* = @truncate(i *% 7 +% i / 256);
        for (h.bytes(1, 0, len), 0..) |*byte, i| byte.* = @truncate(i *% 13 +% i / 256 +% 101);
        return h;
    }

    pub fn destroy(h: *Harness) void {
        std.testing.allocator.destroy(h);
    }

    pub fn bytes(h: *Harness, host: u1, offset: u32, len: u32) []u8 {
        const region = if (host == 0) h.a else h.b;
        return h.sim.hosts[host].memory.slice(region.addr + offset, len);
    }

    /// Work from host a, at the same offset in both buffers.
    pub fn post(h: *Harness, operation: verboce.completion.Operation, offset: u32, len: u32) !void {
        return h.postWith(operation, offset, len, .{});
    }

    pub const Options = struct { signaled: bool = true, fence: bool = false };

    pub fn postWith(h: *Harness, operation: verboce.completion.Operation, offset: u32, len: u32, options: Options) !void {
        _ = try h.sim.postSend(0, .{
            .id = 0,
            .operation = operation,
            .local_addr = h.a.addr + offset,
            .local_key = h.a.key,
            .len = len,
            .remote_addr = h.b.addr + offset,
            .remote_key = h.b.key,
            .immediate = 0xCAFE,
            .signaled = options.signaled,
            .fence = options.fence,
            .packets = 0,
        });
    }

    pub fn receive(h: *Harness, offset: u32, len: u32) !void {
        _ = try h.sim.postReceive(1, .{ .id = 0, .addr = h.b.addr + offset, .key = h.b.key, .len = len });
    }

    pub fn settle(h: *Harness) !void {
        for (0..200_000) |_| {
            h.sim.trace.clear();
            h.sim.run(h.sim.next() orelse return);
        }
        return error.NeverSettled;
    }

    pub fn expectStatus(h: *Harness, host: u1, wanted: []const Status) !void {
        for (wanted) |status| {
            const entry = h.sim.hosts[host].completions.pop() orelse return error.MissingCompletion;
            try std.testing.expectEqual(status, entry.status);
        }
        try std.testing.expectEqual(null, h.sim.hosts[host].completions.pop());
    }

    pub fn resent(h: *Harness) u32 {
        return h.sim.hosts[0].qp.counters.packets_resent;
    }
};
