// SPDX-License-Identifier: MIT

//! The sending side: turns posted work into packets, keeps what is needed to
//! send them again, and turns acknowledgements back into completions.

const packet = @import("packet.zig");
const psn = @import("psn.zig");
const queue_pair = @import("queue_pair.zig");
const Sim = @import("sim.zig").Sim;

const Psn = psn.Psn;
const SendWork = queue_pair.SendWork;

/// Why nothing can be sent.
pub const Stall = enum {
    idle,
    failed,
    receiver_not_ready,
    replay_full,
    too_many_reads,
    fenced,
    bad_local_buffer,
};

pub fn stall(sim: *Sim, host: u1) ?Stall {
    const qp = &sim.hosts[host].qp;
    const rq = &qp.requester;
    if (qp.state == .failed) return .failed;
    if (rq.wait_until != null) return .receiver_not_ready;
    if (rq.send_psn != rq.next_psn) {
        const work = workFor(rq, entryFor(rq, rq.send_psn).work_id);
        return if (rq.doomed == work.id) .bad_local_buffer else null;
    }
    if (rq.doomed != null) return .bad_local_buffer;
    const work = unfinishedWork(rq) orelse return .idle;
    if (work.fence and work.packets_built == 0 and readsWaiting(rq) > 0) return .fenced;
    if (rq.replay.count >= sim.config.replay) return .replay_full;
    if (work.operation == .read and readsWaiting(rq) == queue_pair.max_reads) return .too_many_reads;
    return null;
}

/// Puts exactly one packet on the wire. Only valid when nothing stalls.
pub fn transmit(sim: *Sim, host: u1) void {
    const qp = &sim.hosts[host].qp;
    const rq = &qp.requester;
    const fresh = rq.send_psn == rq.next_psn;
    const work = if (fresh) unfinishedWork(rq).? else workFor(rq, entryFor(rq, rq.send_psn).work_id);
    if (fresh and work.packets_built == 0) {
        work.first_psn = rq.next_psn;
        sim.trace.add(.{ .kind = .work_fetched, .host = host, .value = work.id });
    }

    var p = build(work, rq.send_psn, sim.config.mtu);
    const offset = offsetOf(work, rq.send_psn, sim.config.mtu);
    if (p.payload_len > 0) {
        if (sim.hosts[host].memory.check(work.local_key, work.local_addr + offset, p.payload_len, .local_read)) |violation| {
            sim.trace.add(.{ .kind = .key_refused, .host = host, .value = work.local_key, .violation = violation });
            rq.doomed = work.id;
            failIfDoomed(sim, host);
            return;
        }
        sim.trace.add(.{ .kind = .payload_read, .host = host, .value = work.local_addr + offset, .bytes = p.payload_len });
    }

    if (fresh) {
        const is_read = work.operation == .read;
        const span = if (is_read) work.packets else 1;
        rq.since_ack_request += 1;
        // Asking only at the end of a message would let a long one fill the
        // replay buffer with packets nobody had been asked to acknowledge.
        const ask = !is_read and (p.opcode.endsMessage() or rq.since_ack_request * 2 >= sim.config.replay);
        if (ask or is_read) rq.since_ack_request = 0;
        _ = rq.replay.push(.{ .psn = rq.next_psn, .span = span, .work_id = work.id, .ack_request = ask });
        rq.next_psn = psn.advance(rq.next_psn, span);
        work.packets_built += span;
    }

    const entry = entryFor(rq, rq.send_psn);
    entry.transmissions += 1;
    rq.send_psn = entry.end();
    // The end of a resend must draw an answer, or the sender would learn how
    // it went only from the timer.
    const closes_resend = !fresh and rq.send_psn == rq.next_psn;
    p.ack_request = entry.ack_request or (closes_resend and work.operation != .read);

    if (rq.timer == null) rq.timer = sim.now + sim.config.timeout;
    const kind: @import("trace.zig").Kind = if (entry.transmissions > 1) .packet_resent else .packet_sent;
    if (entry.transmissions > 1) qp.counters.packets_resent += 1;
    sim.sendPacket(host, kind, p, sim.hosts[host].memory.slice(work.local_addr + offset, p.payload_len));
}

