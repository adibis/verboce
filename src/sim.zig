// SPDX-License-Identifier: MIT

//! Two hosts, the link between them and the clock.
//!
//! There is no queue of future events. Each step looks at the current state
//! and works out the earliest thing that can happen next, so a timer that was
//! cancelled or a send that was overtaken has nowhere to linger.

const completion = @import("completion.zig");
const link = @import("link.zig");
const memory = @import("memory.zig");
const packet = @import("packet.zig");
const psn = @import("psn.zig");
const queue_pair = @import("queue_pair.zig");
const requester = @import("requester.zig");
const responder = @import("responder.zig");
const trace = @import("trace.zig");

pub const Config = struct {
    mtu: u32 = 1024,
    latency: u32 = 20,
    retries: u32 = 3,
    rnr_retries: u32 = 3,
    rnr_delay: u32 = 60,
    replay: u32 = 8,
    completions: u32 = 16,
    /// Zero picks a value comfortably above the round trip.
    timeout: u32 = 0,
    first_psn: psn.Psn = 1000,
};

pub const Host = struct {
    memory: memory.Memory,
    completions: completion.Queue,
    qp: queue_pair.QueuePair,
    /// The port sends one packet at a time, answers before requests.
    port_free_at: u64,
    next_work_id: u32,
};

pub const Event = struct {
    at: u64,
    what: union(enum) {
        arrival: usize,
        timer: u1,
        wait_over: u1,
        transmit: u1,
    },
};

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
    trace: trace.Trace,

    pub fn reset(self: *Sim, config: Config) void {
        self.config = config;
        if (config.timeout == 0) self.config.timeout = defaultTimeout(config);
        self.now = 0;
        self.trace = .{};
        self.link.reset(config.latency);
        for (&self.hosts) |*host| {
            host.memory.reset();
            host.completions = .{ .capacity = config.completions };
            host.port_free_at = 0;
            host.next_work_id = 1;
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
        var best: ?Event = null;
        if (self.link.next()) |slot| best = .{ .at = self.link.flights[slot].arrives_at, .what = .{ .arrival = slot } };
        for (&self.hosts, 0..) |*host, i| {
            const h: u1 = @intCast(i);
            const rq = &host.qp.requester;
            if (rq.timer) |at| best = earlier(best, .{ .at = at, .what = .{ .timer = h } });
            if (rq.wait_until) |at| best = earlier(best, .{ .at = at, .what = .{ .wait_over = h } });
            const ready = host.qp.responder.answers.count > 0 or requester.stall(self, h) == null;
            if (ready and self.link.hasRoom())
                best = earlier(best, .{ .at = @max(self.now, host.port_free_at), .what = .{ .transmit = h } });
        }
        return best;
    }

    pub fn run(self: *Sim, event: Event) void {
        self.now = event.at;
        switch (event.what) {
            .arrival => |slot| self.land(slot),
            .timer => |host| requester.onTimer(self, host),
            .wait_over => |host| requester.onWaitOver(self, host),
            .transmit => |host| if (self.hosts[host].qp.responder.answers.count > 0)
                responder.transmit(self, host)
            else
                requester.transmit(self, host),
        }
    }

    pub fn sendPacket(self: *Sim, host: u1, kind: trace.Kind, p: packet.Packet, payload: []const u8) void {
        const h = &self.hosts[host];
        h.port_free_at = self.now + wireTime(p.payload_len);
        h.qp.counters.packets_sent += 1;
        const outcome = self.link.send(host, h.port_free_at, p, payload);
        self.noteFlight(kind, host, p, outcome.id);
        if (outcome.dropped) self.noteFlight(.packet_lost, host, p, outcome.id);
        if (outcome.delayed) self.noteFlight(.packet_delayed, host, p, outcome.id);
        if (outcome.duplicated) self.noteFlight(.packet_duplicated, host, p, outcome.id);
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
        self.link.remove(slot);
        const host = ~flight.from;
        const p = flight.packet;
        const payload = flight.payload[0..p.payload_len];
        const qp = &self.hosts[host].qp;
        qp.counters.packets_received += 1;
        self.noteFlight(.packet_arrived, host, p, flight.id);
        if (qp.state == .failed) return self.noteFlight(.packet_ignored, host, p, flight.id);
        if (p.opcode == .acknowledge) return requester.onAcknowledge(self, host, p);
        if (p.opcode.isReadResponse()) return requester.onReadResponse(self, host, p, payload);
        responder.receive(self, host, p, payload);
    }

    fn noteFlight(self: *Sim, kind: trace.Kind, host: u1, p: packet.Packet, id: u32) void {
        var note: trace.Note = .ofPacket(kind, host, p.opcode, p.psn, p.payload_len);
        note.flight = id;
        if (p.opcode == .acknowledge) note.syndrome = p.syndrome;
        self.trace.add(note);
    }
};

fn earlier(best: ?Event, candidate: Event) Event {
    const b = best orelse return candidate;
    return if (candidate.at < b.at) candidate else b;
}

/// Headers cost a tick and each kilobyte another, so an acknowledgement is
/// visibly cheaper than the data it answers.
fn wireTime(payload_len: u32) u64 {
    return 1 + payload_len / 1024;
}

/// Both directions may have a full window queued ahead of the answer.
fn defaultTimeout(config: Config) u32 {
    const packet_time: u32 = @intCast(wireTime(config.mtu));
    return 4 * config.latency + 4 * (config.replay + queue_pair.max_reads) * packet_time;
}
