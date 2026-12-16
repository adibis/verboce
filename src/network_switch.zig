// SPDX-License-Identifier: MIT

//! The switch between the hosts: one queue for each host it sends towards,
//! and the two signals it gives when a queue grows.
//!
//! Marking (ECN) looks at the queue a packet joins and asks the sender to
//! slow down, a round trip later. Pausing (PFC) looks at how much one host
//! has waiting here and stops that host outright, one cable later.

const Ring = @import("ring.zig").Ring;

/// Full scale for a probability or a share of the line rate.
pub const one = 1 << 16;

pub const max_queued = 512;

pub const Marking = struct {
    enabled: bool = true,
    /// No packet is marked below the first, every packet above the second.
    low: u32 = 4 * 1024,
    high: u32 = 12 * 1024,
    /// Chance of a mark just below `high`, in percent.
    percent: u32 = 50,
};

pub const Pausing = struct {
    enabled: bool = true,
    /// Bytes from one host at which it is stopped, and at which it may go on.
    stop: u32 = 16 * 1024,
    go: u32 = 8 * 1024,
};

pub const Entry = struct {
    /// Null for other hosts' traffic, which only takes up room and time.
    flight: ?u8,
    bytes: u32,
};

pub const Verdict = enum { queued, marked, dropped };

pub const Signal = enum { pause, unpause };

/// The queue towards one host, with the port that drains it.
pub const Port = struct {
    queue: Ring(Entry, max_queued) = .{},
    bytes: u32 = 0,
    /// The part of those that came from the peer host.
    from_peer: u32 = 0,
    /// When the packet at the head will have left, or null when idle.
    head_done: ?u64 = null,
    /// The peer has been told to stop and not yet to go on.
    pausing: bool = false,
    /// Marks owed. Adding each packet's chance here and marking when it
    /// reaches one gives the right share of marks without drawing lots.
    owed: u32 = 0,
    marked: u32 = 0,
    dropped: u32 = 0,
    pauses: u32 = 0,
    peak: u32 = 0,

    pub fn admit(self: *Port, entry: Entry, capacity: u32, marking: Marking) Verdict {
        const chance = self.markChance(marking);
        if (entry.bytes > capacity -| self.bytes or !self.queue.push(entry)) {
            self.dropped += 1;
            return .dropped;
        }
        self.bytes += entry.bytes;
        self.peak = @max(self.peak, self.bytes);
        if (entry.flight == null) return .queued;
        self.from_peer += entry.bytes;
        self.owed += chance;
        if (self.owed < one) return .queued;
        self.owed -= one;
        self.marked += 1;
        return .marked;
    }

    pub fn release(self: *Port) Entry {
        const entry = self.queue.pop().?;
        self.bytes -= entry.bytes;
        if (entry.flight != null) self.from_peer -= entry.bytes;
        return entry;
    }

    /// The signal the peer is due now, if any.
    pub fn signal(self: *Port, pausing: Pausing) ?Signal {
        if (!pausing.enabled) return null;
        if (!self.pausing and self.from_peer >= pausing.stop) {
            self.pausing = true;
            self.pauses += 1;
            return .pause;
        }
        if (self.pausing and self.from_peer <= pausing.go) {
            self.pausing = false;
            return .unpause;
        }
        return null;
    }

    fn markChance(self: *const Port, marking: Marking) u32 {
        if (!marking.enabled or self.bytes <= marking.low) return 0;
        if (self.bytes > marking.high) return one;
        const highest = marking.percent * one / 100;
        return @intCast(@as(u64, highest) * (self.bytes - marking.low) / (marking.high - marking.low));
    }
};
