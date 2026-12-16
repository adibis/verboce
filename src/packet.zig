// SPDX-License-Identifier: MIT

//! The packets that cross the link, using the Reliable Connection opcodes
//! and acknowledgement syndromes as they appear on the wire.

const Psn = @import("psn.zig").Psn;

pub const max_payload = 4096;

pub const Opcode = enum(u8) {
    send_first = 0x00,
    send_middle = 0x01,
    send_last = 0x02,
    send_only = 0x04,
    write_first = 0x06,
    write_middle = 0x07,
    write_last = 0x08,
    write_last_imm = 0x09,
    write_only = 0x0A,
    write_only_imm = 0x0B,
    read_request = 0x0C,
    read_response_first = 0x0D,
    read_response_middle = 0x0E,
    read_response_last = 0x0F,
    read_response_only = 0x10,
    acknowledge = 0x11,
    congestion_notification = 0x81,

    pub fn isReadResponse(self: Opcode) bool {
        return switch (self) {
            .read_response_first, .read_response_middle, .read_response_last, .read_response_only => true,
            else => false,
        };
    }

    pub fn isSend(self: Opcode) bool {
        return switch (self) {
            .send_first, .send_middle, .send_last, .send_only => true,
            else => false,
        };
    }

    pub fn startsMessage(self: Opcode) bool {
        return switch (self) {
            .send_first, .send_only, .write_first, .write_only, .write_only_imm, .read_request => true,
            else => false,
        };
    }

    pub fn endsMessage(self: Opcode) bool {
        return switch (self) {
            .send_last, .send_only, .write_last, .write_last_imm, .write_only, .write_only_imm, .read_request => true,
            else => false,
        };
    }

    /// Only the packet that opens a message says where in remote memory it
    /// goes. Later packets continue from there.
    pub fn carriesAddress(self: Opcode) bool {
        return self.startsMessage() and !self.isSend();
    }

    pub fn carriesImmediate(self: Opcode) bool {
        return self == .write_last_imm or self == .write_only_imm;
    }

    /// Notifications have a traffic class of their own, so that the queue
    /// they report on cannot hold them up.
    pub fn isPriority(self: Opcode) bool {
        return self == .congestion_notification;
    }

    /// Acknowledgements, and the read responses that stand in for one.
    pub fn carriesSyndrome(self: Opcode) bool {
        return switch (self) {
            .acknowledge, .read_response_first, .read_response_last, .read_response_only => true,
            else => false,
        };
    }
};

pub const Syndrome = enum(u8) {
    ack = 0x1F,
    receiver_not_ready = 0x2E,
    sequence_error = 0x60,
    invalid_request = 0x61,
    remote_access_error = 0x62,
    remote_operation_error = 0x63,
};

/// The two-bit field in the IP header that a congested switch writes to.
pub const Ecn = enum(u2) { not_capable = 0b00, capable = 0b10, congested = 0b11 };

pub const Packet = struct {
    opcode: Opcode = .acknowledge,
    psn: Psn = 0,
    ack_request: bool = false,
    remote_addr: u32 = 0,
    key: u32 = 0,
    /// Length of the whole message, carried by its first packet.
    message_len: u32 = 0,
    immediate: u32 = 0,
    syndrome: Syndrome = .ack,
    msn: u24 = 0,
    payload_len: u32 = 0,
    ecn: Ecn = .capable,

    /// The Ethernet priority it travels at. Only the first is lossless, and
    /// so only it can be paused.
    pub fn priority(self: Packet) u3 {
        return if (self.opcode.isPriority()) 6 else 3;
    }

    /// Padding that brings the payload to a whole number of words.
    pub fn pad(self: Packet) u2 {
        return @truncate(0 -% self.payload_len);
    }

    /// Every byte that takes up room in a switch: Ethernet, IPv4, UDP and
    /// base transport headers, whichever extended headers this opcode has,
    /// the padded payload and both checksums.
    pub fn wireLength(self: Packet) u32 {
        var len: u32 = 14 + 20 + 8 + 12 + 4 + 4;
        if (self.opcode.carriesAddress()) len += 16;
        if (self.opcode.carriesSyndrome()) len += 4;
        if (self.opcode.carriesImmediate()) len += 4;
        if (self.opcode == .congestion_notification) len += 16;
        return len + self.payload_len + self.pad();
    }
};
