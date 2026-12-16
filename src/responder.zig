// SPDX-License-Identifier: MIT

//! The receiving side: decides whether a packet is the one expected, checks
//! that it may touch memory, carries it out and answers.

const std = @import("std");
const memory = @import("memory.zig");
const packet = @import("packet.zig");
const psn = @import("psn.zig");
const queue_pair = @import("queue_pair.zig");
const Ring = @import("ring.zig").Ring;
const Sim = @import("sim.zig").Sim;

const Packet = packet.Packet;

pub fn receive(sim: *Sim, host: u1, p: Packet, payload: []const u8) void {
    const rs = &sim.hosts[host].qp.responder;
    const ahead = psn.distance(p.psn, rs.expected_psn);
    if (ahead < 0) return repeat(sim, host, p);
    if (ahead > 0) {
        sim.trace.add(.ofPacket(.gap_seen, host, p.opcode, p.psn, 0));
        if (!rs.complained) refuse(sim, host, rs.expected_psn, .sequence_error);
        return;
    }
    rs.complained = false;
    if (p.opcode == .read_request) return startRead(sim, host, p);
    if (needsReceive(p.opcode) and rs.receives.count == 0) {
        sim.trace.add(.ofPacket(.receive_missing, host, p.opcode, p.psn, 0));
        return refuse(sim, host, p.psn, .receiver_not_ready);
    }
    if (p.opcode.startsMessage() and !open(sim, host, p)) return;
    if (!deliver(sim, host, p, payload)) return;

    rs.expected_psn = psn.advance(p.psn, 1);
    if (p.opcode.endsMessage()) {
        rs.msn +%= 1;
        if (!finish(sim, host, p)) return;
    }
    if (p.ack_request) answer(sim, host, .{ .acknowledge = .{ .psn = p.psn, .syndrome = .ack, .msn = rs.msn } });
}

/// Puts the next queued answer on the wire.
pub fn transmit(sim: *Sim, host: u1) void {
    const rs = &sim.hosts[host].qp.responder;
    switch (rs.answers.at(0).?.*) {
        .acknowledge => |a| {
            _ = rs.answers.pop();
            sim.sendPacket(host, .packet_sent, .{ .opcode = .acknowledge, .psn = a.psn, .syndrome = a.syndrome, .msn = a.msn }, "");
        },
        .read => |*r| {
            const offset = r.sent * sim.config.mtu;
            const len = @min(r.len - offset, sim.config.mtu);
            // The key may have been withdrawn since the READ was accepted.
            if (!mayRead(sim, host, r.key, r.addr + offset, len)) {
                // A NAK about an old request could be taken for one about a
                // newer request, so a repeated READ is dropped instead.
                if (r.repeated) {
                    _ = rs.answers.pop();
                    return;
                }
                const at = psn.advance(r.psn, r.sent);
                rs.answers.clear();
                refuse(sim, host, at, .remote_access_error);
                return sim.failPair(host, .{ .answers = .keep });
            }
            const first = r.sent == 0;
            const last = r.sent + 1 == r.packets;
            const p: Packet = .{
                .opcode = if (first and last) .read_response_only else if (first) .read_response_first else if (last) .read_response_last else .read_response_middle,
                .psn = psn.advance(r.psn, r.sent),
                .msn = r.msn,
                .payload_len = len,
            };
            const data = sim.hosts[host].memory.slice(r.addr + offset, len);
            sim.trace.add(.{ .kind = .payload_read, .host = host, .value = r.addr + offset, .bytes = len });
            rs.answers.at(0).?.read.sent += 1;
            if (last) _ = rs.answers.pop();
            sim.sendPacket(host, .packet_sent, p, data);
        },
    }
}

/// A packet seen before. Its effect must not happen twice, but the sender is
/// evidently still waiting, so it gets its answer again.
fn repeat(sim: *Sim, host: u1, p: Packet) void {
    const rs = &sim.hosts[host].qp.responder;
    sim.trace.add(.ofPacket(.duplicate_seen, host, p.opcode, p.psn, 0));
    if (p.opcode != .read_request) {
        const newest = psn.advance(rs.expected_psn, std.math.maxInt(psn.Psn));
        return answer(sim, host, .{ .acknowledge = .{ .psn = newest, .syndrome = .ack, .msn = rs.msn } });
    }
    // Reading twice is harmless, and the requester wants data from here on:
    // answers still queued from this point would only cross with the new ones.
    var kept: @TypeOf(rs.answers) = .{};
    while (rs.answers.pop()) |queued| {
        const end = switch (queued) {
            .acknowledge => |a| psn.advance(a.psn, 1),
            .read => |r| psn.advance(r.psn, r.packets),
        };
        if (psn.distance(end, p.psn) <= 0) _ = kept.push(queued);
    }
    rs.answers = kept;
    queueRead(sim, host, p, .{ .repeated = true });
}

