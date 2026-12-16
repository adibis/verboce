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
    const r = try m.register(100, .{ .remote_write = true }, 1);
    try expectEqual(null, m.check(r.key, r.addr, 100, .remote_write));
    try expectEqual(.out_of_bounds, m.check(r.key, r.addr, 101, .remote_write).?);
    try expectEqual(.out_of_bounds, m.check(r.key, r.addr - 1, 1, .remote_write).?);
    try expectEqual(.out_of_bounds, m.check(r.key, r.addr, std.math.maxInt(u32), .remote_write).?);
}

test "remote use needs its own permission, local use needs none" {
    var m = fresh();
    const r = try m.register(64, .{ .remote_read = true }, 1);
    try expectEqual(null, m.check(r.key, r.addr, 64, .local_read));
    try expectEqual(null, m.check(r.key, r.addr, 64, .remote_read));
    try expectEqual(.not_permitted, m.check(r.key, r.addr, 64, .remote_write).?);
}

test "a deregistered key is dead and is not reused" {
    var m = fresh();
    const a = try m.register(64, .{}, 1);
    m.deregister(a.key);
    try expectEqual(.unknown_key, m.check(a.key, a.addr, 1, .local_read).?);
    const b = try m.register(64, .{}, 1);
    try std.testing.expect(a.key != b.key);
}

test "registration stops at the table and at the end of memory" {
    var m = fresh();
    try std.testing.expectError(error.EmptyRegion, m.register(0, .{}, 1));
    try std.testing.expectError(error.OutOfMemory, m.register(memory.size, .{}, 1));
    for (0..memory.max_regions) |_| _ = try m.register(1, .{}, 1);
    try std.testing.expectError(error.KeyTableFull, m.register(1, .{}, 1));
}

test "a region's own permissions and domain are checked before its bounds" {
    var m = fresh();
    const readonly = try m.register(64, .{ .local_write = false }, 1);
    try expectEqual(null, m.check(readonly.key, readonly.addr, 64, .local_read));
    try expectEqual(.not_permitted, m.check(readonly.key, readonly.addr, 65, .local_write).?);
    const elsewhere = try m.register(64, .{ .remote_write = true }, 2);
    try expectEqual(.wrong_domain, m.check(elsewhere.key, elsewhere.addr, 64, .remote_write).?);
}
