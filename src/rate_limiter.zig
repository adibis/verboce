// SPDX-License-Identifier: MIT

//! How fast one queue pair may send: the sender's half of DCQCN, after
//! Zhu et al., "Congestion Control for Large-Scale RDMA Deployments" (2015).
//!
//! A notification cuts the rate and remembers the old one as a target. After
//! that a timer and a byte counter each push the rate back up, first towards
//! the target and then, more slowly, by raising the target itself.

pub const line = @import("network_switch.zig").one;

/// Steps of recovery towards a target that stands still.
pub const fast_steps = 5;
/// The paper tunes this far lower, at 1/256, for flows that last seconds.
const gain = 16;
const additive_step = line / 32;
/// The paper leaves this phase to its predecessor. Adding a larger fixed
/// step is the form the mlx5 driver's parameters describe.
const hyper_step = line / 8;
const slowest = line / 16;

pub const Config = struct {
    enabled: bool = true,
    /// Least time between two notifications to the same sender.
    notify_interval: u32 = 50,
    /// One period serves both the rate and the estimate, which the paper
    /// also sets alike.
    period: u32 = 55,
    bytes: u32 = 32 * 1024,
};

pub const Phase = enum { unlimited, fast_recovery, additive_increase, hyper_increase };

pub const RateLimiter = struct {
    rate: u32 = line,
    target: u32 = line,
    /// Estimate of how congested the path has been, called alpha.
    alpha: u32 = line,
    /// Null while the sender runs at line rate with nothing to recover from.
    timer: ?u64 = null,
    bytes: u32 = 0,
    timer_steps: u32 = 0,
    byte_steps: u32 = 0,
    next_send_at: u64 = 0,
    cuts: u32 = 0,

    pub fn phase(self: RateLimiter) Phase {
        if (self.timer == null) return .unlimited;
        if (@max(self.timer_steps, self.byte_steps) < fast_steps) return .fast_recovery;
        return if (@min(self.timer_steps, self.byte_steps) > fast_steps) .hyper_increase else .additive_increase;
    }

    /// A notification has arrived.
    pub fn cut(self: *RateLimiter, now: u64, config: Config) void {
        self.target = self.rate;
        self.rate = @max(slowest, self.rate - share(self.rate, self.alpha) / 2);
        self.alpha += (line - self.alpha) / gain;
        self.timer = now + config.period;
        self.bytes = 0;
        self.timer_steps = 0;
        self.byte_steps = 0;
        self.cuts += 1;
    }

    pub fn onTimer(self: *RateLimiter, now: u64, config: Config) void {
        self.alpha -= self.alpha / gain;
        self.timer = now + config.period;
        self.timer_steps += 1;
        self.raise();
    }

    /// Takes account of a packet that occupies the port for `ticks`. True
    /// when it was the one that raised the rate.
    pub fn sent(self: *RateLimiter, now: u64, ticks: u64, bytes: u32, config: Config) bool {
        if (self.timer == null) return false;
        self.next_send_at = now + (ticks * line + self.rate - 1) / self.rate;
        self.bytes += bytes;
        if (self.bytes < config.bytes) return false;
        self.bytes = 0;
        self.byte_steps += 1;
        self.raise();
        return true;
    }

    fn raise(self: *RateLimiter) void {
        self.target = @min(line, self.target + switch (self.phase()) {
            .unlimited => unreachable,
            .fast_recovery => 0,
            .additive_increase => @as(u32, additive_step),
            .hyper_increase => hyper_step,
        });
        // Rounding up lets the rate arrive at its target instead of forever
        // stopping one short.
        self.rate = (self.rate + self.target + 1) / 2;
        // Back at line rate there is nothing left to limit, and the next
        // notification starts afresh.
        if (self.rate == line) self.* = .{ .cuts = self.cuts };
    }
};

fn share(of: u32, part: u32) u32 {
    return @intCast(@as(u64, of) * part / line);
}
