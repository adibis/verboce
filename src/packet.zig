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
};
