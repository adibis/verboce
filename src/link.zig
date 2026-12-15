// SPDX-License-Identifier: MIT

//! The wire between the two hosts, and everything that can go wrong on it.
//!
//! Faults are counted in packets sent, never drawn at random, so a program
//! that loses a packet loses the same one every time it runs.

const std = @import("std");
const packet = @import("packet.zig");

const Packet = packet.Packet;

pub const max_in_flight = 64;
pub const max_faults = 8;

pub const FaultKind = enum { drop, duplicate, delay };

pub const Fault = struct {
    kind: FaultKind,
    host: u1,
    /// Counts down on each packet this host sends; the one that brings it to
    /// zero is hit.
    countdown: u32,
    delay: u32 = 0,
};

pub const Flight = struct {
    id: u32,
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

    /// Room for a packet and for its duplicate, should a fault make one.
    pub fn hasRoom(self: *const Link) bool {
        return std.mem.count(bool, &self.occupied, &.{false}) >= 2;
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
        self.place(result.id, from, leaves_at, arrives_at, p, payload);
        if (result.duplicated) {
            self.place(self.next_id, from, leaves_at, arrives_at + 1, p, payload);
            self.next_id += 1;
        }
        return result;
    }

    /// The next packet to arrive. Two that arrive together are taken in the
    /// order they were sent.
    pub fn next(self: *const Link) ?usize {
        var best: ?usize = null;
        for (self.occupied, 0..) |used, i| {
            if (!used) continue;
            const f = &self.flights[i];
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

    /// Null when that packet has already landed or never existed.
    pub fn find(self: *const Link, id: u32) ?usize {
        for (self.occupied, 0..) |used, i| {
            if (used and self.flights[i].id == id) return i;
        }
        return null;
    }

    fn place(self: *Link, id: u32, from: u1, sent_at: u64, arrives_at: u64, p: Packet, payload: []const u8) void {
        const slot = std.mem.findScalar(bool, &self.occupied, false).?;
        const f = &self.flights[slot];
        f.id = id;
        f.from = from;
        f.sent_at = sent_at;
        f.arrives_at = arrives_at;
        f.packet = p;
        @memcpy(f.payload[0..payload.len], payload);
        self.occupied[slot] = true;
    }
};
