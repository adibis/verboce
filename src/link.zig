// SPDX-License-Identifier: MIT

//! The cables between the hosts and the switch, and everything that can go
//! wrong on them.
//!
//! Faults are counted in packets sent, never drawn at random, so a program
//! that loses a packet loses the same one every time it runs.

const std = @import("std");
const packet = @import("packet.zig");

const Packet = packet.Packet;

pub const max_in_flight = 128;
pub const max_faults = 8;
/// Pause frames that may be on their way to one host at once.
const max_controls = 8;

pub const FaultKind = enum { drop, duplicate, delay };

pub const Fault = struct {
    kind: FaultKind,
    host: u1,
    /// Counts down on each packet this host sends; the one that brings it to
    /// zero is hit.
    countdown: u32,
    delay: u32 = 0,
};

/// Where a frame is. One held in the switch keeps its slot here but has no
/// arrival time until the switch sends it on.
pub const Hop = enum { to_switch, in_switch, to_host };

pub const Frame = enum {
    roce,
    /// Priority flow control, from the switch to the host it is holding back.
    /// Ethernet only: these have no packet inside.
    pause,
    unpause,
};

pub const Flight = struct {
    id: u32,
    frame: Frame,
    hop: Hop,
    /// The host it started from. For a pause frame, the other host, so that
    /// every frame on its last cable is headed for the opposite of this.
    from: u1,
    sent_at: u64,
    arrives_at: u64,
    packet: Packet,
    payload: [packet.max_payload]u8,
};

pub const Outcome = struct {
    id: u32,
    dropped: bool = false,
    duplicated: bool = false,
    delayed: bool = false,
};

pub const Link = struct {
    latency: u32,
    next_id: u32,
    occupied: [max_in_flight]bool,
    flights: [max_in_flight]Flight,
    faults: [max_faults]?Fault,

    pub fn reset(self: *Link, latency: u32) void {
        // The flights keep stale payloads; an unoccupied one is never read.
        self.latency = latency;
        self.next_id = 1;
        self.occupied = @splat(false);
        self.faults = @splat(null);
    }

    pub fn arm(self: *Link, fault: Fault) error{TooManyFaults}!void {
        for (&self.faults) |*slot| {
            if (slot.* == null) {
                slot.* = fault;
                return;
            }
        }
        return error.TooManyFaults;
    }

    /// Room for a packet, for its duplicate should a fault make one, and for
    /// the pause frames the switch may send at any moment.
    pub fn hasRoom(self: *const Link) bool {
        return std.mem.count(bool, &self.occupied, &.{false}) >= 2 + 2 * max_controls;
    }

    /// The last bit leaves the sender at `leaves_at`.
    pub fn send(self: *Link, from: u1, leaves_at: u64, p: Packet, payload: []const u8) Outcome {
        var result: Outcome = .{ .id = self.next_id };
        self.next_id += 1;
        var delay: u64 = 0;
        for (&self.faults) |*slot| {
            const fault = if (slot.*) |*f| f else continue;
            if (fault.host != from) continue;
            fault.countdown -= 1;
            if (fault.countdown > 0) continue;
            switch (fault.kind) {
                .drop => result.dropped = true,
                .duplicate => result.duplicated = true,
                .delay => {
                    result.delayed = true;
                    delay += fault.delay;
                },
            }
            slot.* = null;
        }
        if (result.dropped) return result;
        const arrives_at = leaves_at + self.latency + delay;
        self.place(.{ .id = result.id, .from = from, .sent_at = leaves_at, .arrives_at = arrives_at, .packet = p }, payload);
        if (result.duplicated) {
            self.place(.{ .id = self.next_id, .from = from, .sent_at = leaves_at, .arrives_at = arrives_at + 1, .packet = p }, payload);
            self.next_id += 1;
        }
        return result;
    }

    /// A pause frame from the switch. It is sent between two others rather
    /// than behind them, so nothing queued can delay it.
    pub fn control(self: *Link, frame: Frame, to: u1, now: u64) void {
        // Only the last word matters to the host. When thresholds are so close
        // that the word keeps changing, the newest frame is given the new one.
        var count: u32 = 0;
        var newest: usize = 0;
        for (self.occupied, 0..) |used, i| {
            const f = &self.flights[i];
            if (!used or f.frame == .roce or f.from == to) continue;
            count += 1;
            if (count == 1 or f.id > self.flights[newest].id) newest = i;
        }
        if (count == max_controls) {
            self.flights[newest].frame = frame;
            return;
        }
        self.place(.{ .id = self.next_id, .frame = frame, .hop = .to_host, .from = ~to, .sent_at = now, .arrives_at = now + self.latency + 1, .packet = .{} }, "");
        self.next_id += 1;
    }

    /// Puts a frame the switch has finished with on its second cable.
    pub fn forward(self: *Link, slot: usize, leaves_at: u64) void {
        const f = &self.flights[slot];
        f.hop = .to_host;
        f.sent_at = leaves_at;
        f.arrives_at = leaves_at + self.latency;
    }

    /// The next packet to arrive. Two that arrive together are taken in the
    /// order they were sent.
    pub fn next(self: *const Link) ?usize {
        var best: ?usize = null;
        for (self.occupied, 0..) |used, i| {
            const f = &self.flights[i];
            if (!used or f.hop == .in_switch) continue;
            if (best) |b| {
                const other = &self.flights[b];
                if (f.arrives_at > other.arrives_at) continue;
                if (f.arrives_at == other.arrives_at and f.id > other.id) continue;
            }
            best = i;
        }
        return best;
    }

    pub fn remove(self: *Link, slot: usize) void {
        self.occupied[slot] = false;
    }

    /// Null when that frame is on neither cable.
    pub fn find(self: *const Link, id: u32) ?usize {
        for (self.occupied, 0..) |used, i| {
            if (used and self.flights[i].id == id and self.flights[i].hop != .in_switch) return i;
        }
        return null;
    }

    const Start = struct {
        id: u32,
        frame: Frame = .roce,
        hop: Hop = .to_switch,
        from: u1,
        sent_at: u64,
        arrives_at: u64,
        packet: Packet,
    };

    fn place(self: *Link, start: Start, payload: []const u8) void {
        const slot = std.mem.findScalar(bool, &self.occupied, false) orelse unreachable;
        const f = &self.flights[slot];
        f.id = start.id;
        f.frame = start.frame;
        f.hop = start.hop;
        f.from = start.from;
        f.sent_at = start.sent_at;
        f.arrives_at = start.arrives_at;
        f.packet = start.packet;
        @memcpy(f.payload[0..payload.len], payload);
        self.occupied[slot] = true;
    }
};