pub fn onAcknowledge(sim: *Sim, host: u1, p: packet.Packet) void {
    const rq = &sim.hosts[host].qp.requester;
    // An answer about packets already settled, or never sent, says nothing.
    if (psn.distance(p.psn, rq.oldest_unacked) < 0 or psn.distance(p.psn, rq.next_psn) >= 0) {
        sim.trace.add(.ofPacket(.packet_ignored, host, p.opcode, p.psn, 0));
        return;
    }
    if (p.syndrome == .ack) {
        if (!settle(sim, host, psn.advance(p.psn, 1))) lossAt(sim, host, rq.oldest_unacked);
        return;
    }
    // Refusing one packet accepts every packet before it.
    if (!settle(sim, host, p.psn)) return lossAt(sim, host, rq.oldest_unacked);
    if (sim.hosts[host].qp.state == .failed) return;
    switch (p.syndrome) {
        .ack => unreachable,
        .sequence_error => lossAt(sim, host, p.psn),
        .receiver_not_ready => {
            // Seven means no limit, as the attribute is defined.
            if (rq.receiver_retries_left == 0) return sim.failPair(host, .{ .send = .rnr_retry_exceeded });
            if (rq.receiver_retries_left != 7) rq.receiver_retries_left -= 1;
            goBack(sim, host, p.psn);
            rq.wait_until = sim.now + sim.config.rnr_delay;
        },
        .invalid_request => sim.failPair(host, .{ .send = .remote_invalid_request }),
        .remote_access_error => sim.failPair(host, .{ .send = .remote_access_error }),
        .remote_operation_error => sim.failPair(host, .{ .send = .remote_operation_error }),
    }
}

pub fn onReadResponse(sim: *Sim, host: u1, p: packet.Packet, payload: []const u8) void {
    const rq = &sim.hosts[host].qp.requester;
    if (psn.distance(p.psn, rq.oldest_unacked) < 0 or psn.distance(p.psn, rq.next_psn) >= 0) {
        sim.trace.add(.ofPacket(.packet_ignored, host, p.opcode, p.psn, 0));
        return;
    }
    const entry = entryFor(rq, p.psn);
    const work_id = entry.work_id;
    // Data for a READ also acknowledges everything sent before that READ.
    if (psn.distance(entry.psn, rq.oldest_unacked) > 0 and !settle(sim, host, entry.psn))
        return lossAt(sim, host, rq.oldest_unacked);
    if (sim.hosts[host].qp.state == .failed) return;
    if (p.psn != rq.oldest_unacked) return lossAt(sim, host, rq.oldest_unacked);

    const work = workFor(rq, work_id);
    const addr = work.local_addr + offsetOf(work, p.psn, sim.config.mtu);
    if (payload.len > 0) {
        const memory = &sim.hosts[host].memory;
        if (memory.check(work.local_key, addr, p.payload_len, .local_write)) |violation| {
            sim.trace.add(.{ .kind = .key_refused, .host = host, .value = work.local_key, .violation = violation });
            return sim.failPair(host, .{ .send = .local_protection_error });
        }
        @memcpy(memory.slice(addr, p.payload_len), payload);
        sim.trace.add(.{ .kind = .payload_written, .host = host, .value = addr, .bytes = p.payload_len });
    }
    rq.oldest_unacked = psn.advance(p.psn, 1);
    if (rq.oldest_unacked == rq.replay.at(0).?.end()) retireOldest(sim, host);
    progressed(sim, host);
}

pub fn onTimer(sim: *Sim, host: u1) void {
    const qp = &sim.hosts[host].qp;
    qp.counters.timeouts += 1;
    sim.trace.add(.{ .kind = .timer_expired, .host = host, .value = qp.requester.oldest_unacked });
    // Silence is a new sighting, whatever was seen before it.
    qp.requester.loss_handled = false;
    lossAt(sim, host, qp.requester.oldest_unacked);
}

pub fn onWaitOver(sim: *Sim, host: u1) void {
    sim.hosts[host].qp.requester.wait_until = null;
    sim.trace.add(.{ .kind = .wait_over, .host = host });
}

/// Acknowledges everything before `end`. False when a READ in that range is
/// still missing data: its answer was overtaken, so it must have been lost.
fn settle(sim: *Sim, host: u1, end: Psn) bool {
    const qp = &sim.hosts[host].qp;
    const rq = &qp.requester;
    var moved = false;
    defer if (moved and qp.state != .failed) progressed(sim, host);
    while (rq.replay.at(0)) |entry| {
        if (psn.distance(entry.end(), end) > 0) return true;
        if (workFor(rq, entry.work_id).operation == .read) return false;
        rq.oldest_unacked = entry.end();
        moved = true;
        sim.trace.add(.{ .kind = .acknowledged, .host = host, .value = entry.psn });
        retireOldest(sim, host);
        if (qp.state == .failed) return true;
    }
    return true;
}

