// SPDX-License-Identifier: MIT

//! Everything one end of a Reliable Connection remembers.
//!
//! The requester side sends from a single position. A loss moves that
//! position back and sending simply carries on from there, so a resend and a
//! first send cannot both be pending and the two can never disagree about
//! what goes next.

const completion = @import("completion.zig");
const packet = @import("packet.zig");
const psn = @import("psn.zig");
const RateLimiter = @import("rate_limiter.zig").RateLimiter;
const Ring = @import("ring.zig").Ring;

const Psn = psn.Psn;

pub const max_sends = 16;
pub const max_receives = 16;
pub const max_replay = 32;
/// How many READs may be waiting for data at once. The peer holds state for
/// each, which is why a connection agrees on a limit.
pub const max_reads = 4;
const max_answers = 32;

pub const State = enum { ready_to_send, failed };

/// What one end is called in the packets sent to it.
pub fn number(host: u1) u24 {
    return 0x11 + @as(u24, host);
}

pub const SendWork = struct {
    id: u32,
    /// Counts every request posted to this queue. Its place in the ring is
    /// this, modulo the ring's size.
    index: u32 = 0,
    operation: completion.Operation,
    local_addr: u32,
    local_key: u32,
    len: u32,
    remote_addr: u32 = 0,
    remote_key: u32 = 0,
    immediate: u32 = 0,
    /// Whether success is reported. Failure always is.
    signaled: bool = true,
    /// Wait for every earlier READ to finish before starting.
    fence: bool = false,
    /// Sequence numbers are given out when sending starts, not when posted.
    first_psn: Psn = 0,
    packets: u32,
    packets_built: u32 = 0,
};

pub const ReceiveWork = struct {
    id: u32,
    index: u32 = 0,
    addr: u32,
    key: u32,
    len: u32,
};

/// Enough to build the packet again, never a copy of its payload: the work
/// request may not be reused until it completes, so its buffer still holds
/// the data.
pub const ReplayEntry = struct {
    psn: Psn,
    /// A READ request answers for every packet of its response.
    span: u32,
    work_id: u32,
    ack_request: bool,
    transmissions: u32 = 0,

    pub fn end(self: ReplayEntry) Psn {
        return psn.advance(self.psn, self.span);
    }
};

pub const Requester = struct {
    work: Ring(SendWork, max_sends) = .{},
    replay: Ring(ReplayEntry, max_replay) = .{},
    posted: u32 = 0,
    /// Next number to give a packet that has never been sent.
    next_psn: Psn,
    /// Next number to put on the wire. Behind the one above during a resend.
    send_psn: Psn,
    oldest_unacked: Psn,
    retries_left: u32,
    receiver_retries_left: u32,
    timer: ?u64 = null,
    /// Set while backing off because the peer had no receive posted.
    wait_until: ?u64 = null,
    since_ack_request: u32 = 0,
    /// One loss is usually seen several times over, by each later packet.
    /// Only the first sighting may move the sending position back.
    loss_handled: bool = false,
    /// Work whose own buffer failed its check. It waits here until older
    /// work is done, because completions are delivered in order.
    doomed: ?u32 = null,
};

/// A message being received, between its first and last packet.
pub const Inbound = struct {
    addr: u32 = 0,
    key: u32 = 0,
    limit: u32 = 0,
    received: u32 = 0,
};

pub const Answer = union(enum) {
    acknowledge: struct { psn: Psn, syndrome: packet.Syndrome, msn: u24 },
    read: struct { psn: Psn, addr: u32, key: u32, len: u32, sent: u32 = 0, packets: u32, msn: u24, repeated: bool },
};

pub const Responder = struct {
    receives: Ring(ReceiveWork, max_receives) = .{},
    posted: u32 = 0,
    expected_psn: Psn,
    msn: u24 = 0,
    inbound: Inbound = .{},
    /// After one NAK the responder stays quiet until the packet it asked for
    /// arrives; everything else in flight would only repeat the complaint.
    complained: bool = false,
    /// A congested packet came in and its sender has not been told.
    notify: bool = false,
    /// End of the interval in which the sender may not be told again.
    notify_after: ?u64 = null,
    /// Acknowledgements and read data leave in the order their requests came,
    /// which is what lets the requester read a skipped one as a loss.
    answers: Ring(Answer, max_answers) = .{},
};

pub const Counters = struct {
    packets_sent: u32 = 0,
    packets_resent: u32 = 0,
    packets_received: u32 = 0,
    timeouts: u32 = 0,
    naks_sent: u32 = 0,
    congested_received: u32 = 0,
    notifications_sent: u32 = 0,
};

pub const QueuePair = struct {
    state: State = .ready_to_send,
    requester: Requester,
    responder: Responder,
    limiter: RateLimiter = .{},
    counters: Counters = .{},
};
