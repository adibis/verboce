// SPDX-License-Identifier: MIT

//! The completion queue, where the NIC tells software what finished.
//!
//! Nothing holds the NIC back when the queue is full. The completion that
//! does not fit is lost and the queue stays marked as overrun; the owner of
//! the queue pair is expected to take that pair to its error state.

const Ring = @import("ring.zig").Ring;

pub const max_entries = 32;

pub const Status = enum {
    success,
    /// The local buffer failed its key or bounds check.
    local_protection_error,
    /// An arriving message was longer than the posted receive.
    local_length_error,
    remote_access_error,
    remote_invalid_request,
    remote_operation_error,
    retry_exceeded,
    rnr_retry_exceeded,
    /// Never attempted to the end: the queue pair failed first.
    flushed,
};

pub const Operation = enum { send, write, write_imm, read, recv };

pub const Entry = struct {
    work_id: u32 = 0,
    /// Counts every entry written to this queue.
    index: u32 = 0,
    /// Flips each time the queue wraps, which is how software tells a fresh
    /// entry from the one it read in the same place a lap ago.
    owner: u1 = 0,
    operation: Operation = .send,
    status: Status = .success,
    bytes: u32 = 0,
    immediate: ?u32 = null,
};

pub const Queue = struct {
    entries: Ring(Entry, max_entries) = .{},
    capacity: u32,
    written: u32 = 0,
    lost: u32 = 0,

    /// False when the entry had nowhere to go.
    pub fn push(self: *Queue, entry: Entry) bool {
        // Once overrun the queue takes nothing more, even after software
        // drains it: a gap followed by fresh entries would look healthy.
        var stamped = entry;
        stamped.index = self.written;
        stamped.owner = @truncate(self.written / self.capacity);
        if (self.lost > 0 or self.entries.count >= self.capacity or !self.entries.push(stamped)) {
            self.lost += 1;
            return false;
        }
        self.written += 1;
        return true;
    }

    pub fn pop(self: *Queue) ?Entry {
        return self.entries.pop();
    }
};