fn startRead(sim: *Sim, host: u1, p: Packet) void {
    const rs = &sim.hosts[host].qp.responder;
    if (!mayRead(sim, host, p.key, p.remote_addr, p.message_len)) {
        refuse(sim, host, p.psn, .remote_access_error);
        return sim.failPair(host, .{ .answers = .keep });
    }
    rs.expected_psn = psn.advance(p.psn, psn.packetsFor(p.message_len, sim.config.mtu));
    rs.msn +%= 1;
    queueRead(sim, host, p, .{ .repeated = false });
}

fn queueRead(sim: *Sim, host: u1, p: Packet, options: struct { repeated: bool }) void {
    answer(sim, host, .{ .read = .{
        .psn = p.psn,
        .addr = p.remote_addr,
        .key = p.key,
        .len = p.message_len,
        .packets = psn.packetsFor(p.message_len, sim.config.mtu),
        .msn = sim.hosts[host].qp.responder.msn,
        .repeated = options.repeated,
    } });
}

fn mayRead(sim: *Sim, host: u1, key: u32, addr: u32, len: u32) bool {
    if (len == 0) return true;
    return sim.checkKey(host, key, addr, len, .remote_read);
}

/// Works out where this message's data goes. False when it was refused.
fn open(sim: *Sim, host: u1, p: Packet) bool {
    const rs = &sim.hosts[host].qp.responder;
    if (p.opcode.isSend()) {
        const buffer = rs.receives.at(0).?;
        sim.trace.add(.{ .kind = .receive_taken, .host = host, .value = buffer.id });
        rs.inbound = .{ .addr = buffer.addr, .key = buffer.key, .limit = buffer.len };
        return true;
    }
    if (p.message_len > 0 and !sim.checkKey(host, p.key, p.remote_addr, p.message_len, .remote_write)) {
        refuse(sim, host, p.psn, .remote_access_error);
        sim.failPair(host, .{ .answers = .keep });
        return false;
    }
    rs.inbound = .{ .addr = p.remote_addr, .key = p.key, .limit = p.message_len };
    return true;
}

fn deliver(sim: *Sim, host: u1, p: Packet, payload: []const u8) bool {
    const rs = &sim.hosts[host].qp.responder;
    const in = &rs.inbound;
    if (p.payload_len > in.limit - in.received) {
        refuse(sim, host, p.psn, .invalid_request);
        sim.failPair(host, .{ .receive = .local_length_error, .answers = .keep });
        return false;
    }
    if (p.payload_len == 0) return true;
    const addr = in.addr + in.received;
    const use: memory.Use = if (p.opcode.isSend()) .local_write else .remote_write;
    if (!sim.checkKey(host, in.key, addr, p.payload_len, use)) {
        // A bad receive buffer is this host's own mistake, not the sender's.
        refuse(sim, host, p.psn, if (use == .local_write) .remote_operation_error else .remote_access_error);
        sim.failPair(host, .{ .receive = if (use == .local_write) .local_protection_error else null, .answers = .keep });
        return false;
    }
    @memcpy(sim.hosts[host].memory.slice(addr, p.payload_len), payload);
    in.received += p.payload_len;
    sim.trace.add(.{ .kind = .payload_written, .host = host, .value = addr, .bytes = p.payload_len });
    return true;
}

/// Tells software about a finished message, when that kind of message does.
/// False when the completion was lost and took the pair down with it.
fn finish(sim: *Sim, host: u1, p: Packet) bool {
    if (!p.opcode.isSend() and !p.opcode.carriesImmediate()) return true;
    const rs = &sim.hosts[host].qp.responder;
    const buffer = rs.receives.pop().?;
    return sim.complete(host, .{
        .work_id = buffer.id,
        .operation = .recv,
        .bytes = rs.inbound.received,
        .immediate = if (p.opcode.carriesImmediate()) p.immediate else null,
    });
}

/// A SEND needs its buffer at once. A WRITE with immediate needs one only to
/// report itself, so only its last packet can find the queue empty.
fn needsReceive(opcode: packet.Opcode) bool {
    return (opcode.isSend() and opcode.startsMessage()) or opcode.carriesImmediate();
}

fn refuse(sim: *Sim, host: u1, at: psn.Psn, syndrome: packet.Syndrome) void {
    const rs = &sim.hosts[host].qp.responder;
    rs.complained = true;
    sim.hosts[host].qp.counters.naks_sent += 1;
    answer(sim, host, .{ .acknowledge = .{ .psn = at, .syndrome = syndrome, .msn = rs.msn } });
}

fn answer(sim: *Sim, host: u1, new: queue_pair.Answer) void {
    const answers = &sim.hosts[host].qp.responder.answers;
    // One acknowledgement covers all before it, so a waiting one is brought
    // up to date instead of being followed by another.
    if (new == .acknowledge and new.acknowledge.syndrome == .ack) {
        if (answers.last()) |waiting| {
            if (waiting.* == .acknowledge and waiting.acknowledge.syndrome == .ack) {
                waiting.* = new;
                return;
            }
        }
    }
    // With no room the answer is simply not given. The requester cannot tell
    // that from a lost packet, and already knows how to recover from one.
    _ = answers.push(new);
}
