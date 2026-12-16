// SPDX-License-Identifier: MIT

const std = @import("std");
const rate_limiter = @import("rnic_sim").rate_limiter;

const expectEqual = std.testing.expectEqual;
const line = rate_limiter.line;
const config: rate_limiter.Config = .{ .period = 10, .bytes = 1000 };

test "the first notification halves the rate and remembers the old one" {
    var r: rate_limiter.RateLimiter = .{};
    try expectEqual(.unlimited, r.phase());
    r.cut(0, config);
    try expectEqual(line / 2, r.rate);
    try expectEqual(line, r.target);
    try expectEqual(.fast_recovery, r.phase());
}

test "a quiet spell makes the next cut gentler" {
    var r: rate_limiter.RateLimiter = .{};
    r.cut(0, config);
    for (1..4) |i| r.onTimer(i * 10, config);
    const before = r.rate;
    r.cut(40, config);
    try std.testing.expect(r.rate > before / 2);
}

test "fast recovery halves the distance to a target that stands still" {
    var r: rate_limiter.RateLimiter = .{};
    r.cut(0, config);
    r.cut(0, config);
    const target = r.target;
    for (1..rate_limiter.fast_steps) |i| {
        const gap = target - r.rate;
        r.onTimer(i * 10, config);
        try expectEqual(gap / 2, target - r.rate);
        try expectEqual(target, r.target);
        try expectEqual(.fast_recovery, r.phase());
    }
    r.onTimer(50, config);
    try expectEqual(.additive_increase, r.phase());
    try std.testing.expect(r.target > target);
}

test "hyper increase needs both the timer and the byte counter to have run on" {
    var r: rate_limiter.RateLimiter = .{};
    for (0..4) |_| r.cut(0, config);
    for (1..rate_limiter.fast_steps + 2) |i| r.onTimer(i * 10, config);
    try expectEqual(.additive_increase, r.phase());
    for (0..rate_limiter.fast_steps + 1) |_| _ = r.sent(70, 1, 1000, config);
    try expectEqual(.hyper_increase, r.phase());
}

test "recovery ends at line rate, and the limiter forgets" {
    var r: rate_limiter.RateLimiter = .{};
    for (0..20) |_| r.cut(0, config);
    try std.testing.expect(r.rate >= line / 16);
    var at: u64 = 0;
    while (r.timer) |next| : (at += 1) {
        try std.testing.expect(at < 1000);
        r.onTimer(next, config);
    }
    try expectEqual(line, r.rate);
    try expectEqual(line, r.alpha);
}

test "packets are spaced by the rate" {
    var r: rate_limiter.RateLimiter = .{};
    _ = r.sent(100, 2, 1, config);
    try expectEqual(0, r.next_send_at);
    r.cut(0, config);
    _ = r.sent(100, 2, 1, config);
    try expectEqual(104, r.next_send_at);
}
