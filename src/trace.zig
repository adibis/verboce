// SPDX-License-Identifier: MIT

//! What happened during one step, for a reader to be shown.
//!
//! Only the current step is kept. Stepping backwards re-runs the program, so
//! older notes can always be produced again.

const completion = @import("completion.zig");
const memory = @import("memory.zig");
const packet = @import("packet.zig");
const Psn = @import("psn.zig").Psn;

pub const max_notes = 96;

pub const Kind = enum {
    work_posted,
    receive_posted,
    completion_polled,
    work_fetched,
    payload_read,
    packet_sent,
    packet_resent,
    packet_lost,
    packet_duplicated,
    packet_delayed,
    packet_arrived,
    packet_ignored,
    duplicate_seen,
    gap_seen,
    receive_missing,
    receive_taken,
    key_accepted,
    key_refused,
    payload_written,
    acknowledged,
    went_back,
    timer_expired,
    wait_over,
    completion_written,
    completion_lost,
    pair_failed,
    // In the switch. The host is the one whose traffic it concerns.
    packet_queued,
    packet_marked,
    packet_dropped,
    packet_forwarded,
    other_queued,
    other_forwarded,
    other_dropped,
    pause_sent,
    unpause_sent,
    pause_arrived,
    unpause_arrived,
    congestion_seen,
    rate_cut,
    rate_raised,
};

pub const Note = struct {
    kind: Kind,
    host: u1,
    /// Sequence number, work id, key, or share of line rate, as fits the
    /// kind.
    value: u32 = 0,
    bytes: u32 = 0,
    opcode: ?packet.Opcode = null,
    /// Tells a refusal from an acknowledgement, which share an opcode.
    syndrome: ?packet.Syndrome = null,
    /// How the work ended, for a completion.
    status: ?completion.Status = null,
    /// What a key was checked for. A remote use means the peer sent the key.
    use: ?memory.Use = null,
    /// Why a key was refused.
    violation: ?memory.Violation = null,
    flight: u32 = 0,

    pub fn ofPacket(kind: Kind, host: u1, opcode: packet.Opcode, psn: Psn, bytes: u32) Note {
        return .{ .kind = kind, .host = host, .value = psn, .bytes = bytes, .opcode = opcode };
    }
};

pub const Trace = struct {
    notes: [max_notes]Note = undefined,
    count: u32 = 0,

    pub fn clear(self: *Trace) void {
        self.count = 0;
    }

    /// Notes past the limit are dropped: they explain a step, and nothing in
    /// the model reads them back.
    pub fn add(self: *Trace, note: Note) void {
        if (self.count == max_notes) return;
        self.notes[self.count] = note;
        self.count += 1;
    }

    pub fn slice(self: *const Trace) []const Note {
        return self.notes[0..self.count];
    }

    pub fn has(self: *const Trace, kind: Kind) bool {
        for (self.slice()) |note| if (note.kind == kind) return true;
        return false;
    }
};
