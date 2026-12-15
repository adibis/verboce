// SPDX-License-Identifier: MIT

const std = @import("std");
const completion = @import("rnic_sim").completion;

const expectEqual = std.testing.expectEqual;

test "entries come out in order across the ring's wrap" {
    var q: completion.Queue = undefined;
    q.reset(completion.max_entries);
    for (0..100) |i| {
        try std.testing.expect(q.push(.{ .work_id = @intCast(i) }));
        try expectEqual(@as(u32, @intCast(i)), q.pop().?.work_id);
    }
    try expectEqual(null, q.pop());
}

test "an overrun queue loses entries and stays overrun after a drain" {
    var q: completion.Queue = undefined;
    q.reset(2);
    _ = q.push(.{ .work_id = 1 });
    _ = q.push(.{ .work_id = 2 });
    try expectEqual(false, q.push(.{ .work_id = 3 }));
    while (q.pop()) |_| {}
    try expectEqual(false, q.push(.{ .work_id = 4 }));
    try expectEqual(2, q.lost);
}
