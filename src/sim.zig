// SPDX-License-Identifier: MIT

//! Two hosts, the switch and cables between them, and the clock.
//!
//! There is no queue of future events. Each step looks at the current state
//! and works out the earliest thing that can happen next, so a timer that was
//! cancelled or a send that was overtaken has nowhere to linger.

const completion = @import("completion.zig");
const link = @import("link.zig");
const memory = @import("memory.zig");
const network_switch = @import("network_switch.zig");
const packet = @import("packet.zig");
const psn = @import("psn.zig");
const queue_pair = @import("queue_pair.zig");
const rate_limiter = @import("rate_limiter.zig");
const requester = @import("requester.zig");
const responder = @import("responder.zig");
const trace = @import("trace.zig");

pub const Config = struct {
    mtu: u32 = 1024,
    /// Of each cable. A packet crosses two of them.
    latency: u32 = 10,
    retries: u32 = 3,
    rnr_retries: u32 = 3,
    rnr_delay: u32 = 60,
    replay: u32 = 8,
    completions: u32 = 16,
    /// Zero picks a value comfortably above the round trip.
    timeout: u32 = 0,
    first_psn: psn.Psn = 1000,
    /// Room in the switch for each queue, in bytes.
    buffer: u32 = 48 * 1024,
    /// How many times longer than on the sender's port a packet takes on
    /// the switch's port towards each host.
    slowdown: [2]u32 = .{ 1, 1 },
    marking: network_switch.Marking = .{},
    pausing: network_switch.Pausing = .{},
    congestion: rate_limiter.Config = .{},
};

pub const Host = struct {
    memory: memory.Memory,
    completions: completion.Queue,
    qp: queue_pair.QueuePair,
    /// The port sends one packet at a time, answers before requests.
    port_free_at: u64,
    next_work_id: u32,
    /// Stopped by a pause frame. Priority traffic still leaves.
    paused: bool,
};

pub const Event = struct {
    at: u64,
    what: union(enum) {
        arrival: usize,
        timer: u1,
        wait_over: u1,
        transmit: u1,
        forward: u1,
        rate_timer: u1,
    },
};

/// `Stall`, and the two causes outside the queue pair's own transport state.
pub const Waiting = enum {
    idle,
    failed,
    receiver_not_ready,
    replay_full,
    too_many_reads,
    fenced,
    bad_local_buffer,
    paused,
    rate_limited,
};

const Turn = enum { notification, answer, request };

/// Other hosts' packets, as a switch sees them.
const other_packet = 1024 + 66;

pub const Failure = struct {
    /// Outcome of the oldest send. Everything behind it is flushed.
    send: completion.Status = .flushed,
    receive: ?completion.Status = null,
    /// A refusal still has to reach the peer after the pair has failed.
    answers: enum { drop, keep } = .drop,
};

pub const PostError = error{QueueFull};

