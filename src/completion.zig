// SPDX-License-Identifier: MIT

//! The completion queue, where the NIC tells software what finished.
//!
//! Nothing holds the NIC back when the queue is full. The completion that
//! does not fit is lost and the queue stays marked as overrun; the owner of
//! the queue pair is expected to take that pair to its error state.

pub const max_entries = 32;

pub const Status = enum {
    success,
    /// The local buffer failed its key or bounds check.
    local_protection_error,
    /// An arriving message was longer than the posted receive.
    local_length_error,
    remote_access_error,
    remote_invalid_request,
    retry_exceeded,
    rnr_retry_exceeded,
    /// Never attempted to the end: the queue pair failed first.
    flushed,
};

pub const Operation = enum { send, write, write_imm, read, recv };

pub const Entry = struct {
    work_id: u32 = 0,
    operation: Operation = .send,
    status: Status = .success,
    bytes: u32 = 0,
    immediate: ?u32 = null,
};

pub const Queue = struct {
    entries: [max_entries]Entry,
    capacity: u32,
    head: u32,
    count: u32,
    lost: u32,

    pub fn reset(self: *Queue, capacity: u32) void {
        self.* = .{
            .entries = @splat(.{}),
            .capacity = capacity,
            .head = 0,
            .count = 0,
            .lost = 0,
        };
    }

    /// False when the entry had nowhere to go.
    pub fn push(self: *Queue, entry: Entry) bool {
        // Once overrun the queue takes nothing more, even after software
        // drains it: a gap followed by fresh entries would look healthy.
        if (self.lost > 0 or self.count == self.capacity) {
            self.lost += 1;
            return false;
        }
        self.entries[(self.head + self.count) % max_entries] = entry;
        self.count += 1;
        return true;
    }

    pub fn pop(self: *Queue) ?Entry {
        if (self.count == 0) return null;
        const entry = self.entries[self.head];
        self.head = (self.head + 1) % max_entries;
        self.count -= 1;
        return entry;
    }

    /// The nth oldest entry still waiting.
    pub fn at(self: *const Queue, n: u32) Entry {
        return self.entries[(self.head + n) % max_entries];
    }
};
