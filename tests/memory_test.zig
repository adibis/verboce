// SPDX-License-Identifier: MIT

const std = @import("std");
const memory = @import("rnic_sim").memory;

const expectEqual = std.testing.expectEqual;

fn fresh() memory.Memory {
    var m: memory.Memory = undefined;
    m.reset();
    return m;
}

test "an access must fit the region to the last byte" {
    var m = fresh();
    const r = try m.register(100, .{ .remote_write = true });
    try expectEqual(null, m.check(r.key, r.addr, 100, .remote_write));
    try expectEqual(.out_of_bounds, m.check(r.key, r.addr, 101, .remote_write).?);
    try expectEqual(.out_of_bounds, m.check(r.key, r.addr - 1, 1, .remote_write).?);
    try expectEqual(.out_of_bounds, m.check(r.key, r.addr, std.math.maxInt(u32), .remote_write).?);
}

test "remote use needs its own permission, local use needs none" {
    var m = fresh();
    const r = try m.register(64, .{ .remote_read = true });
    try expectEqual(null, m.check(r.key, r.addr, 64, .local));
    try expectEqual(null, m.check(r.key, r.addr, 64, .remote_read));
    try expectEqual(.not_permitted, m.check(r.key, r.addr, 64, .remote_write).?);
}

test "a deregistered key is dead and is not reused" {
    var m = fresh();
    const a = try m.register(64, .{});
    m.deregister(a.key);
    try expectEqual(.unknown_key, m.check(a.key, a.addr, 1, .local).?);
    const b = try m.register(64, .{});
    try std.testing.expect(a.key != b.key);
}

test "registration stops at the table and at the end of memory" {
    var m = fresh();
    try std.testing.expectError(error.EmptyRegion, m.register(0, .{}));
    try std.testing.expectError(error.OutOfMemory, m.register(memory.size, .{}));
    for (0..memory.max_regions) |_| _ = try m.register(1, .{});
    try std.testing.expectError(error.KeyTableFull, m.register(1, .{}));
}