pub const Sim = struct {
    config: Config,
    now: u64,
    hosts: [2]Host,
    link: link.Link,
    /// Each is named for the host it sends towards.
    ports: [2]network_switch.Port,
    trace: trace.Trace,

    pub fn reset(self: *Sim, config: Config) void {
        self.config = config;
        if (config.timeout == 0) self.config.timeout = defaultTimeout(config);
        self.now = 0;
        self.trace = .{};
        self.link.reset(config.latency);
        self.ports = .{ .{}, .{} };
        for (&self.hosts) |*host| {
            host.memory.reset();
            host.completions = .{ .capacity = config.completions };
            host.port_free_at = 0;
            host.next_work_id = 1;
            host.paused = false;
            host.qp = .{
                .requester = .{
                    .next_psn = config.first_psn,
                    .send_psn = config.first_psn,
                    .oldest_unacked = config.first_psn,
                    .retries_left = config.retries,
                    .receiver_retries_left = config.rnr_retries,
                },
                .responder = .{ .expected_psn = config.first_psn },
            };
        }
    }

    pub fn postSend(self: *Sim, host: u1, work: queue_pair.SendWork) PostError!u32 {
        const h = &self.hosts[host];
        var posted = work;
        posted.id = h.next_work_id;
        posted.packets = psn.packetsFor(work.len, self.config.mtu);
        posted.index = h.qp.requester.posted;
        if (h.qp.state == .failed) {
            _ = self.complete(host, .{ .work_id = posted.id, .operation = work.operation, .status = .flushed });
        } else if (!h.qp.requester.work.push(posted)) return error.QueueFull;
        h.next_work_id += 1;
        h.qp.requester.posted += 1;
        self.trace.add(.{ .kind = .work_posted, .host = host, .value = posted.id, .bytes = work.len });
        return posted.id;
    }

    pub fn postReceive(self: *Sim, host: u1, work: queue_pair.ReceiveWork) PostError!u32 {
        const h = &self.hosts[host];
        var posted = work;
        posted.id = h.next_work_id;
        posted.index = h.qp.responder.posted;
        if (h.qp.state == .failed) {
            _ = self.complete(host, .{ .work_id = posted.id, .operation = .recv, .status = .flushed });
        } else if (!h.qp.responder.receives.push(posted)) return error.QueueFull;
        h.next_work_id += 1;
        h.qp.responder.posted += 1;
        self.trace.add(.{ .kind = .receive_posted, .host = host, .value = posted.id, .bytes = work.len });
        return posted.id;
    }

    /// The earliest thing that can happen, or null when all is quiet. Within
    /// one tick arrivals come first, so a timer never beats the answer it was
    /// waiting for.
    pub fn next(self: *Sim) ?Event {
        return self.upcoming(.everything);
    }

    fn upcoming(self: *Sim, what: enum { everything, work }) ?Event {
        var best: ?Event = null;
        if (self.link.next()) |slot| best = .{ .at = self.link.flights[slot].arrives_at, .what = .{ .arrival = slot } };
        for (&self.hosts, 0..) |*host, i| {
            const h: u1 = @intCast(i);
            const rq = &host.qp.requester;
            if (rq.timer) |at| best = earlier(best, .{ .at = at, .what = .{ .timer = h } });
            if (rq.wait_until) |at| best = earlier(best, .{ .at = at, .what = .{ .wait_over = h } });
            if (self.link.hasRoom()) {
                if (self.turn(h)) |t|
                    best = earlier(best, .{ .at = @max(self.now, host.port_free_at, self.earliest(h, t)), .what = .{ .transmit = h } });
                if (host.qp.responder.notify and !self.mayNotify(h))
                    best = earlier(best, .{ .at = @max(host.port_free_at, host.qp.responder.notify_after.?), .what = .{ .transmit = h } });
            }
            if (what == .everything) if (host.qp.limiter.timer) |at| {
                best = earlier(best, .{ .at = at, .what = .{ .rate_timer = h } });
            };
            if (self.ports[i].head_done) |at| best = departFirst(best, .{ .at = at, .what = .{ .forward = h } });
        }
        return best;
    }

    /// Nothing left but rates climbing back, which goes on long after the
    /// work is done.
    pub fn quiet(self: *Sim) bool {
        return self.upcoming(.work) == null;
    }

    /// Why a host is sending no data now, the pair's own reasons first.
    pub fn waiting(self: *Sim, host: u1) ?Waiting {
        const h = &self.hosts[host];
        const reading = if (h.qp.responder.answers.at(0)) |a| a.* == .read else false;
        if (!reading) if (requester.stall(self, host)) |reason| switch (reason) {
            inline else => |tag| return @field(Waiting, @tagName(tag)),
        };
        if (h.paused) return .paused;
        return if (h.qp.limiter.next_send_at > self.now) .rate_limited else null;
    }

    /// What a host's port would send next, or null when nothing can leave.
    fn turn(self: *Sim, host: u1) ?Turn {
        const h = &self.hosts[host];
        if (h.qp.responder.notify and self.mayNotify(host)) return .notification;
        if (h.paused) return null;
        if (h.qp.responder.answers.count > 0) return .answer;
        return if (requester.stall(self, host) == null) .request else null;
    }

    /// Only data is held to the pair's rate. An acknowledgement held back
    /// would slow the other direction too.
    fn earliest(self: *Sim, host: u1, what: Turn) u64 {
        const qp = &self.hosts[host].qp;
        return switch (what) {
            .notification => 0,
            .answer => if (qp.responder.answers.at(0).?.* == .read) qp.limiter.next_send_at else 0,
            .request => qp.limiter.next_send_at,
        };
    }

    fn mayNotify(self: *const Sim, host: u1) bool {
        const after = self.hosts[host].qp.responder.notify_after orelse return true;
        return self.now >= after;
    }

    /// Other hosts send `count` packets towards this one at the same moment.
    pub fn burst(self: *Sim, to: u1, count: u32) void {
        for (0..count) |_| {
            const verdict = self.ports[to].admit(.{ .flight = null, .bytes = other_packet }, self.config.buffer, self.config.marking);
            self.trace.add(.{ .kind = if (verdict == .dropped) .other_dropped else .other_queued, .host = to, .bytes = self.ports[to].bytes });
        }
        self.startHead(to);
    }

    pub fn run(self: *Sim, event: Event) void {
        self.now = event.at;
        switch (event.what) {
            .arrival => |slot| self.land(slot),
            .timer => |host| requester.onTimer(self, host),
            .wait_over => |host| requester.onWaitOver(self, host),
            .transmit => |host| switch (self.turn(host).?) {
                .notification => self.notifyCongestion(host),
                .answer => responder.transmit(self, host),
                .request => requester.transmit(self, host),
            },
            .forward => |host| self.forward(host),
            .rate_timer => |host| {
                self.hosts[host].qp.limiter.onTimer(self.now, self.config.congestion);
                self.noteRate(host, .rate_raised);
            },
        }
    }

    pub fn sendPacket(self: *Sim, host: u1, kind: trace.Kind, p: packet.Packet, payload: []const u8) void {
        const h = &self.hosts[host];
        h.port_free_at = self.now + wireTime(p.payload_len);
        h.qp.counters.packets_sent += 1;
        if (p.payload_len > 0 or p.opcode == .read_request) {
            if (h.qp.limiter.sent(self.now, wireTime(p.payload_len), p.payload_len, self.config.congestion))
                self.noteRate(host, .rate_raised);
        }
        const outcome = self.link.send(host, h.port_free_at, p, payload);
        self.noteFlight(kind, host, p, outcome.id);
        if (outcome.dropped) self.noteFlight(.packet_lost, host, p, outcome.id);
        if (outcome.delayed) self.noteFlight(.packet_delayed, host, p, outcome.id);
        if (outcome.duplicated) self.noteFlight(.packet_duplicated, host, p, outcome.id);
    }

    /// Checks a key before memory is touched, and shows the outcome.
    pub fn checkKey(self: *Sim, host: u1, key: u32, addr: u32, len: u32, use: memory.Use) bool {
        const violation = self.hosts[host].memory.check(key, addr, len, use);
        self.trace.add(.{ .kind = if (violation != null) .key_refused else .key_accepted, .host = host, .value = key, .bytes = len, .use = use, .violation = violation });
        return violation == null;
    }

    /// False when the queue had no room, which also fails the pair.
    pub fn complete(self: *Sim, host: u1, entry: completion.Entry) bool {
        const h = &self.hosts[host];
        if (h.completions.push(entry)) {
            self.trace.add(.{ .kind = .completion_written, .host = host, .value = entry.work_id, .bytes = entry.bytes, .status = entry.status });
            return true;
        }
        self.trace.add(.{ .kind = .completion_lost, .host = host, .value = entry.work_id, .status = entry.status });
        self.failPair(host, .{});
        return false;
    }

    /// Ends the connection on this host. The peer is not told: unless a
    /// refusal is on its way, it finds out by hearing nothing.
    pub fn failPair(self: *Sim, host: u1, failure: Failure) void {
        const qp = &self.hosts[host].qp;
        if (qp.state == .failed) return;
        qp.state = .failed;
        self.trace.add(.{ .kind = .pair_failed, .host = host });
        const rq = &qp.requester;
        rq.replay.clear();
        rq.timer = null;
        rq.wait_until = null;
        rq.doomed = null;
        qp.limiter = .{ .cuts = qp.limiter.cuts };
        qp.responder.notify = false;
        if (failure.answers == .drop) qp.responder.answers.clear();
        var status = failure.send;
        while (rq.work.pop()) |work| {
            _ = self.complete(host, .{ .work_id = work.id, .operation = work.operation, .status = status });
            status = .flushed;
        }
        status = failure.receive orelse .flushed;
        while (qp.responder.receives.pop()) |work| {
            _ = self.complete(host, .{ .work_id = work.id, .operation = .recv, .status = status });
            status = .flushed;
        }
    }

    fn land(self: *Sim, slot: usize) void {
        const flight = &self.link.flights[slot];
        if (flight.hop == .to_switch) return self.enqueue(slot);
        self.link.remove(slot);
        const host = ~flight.from;
        if (flight.frame != .roce) {
            self.hosts[host].paused = flight.frame == .pause;
            return self.trace.add(.{ .kind = if (flight.frame == .pause) .pause_arrived else .unpause_arrived, .host = host, .flight = flight.id });
        }
        const p = flight.packet;
        const payload = flight.payload[0..p.payload_len];
        const qp = &self.hosts[host].qp;
        qp.counters.packets_received += 1;
        self.noteFlight(.packet_arrived, host, p, flight.id);
        if (qp.state == .failed) return self.noteFlight(.packet_ignored, host, p, flight.id);
        if (p.opcode == .congestion_notification) {
            qp.limiter.cut(self.now, self.config.congestion);
            return self.noteRate(host, .rate_cut);
        }
        if (p.ecn == .congested) {
            qp.counters.congested_received += 1;
            if (self.config.congestion.enabled) {
                qp.responder.notify = true;
                self.noteFlight(.congestion_seen, host, p, flight.id);
            }
        }
        if (p.opcode == .acknowledge) return requester.onAcknowledge(self, host, p);
        if (p.opcode.isReadResponse()) return requester.onReadResponse(self, host, p, payload);
        responder.receive(self, host, p, payload);
    }

    fn enqueue(self: *Sim, slot: usize) void {
        const f = &self.link.flights[slot];
        const to = ~f.from;
        // Notifications use a queue of their own that is always empty.
        if (f.packet.opcode.isPriority()) {
            self.noteFlight(.packet_forwarded, f.from, f.packet, f.id);
            return self.link.forward(slot, self.now + self.egressTime(to, f.packet.payload_len));
        }
        const port = &self.ports[to];
        const bytes = f.packet.wireLength();
        switch (port.admit(.{ .flight = @intCast(slot), .bytes = bytes }, self.config.buffer, self.config.marking)) {
            .dropped => {
                self.link.remove(slot);
                return self.noteFlight(.packet_dropped, f.from, f.packet, f.id);
            },
            .marked => {
                f.packet.ecn = .congested;
                self.noteFlight(.packet_marked, f.from, f.packet, f.id);
            },
            .queued => self.noteFlight(.packet_queued, f.from, f.packet, f.id),
        }
        f.hop = .in_switch;
        self.startHead(to);
        self.signalPeer(to);
    }

    fn forward(self: *Sim, to: u1) void {
        const port = &self.ports[to];
        const entry = port.release();
        port.head_done = null;
        if (entry.flight) |slot| {
            self.link.forward(slot, self.now);
            const f = &self.link.flights[slot];
            self.noteFlight(.packet_forwarded, f.from, f.packet, f.id);
        } else self.trace.add(.{ .kind = .other_forwarded, .host = to, .bytes = port.bytes });
        self.startHead(to);
        self.signalPeer(to);
    }

    /// Starts sending whatever is first in line, if the port is free.
    fn startHead(self: *Sim, to: u1) void {
        const port = &self.ports[to];
        if (port.head_done != null) return;
        const head = port.queue.at(0) orelse return;
        const payload = if (head.flight) |slot| self.link.flights[slot].packet.payload_len else 1024;
        port.head_done = self.now + self.egressTime(to, payload);
    }

    fn signalPeer(self: *Sim, to: u1) void {
        const signal = self.ports[to].signal(self.config.pausing) orelse return;
        self.trace.add(.{ .kind = if (signal == .pause) .pause_sent else .unpause_sent, .host = ~to, .bytes = self.ports[to].from_peer });
        self.link.control(if (signal == .pause) .pause else .unpause, ~to, self.now);
    }

    fn egressTime(self: *const Sim, to: u1, payload_len: u32) u64 {
        return wireTime(payload_len) * self.config.slowdown[to];
    }

    fn notifyCongestion(self: *Sim, host: u1) void {
        const qp = &self.hosts[host].qp;
        qp.responder.notify = false;
        qp.responder.notify_after = self.now + self.config.congestion.notify_interval;
        qp.counters.notifications_sent += 1;
        self.sendPacket(host, .packet_sent, .{ .opcode = .congestion_notification, .ecn = .not_capable }, "");
    }

    fn noteRate(self: *Sim, host: u1, kind: trace.Kind) void {
        self.trace.add(.{ .kind = kind, .host = host, .value = self.hosts[host].qp.limiter.rate });
    }

    fn noteFlight(self: *Sim, kind: trace.Kind, host: u1, p: packet.Packet, id: u32) void {
        var note: trace.Note = .ofPacket(kind, host, p.opcode, p.psn, p.payload_len);
        note.flight = id;
        if (p.opcode == .acknowledge) note.syndrome = p.syndrome;
        self.trace.add(note);
    }
};

/// A packet that finishes leaving the switch in the tick the next one
/// finishes arriving has gone before that one is queued: the next packet
/// must not find it there, nor be marked or paused for it.
fn departFirst(best: ?Event, candidate: Event) Event {
    const b = best orelse return candidate;
    if (candidate.at == b.at and b.what == .arrival) return candidate;
    return earlier(best, candidate);
}

fn earlier(best: ?Event, candidate: Event) Event {
    const b = best orelse return candidate;
    return if (candidate.at < b.at) candidate else b;
}

/// Headers cost a tick and each kilobyte another, so an acknowledgement is
/// visibly cheaper than the data it answers.
fn wireTime(payload_len: u32) u64 {
    return 1 + payload_len / 1024;
}

/// Long enough that a full switch buffer, or a sender held to its lowest
/// rate, is not mistaken for a loss. Real timeouts are longer still.
fn defaultTimeout(config: Config) u32 {
    const packet_time: u32 = @intCast(wireTime(config.mtu));
    const slowest = @max(config.slowdown[0], config.slowdown[1]);
    const buffered = (config.buffer / config.mtu + 1) * packet_time * slowest;
    return 8 * config.latency + 2 * buffered + 16 * (config.replay + queue_pair.max_reads) * packet_time;
}
