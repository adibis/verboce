// SPDX-License-Identifier: MIT

//! One host's memory and the key table its NIC checks accesses against.
//!
//! Real bytes are kept, not just lengths, so a test can ask the only
//! question that matters after a lossy transfer: did the data arrive
//! intact? The buffers are small because they are also meant to be looked at.

const std = @import("std");

pub const size = 64 * 1024;
pub const max_regions = 8;
/// Regions start on their own page so that running off the end of one lands
/// in a gap rather than quietly inside the next.
pub const page = 4096;

/// Reading its own memory is the one thing a host needs no permission for.
pub const Access = packed struct(u8) {
    local_write: bool = true,
    remote_write: bool = false,
    remote_read: bool = false,
    _reserved: u5 = 0,
};

/// What the NIC is about to do with a key: gather from or scatter to its own
/// host's buffer, or act for the peer.
pub const Use = enum { local_read, local_write, remote_write, remote_read };

pub const Violation = enum { unknown_key, wrong_domain, not_permitted, out_of_bounds };

/// The protection domain both queue pairs belong to. A region registered in
/// another is out of their reach, however good its key.
pub const pair_domain = 1;

pub const Region = struct {
    valid: bool = false,
    key: u32 = 0,
    addr: u32 = 0,
    len: u32 = 0,
    domain: u32 = pair_domain,
    access: Access = .{},
};

pub const RegisterError = error{ KeyTableFull, OutOfMemory, EmptyRegion };

pub const Memory = struct {
    bytes: [size]u8,
    regions: [max_regions]Region,
    count: u32,
    next_addr: u32,

    pub fn reset(self: *Memory) void {
        @memset(&self.bytes, 0);
        self.regions = @splat(.{});
        self.count = 0;
        // Address zero stays unmapped so that a forgotten address faults.
        self.next_addr = page;
    }

    pub fn register(self: *Memory, len: u32, access: Access, domain: u32) RegisterError!Region {
        if (len == 0) return error.EmptyRegion;
        if (self.count == max_regions) return error.KeyTableFull;
        if (len > size - self.next_addr) return error.OutOfMemory;
        const index = self.count;
        self.regions[index] = .{
            .valid = true,
            // The index selects the entry; the low byte changes between
            // entries so that a guessed neighbour does not match.
            .key = ((index + 1) << 8) | (0x11 * (index + 1)),
            .addr = self.next_addr,
            .len = len,
            .domain = domain,
            .access = access,
        };
        self.count += 1;
        self.next_addr = std.mem.alignForward(u32, self.next_addr + len, page);
        return self.regions[index];
    }

    /// The entry stays in the table, marked dead, so its key is never
    /// handed to a later registration.
    pub fn deregister(self: *Memory, key: u32) void {
        if (self.find(key)) |region| region.valid = false;
    }

    pub fn isRegistered(self: *Memory, key: u32) bool {
        return if (self.find(key)) |region| region.valid else false;
    }

    /// The one check every access makes before it may touch memory.
    pub fn check(self: *Memory, key: u32, addr: u32, len: u32, use: Use) ?Violation {
        const region = self.find(key) orelse return .unknown_key;
        if (!region.valid) return .unknown_key;
        if (region.domain != pair_domain) return .wrong_domain;
        const permitted = switch (use) {
            .local_read => true,
            .local_write => region.access.local_write,
            .remote_write => region.access.remote_write,
            .remote_read => region.access.remote_read,
        };
        if (!permitted) return .not_permitted;
        const end = @as(u64, addr) + len;
        const inside = addr >= region.addr and end <= @as(u64, region.addr) + region.len;
        return if (inside) null else .out_of_bounds;
    }

    /// Only for an access that has passed its check. An empty one never had
    /// to, so its address may be anything.
    pub fn slice(self: *Memory, addr: u32, len: u32) []u8 {
        if (len == 0) return &.{};
        return self.bytes[addr..][0..len];
    }

    fn find(self: *Memory, key: u32) ?*Region {
        for (self.regions[0..self.count]) |*region| {
            if (region.key == key) return region;
        }
        return null;
    }
};
