// SPDX-License-Identifier: MIT

//! A program being run, one step at a time, in either direction.
//!
//! Going back starts again and runs one step fewer. Nothing in the model is
//! random, so that lands in exactly the state that was there before, and no
//! history has to be stored or undone.

const std = @import("std");
const memory = @import("memory.zig");
const program = @import("program.zig");
const sim = @import("sim.zig");

pub const max_source = 16 * 1024;
const max_losses = 64;

pub const Status = enum {
    /// The program did not parse.
    invalid,
    running,
    /// Every line has run and the hardware is quiet.
    done,
    /// A line waits for a completion that nothing left can produce.
    stuck,
    /// A line could not be carried out.
    stopped,
};

/// A packet the reader removed from the wire by hand, and when.
const Loss = struct { step: u32, flight: u32 };

pub const Session = struct {
    sim: sim.Sim,
    program: program.Program,
    source: [max_source]u8,
    source_len: u32,
    regions: [program.max_names]memory.Region,
    status: Status,
    message: []const u8,
    /// Line of the problem, or of the statement that runs next.
    line: u32,
    steps: u32,
    next_statement: u32,
    ready_at: u64,
    polled: u32,
    losses: [max_losses]Loss,
    loss_count: u32,

    pub fn load(self: *Session, source: []const u8) void {
        self.loss_count = 0;
        self.source_len = @intCast(@min(source.len, max_source));
        @memcpy(self.source[0..self.source_len], source[0..self.source_len]);
        const problem: ?program.Problem = if (source.len > max_source)
            .{ .line = 1, .message = "the program is too long" }
        else
            self.program.parse(self.source[0..self.source_len]);
        if (problem) |p| {
            // Whatever did parse must not be half shown next to the error.
            self.program.name_count = 0;
            self.program.count = 0;
            self.program.config = .{};
            self.restart();
            self.status = .invalid;
            self.message = p.message;
            self.line = p.line;
            return;
        }
        self.restart();
    }

    /// False when there was nothing left to do.
    pub fn step(self: *Session) bool {
        if (self.status != .running) return false;
        self.sim.trace.clear();
        const event = self.sim.next();
        if (self.nextLineTime()) |at| {
            if (event == null or at <= event.?.at) {
                self.sim.now = at;
                self.runStatement();
                self.steps += 1;
                self.settleStatus();
                return true;
            }
        }
        self.sim.run(event.?);
        self.steps += 1;
        self.settleStatus();
        return true;
    }

    pub fn back(self: *Session) void {
        if (self.steps > 0) self.goTo(self.steps - 1);
    }

    pub fn goTo(self: *Session, target: u32) void {
        if (self.status == .invalid) return;
        // Losses made at or after the target belong to a run that the reader
        // has just taken back.
        while (self.loss_count > 0 and self.losses[self.loss_count - 1].step >= target) self.loss_count -= 1;
        self.restart();
        var replayed: u32 = 0;
        while (true) {
            while (replayed < self.loss_count and self.losses[replayed].step == self.steps) : (replayed += 1)
                self.removeFlight(self.losses[replayed].flight);
            if (self.steps >= target or !self.step()) return;
        }
    }

    /// Loses a packet that is on the wire now. False when it is not.
    pub fn lose(self: *Session, flight: u32) bool {
        if (self.loss_count == max_losses or self.sim.link.find(flight) == null) return false;
        self.losses[self.loss_count] = .{ .step = self.steps, .flight = flight };
        self.loss_count += 1;
        self.removeFlight(flight);
        return true;
    }

    fn removeFlight(self: *Session, flight: u32) void {
        const slot = self.sim.link.find(flight) orelse return;
        const f = &self.sim.link.flights[slot];
        self.sim.link.remove(slot);
        self.sim.trace.add(.{
            .kind = .packet_lost,
            .host = f.from,
            .value = f.packet.psn,
            .bytes = f.packet.payload_len,
            .opcode = f.packet.opcode,
            .syndrome = if (f.packet.opcode == .acknowledge) f.packet.syndrome else null,
            .flight = flight,
        });
        // That packet may have been the last thing a line was waiting on.
        self.settleStatus();
    }

    fn restart(self: *Session) void {
        self.sim.reset(self.program.config);
        self.regions = @splat(.{});
        self.status = .running;
        self.message = "";
        self.steps = 0;
        self.next_statement = 0;
        self.ready_at = 0;
        self.polled = 0;
        self.settleStatus();
    }

    /// When the next line can run, or null while it waits for a completion.
    fn nextLineTime(self: *Session) ?u64 {
        if (self.next_statement == self.program.count) return null;
        switch (self.program.statements[self.next_statement].action) {
            .poll => |poll| if (self.sim.hosts[poll.host].completions.entries.count == 0) return null,
            else => {},
        }
        return @max(self.sim.now, self.ready_at);
    }

    fn settleStatus(self: *Session) void {
        if (self.status == .stopped or self.status == .invalid) return;
        const finished = self.next_statement == self.program.count;
        self.line = if (finished) 0 else self.program.statements[self.next_statement].line;
        self.status = if (self.nextLineTime() != null or !self.sim.quiet()) .running else if (finished) .done else .stuck;
        self.message = if (self.status == .stuck) "this line waits for a completion that will never come" else "";
    }

    fn runStatement(self: *Session) void {
        const statement = self.program.statements[self.next_statement];
        var pause: u32 = 1;
        switch (statement.action) {
            .register => |r| {
                const name = self.program.names[r.name];
                self.regions[r.name] = self.sim.hosts[name.host].memory.register(name.len, r.access, r.domain) catch |err|
                    return self.stop(statement.line, switch (err) {
                        error.KeyTableFull => "this host's key table is full",
                        error.OutOfMemory => "this host has no memory left for that region",
                        error.EmptyRegion => unreachable,
                    });
            },
            .deregister => |place| self.sim.hosts[self.hostOf(place)].memory.deregister(self.regions[place.name].key),
            .fill => |fill| {
                const name = self.program.names[fill.place.name];
                const addr = self.regions[fill.place.name].addr;
                const all = self.sim.hosts[name.host].memory.slice(addr, name.len);
                for (all[@min(fill.place.offset, name.len)..], 0..) |*byte, i| byte.* = switch (fill.pattern) {
                    .byte => |b| b,
                    .count => @truncate(i),
                };
            },
            .post => |post| {
                _ = self.sim.postSend(self.hostOf(post.local), .{
                    .id = 0,
                    .operation = post.operation,
                    .local_addr = self.address(post.local),
                    .local_key = self.regions[post.local.name].key,
                    .len = post.len,
                    .remote_addr = if (post.remote) |far| self.address(far) else 0,
                    .remote_key = if (post.remote) |far| self.regions[far.name].key else 0,
                    .immediate = post.immediate,
                    .signaled = post.signaled,
                    .fence = post.fence,
                    .packets = 0,
                }) catch return self.stop(statement.line, "the send queue is full; poll for completions first");
            },
            .receive => |receive| {
                _ = self.sim.postReceive(self.hostOf(receive.place), .{
                    .id = 0,
                    .addr = self.address(receive.place),
                    .key = self.regions[receive.place.name].key,
                    .len = receive.len,
                }) catch return self.stop(statement.line, "the receive queue is full");
            },
            .poll => |poll| {
                const entry = self.sim.hosts[poll.host].completions.pop().?;
                self.sim.trace.add(.{ .kind = .completion_polled, .host = poll.host, .value = entry.work_id, .bytes = entry.bytes, .status = entry.status });
                self.polled += 1;
                if (self.polled < poll.count) {
                    self.ready_at = self.sim.now + 1;
                    return;
                }
                self.polled = 0;
            },
            .wait => |ticks| pause = ticks,
            .burst => |others| self.sim.burst(others.host, others.count),
            .fault => |fault| self.sim.link.arm(fault) catch
                return self.stop(statement.line, "too many faults are waiting to happen"),
        }
        self.next_statement += 1;
        self.ready_at = self.sim.now + pause;
    }

    fn stop(self: *Session, line: u32, message: []const u8) void {
        self.status = .stopped;
        self.line = line;
        self.message = message;
    }

    fn hostOf(self: *const Session, place: program.Place) u1 {
        return self.program.names[place.name].host;
    }

    fn address(self: *const Session, place: program.Place) u32 {
        return self.regions[place.name].addr + place.offset;
    }
};