/// Frees the oldest replay entry, and completes its work if that was the
/// last packet of it.
fn retireOldest(sim: *Sim, host: u1) void {
    const rq = &sim.hosts[host].qp.requester;
    const entry = rq.replay.pop().?;
    const work = rq.work.at(0).?.*;
    const work_end = psn.advance(work.first_psn, work.packets);
    if (work.packets_built != work.packets or entry.end() != work_end) return;
    _ = rq.work.pop();
    if (work.signaled) _ = sim.complete(host, .{ .work_id = work.id, .operation = work.operation, .bytes = work.len });
}

fn progressed(sim: *Sim, host: u1) void {
    const qp = &sim.hosts[host].qp;
    if (qp.state == .failed) return;
    const rq = &qp.requester;
    rq.retries_left = sim.config.retries;
    rq.receiver_retries_left = sim.config.rnr_retries;
    rq.loss_handled = false;
    if (psn.distance(rq.oldest_unacked, rq.send_psn) > 0) rq.send_psn = rq.oldest_unacked;
    rq.timer = if (rq.send_psn == rq.oldest_unacked) null else sim.now + sim.config.timeout;
    failIfDoomed(sim, host);
}

fn lossAt(sim: *Sim, host: u1, at: Psn) void {
    const rq = &sim.hosts[host].qp.requester;
    if (sim.hosts[host].qp.state == .failed or rq.loss_handled) return;
    if (rq.retries_left == 0) return sim.failPair(host, .{ .send = .retry_exceeded });
    rq.retries_left -= 1;
    goBack(sim, host, at);
    rq.loss_handled = true;
}

fn goBack(sim: *Sim, host: u1, to: Psn) void {
    const rq = &sim.hosts[host].qp.requester;
    rq.send_psn = to;
    // Nothing that still counts is in flight; the next send starts the timer.
    rq.timer = null;
    sim.trace.add(.{ .kind = .went_back, .host = host, .value = to });
}

fn failIfDoomed(sim: *Sim, host: u1) void {
    const rq = &sim.hosts[host].qp.requester;
    const doomed = rq.doomed orelse return;
    if (rq.work.at(0).?.id == doomed) sim.failPair(host, .{ .send = .local_protection_error });
}

fn build(work: *const SendWork, at: Psn, mtu: u32) packet.Packet {
    const offset = offsetOf(work, at, mtu);
    const left = work.len - offset;
    if (work.operation == .read) return .{
        .opcode = .read_request,
        .psn = at,
        .remote_addr = work.remote_addr + offset,
        .key = work.remote_key,
        // A READ that lost part of its answer asks only for the rest.
        .message_len = left,
    };
    const first = at == work.first_psn;
    const last = left <= mtu;
    const opcode: packet.Opcode = switch (work.operation) {
        .send => if (first and last) .send_only else if (first) .send_first else if (last) .send_last else .send_middle,
        .write => if (first and last) .write_only else if (first) .write_first else if (last) .write_last else .write_middle,
        .write_imm => if (first and last) .write_only_imm else if (first) .write_first else if (last) .write_last_imm else .write_middle,
        .read, .recv => unreachable,
    };
    return .{
        .opcode = opcode,
        .psn = at,
        .remote_addr = if (opcode.carriesAddress()) work.remote_addr else 0,
        .key = if (opcode.carriesAddress()) work.remote_key else 0,
        .message_len = if (opcode.carriesAddress()) work.len else 0,
        .immediate = if (opcode.carriesImmediate()) work.immediate else 0,
        .payload_len = @min(left, mtu),
    };
}

fn offsetOf(work: *const SendWork, at: Psn, mtu: u32) u32 {
    return @as(u32, @intCast(psn.distance(at, work.first_psn))) * mtu;
}

fn unfinishedWork(rq: *queue_pair.Requester) ?*SendWork {
    var i: u32 = 0;
    while (rq.work.at(i)) |work| : (i += 1) {
        if (work.packets_built < work.packets) return work;
    }
    return null;
}

fn workFor(rq: *queue_pair.Requester, id: u32) *SendWork {
    var i: u32 = 0;
    while (rq.work.at(i)) |work| : (i += 1) if (work.id == id) return work;
    unreachable;
}

fn entryFor(rq: *queue_pair.Requester, at: Psn) *queue_pair.ReplayEntry {
    var i: u32 = 0;
    while (rq.replay.at(i)) |entry| : (i += 1) if (psn.distance(at, entry.end()) < 0) return entry;
    unreachable;
}

fn readsWaiting(rq: *queue_pair.Requester) u32 {
    var waiting: u32 = 0;
    var i: u32 = 0;
    while (rq.replay.at(i)) |entry| : (i += 1) {
        if (workFor(rq, entry.work_id).operation == .read) waiting += 1;
    }
    return waiting;
}
