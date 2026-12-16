// SPDX-License-Identifier: MIT

//! The small language a reader writes. One statement per line, checked in
//! full before anything runs, so a typing mistake is reported against its
//! line instead of surfacing halfway through a run.

const std = @import("std");
const completion = @import("completion.zig");
const link = @import("link.zig");
const memory = @import("memory.zig");
const Config = @import("sim.zig").Config;

pub const max_statements = 256;
pub const max_names = 2 * memory.max_regions;

pub const Name = struct {
    host: u1,
    /// As written, host included.
    text: []const u8,
    len: u32,
};

/// A place inside a named region.
pub const Place = struct { name: u32, offset: u32 = 0 };

pub const Action = union(enum) {
    register: struct { name: u32, access: memory.Access, domain: u32 },
    deregister: Place,
    fill: struct { place: Place, pattern: union(enum) { byte: u8, count } },
    post: struct {
        operation: completion.Operation,
        local: Place,
        remote: ?Place = null,
        len: u32,
        immediate: u32 = 0,
        signaled: bool = true,
        fence: bool = false,
    },
    receive: struct { place: Place, len: u32 },
    poll: struct { host: u1, count: u32 },
    wait: u32,
    fault: link.Fault,
    /// Other hosts' packets, sent towards this one.
    burst: struct { host: u1, count: u32 },
};

pub const Statement = struct { line: u32, action: Action };

pub const Problem = struct { line: u32, message: []const u8 };

pub const Program = struct {
    config: Config,
    names: [max_names]Name,
    name_count: u32,
    statements: [max_statements]Statement,
    count: u32,

    /// Names keep pointing into the source, which must outlive the program.
    /// Returns what is wrong, or null when the program is ready to run.
    pub fn parse(self: *Program, source: []const u8) ?Problem {
        self.config = .{};
        self.name_count = 0;
        self.count = 0;
        var lines = std.mem.splitScalar(u8, source, '\n');
        var line: u32 = 0;
        while (lines.next()) |raw| {
            line += 1;
            const text = raw[0 .. std.mem.findScalar(u8, raw, '#') orelse raw.len];
            var words = std.mem.tokenizeAny(u8, text, " \t\r,");
            const verb = words.next() orelse continue;
            var reader: Reader = .{ .program = self, .words = &words };
            self.statement(&reader, verb, line) catch return .{ .line = line, .message = reader.message };
            if (words.next() != null) return .{ .line = line, .message = "there is more on this line than the statement takes" };
        }
        return null;
    }

    pub fn nameText(self: *const Program, index: u32) []const u8 {
        return self.names[index].text;
    }

    fn statement(self: *Program, r: *Reader, verb: []const u8, line: u32) Reader.Error!void {
        if (std.meta.stringToEnum(Setting, verb)) |setting| {
            if (self.count > 0) return r.fail("settings go before the first statement that does something");
            return self.set(r, setting);
        }
        const action: Action = switch (std.meta.stringToEnum(Verb, verb) orelse
            return r.fail("unknown statement; see the list of statements")) {
            .reg => try self.register(r),
            .dereg => .{ .deregister = try r.place() },
            .fill => .{ .fill = .{
                .place = try r.place(),
                .pattern = if (r.take("count")) .count else .{ .byte = @intCast(try r.number(0, 255)) },
            } },
            .write => try r.post(.write),
            .write_imm => try r.post(.write_imm),
            .read => try r.post(.read),
            .send => try r.post(.send),
            .recv => blk: {
                const place = try r.place();
                break :blk .{ .receive = .{ .place = place, .len = try r.lengthOr(place) } };
            },
            .poll => .{ .poll = .{ .host = try r.host(), .count = if (r.more()) try r.number(1, 64) else 1 } },
            .wait => .{ .wait = try r.number(1, 100_000) },
            .burst => .{ .burst = .{ .host = try r.host(), .count = try r.number(1, 256) } },
            .drop => .{ .fault = .{ .kind = .drop, .host = try r.host(), .countdown = try r.nth() } },
            .dup => .{ .fault = .{ .kind = .duplicate, .host = try r.host(), .countdown = try r.nth() } },
            .delay => .{ .fault = .{ .kind = .delay, .host = try r.host(), .countdown = try r.nth(), .delay = try r.number(1, 100_000) } },
        };
        if (self.count == max_statements) return r.fail("the program is too long");
        self.statements[self.count] = .{ .line = line, .action = action };
        self.count += 1;
    }

    fn set(self: *Program, r: *Reader, setting: Setting) Reader.Error!void {
        const c = &self.config;
        switch (setting) {
            .mtu => {
                c.mtu = try r.number(256, 4096);
                if (!std.math.isPowerOfTwo(c.mtu)) return r.fail("the MTU is one of 256, 512, 1024, 2048 or 4096");
            },
            .latency => c.latency = try r.number(1, 5000),
            .timeout => c.timeout = try r.number(1, 100_000),
            .retry => c.retries = try r.number(0, 7),
            .rnr_retry => c.rnr_retries = try r.number(0, 7),
            .rnr_delay => c.rnr_delay = try r.number(1, 10_000),
            .replay => c.replay = try r.number(2, 32),
            .cq => c.completions = try r.number(1, completion.max_entries),
            .psn => c.first_psn = @intCast(try r.number(0, 0xFFFFFF)),
            .slow => c.slowdown[try r.host()] = try r.number(1, 64),
            .buffer => c.buffer = try r.number(256, 1024 * 1024),
            .ecn => {
                c.marking.enabled = !r.take("off");
                if (!c.marking.enabled) return;
                c.marking.low = try r.number(0, 1024 * 1024);
                c.marking.high = try r.number(0, 1024 * 1024);
                if (c.marking.high < c.marking.low) return r.fail("the second threshold cannot be below the first");
                if (r.more()) c.marking.percent = try r.number(0, 100);
            },
            .pfc => {
                c.pausing.enabled = !r.take("off");
                if (!c.pausing.enabled) return;
                c.pausing.stop = try r.number(1, 1024 * 1024);
                c.pausing.go = try r.number(0, 1024 * 1024);
                if (c.pausing.go >= c.pausing.stop) return r.fail("the host must be let go below the level that stopped it");
            },
            .dcqcn => {
                c.congestion.enabled = !r.take("off");
                if (c.congestion.enabled and !r.take("on")) return r.fail("expected on or off");
            },
            .cnp => c.congestion.notify_interval = try r.number(1, 100_000),
            .rate_timer => c.congestion.period = try r.number(1, 100_000),
            .rate_bytes => c.congestion.bytes = try r.number(1, 1024 * 1024),
        }
    }

    fn register(self: *Program, r: *Reader) Reader.Error!Action {
        const text = r.words.next() orelse return r.fail("expected a name such as a.src");
        const owner = hostOf(text) orelse return r.fail("a region's name starts with its host, as in a.src or b.dst");
        if (self.lookUp(text) != null) return r.fail("that name is already registered");
        if (self.name_count == max_names) return r.fail("too many regions");
        const len = try r.number(1, memory.size);
        var access: memory.Access = .{};
        var domain: u32 = memory.pair_domain;
        while (r.more()) {
            if (r.take("write")) access.remote_write = true else if (r.take("read")) access.remote_read = true else if (r.take("readonly")) access.local_write = false else if (r.take("pd")) {
                domain = try r.number(1, 9);
            } else return r.fail("expected write, read, readonly or pd");
        }
        if (access.remote_write and !access.local_write) return r.fail("the peer cannot be given a write its own host does not have");
        self.names[self.name_count] = .{ .host = owner, .text = text, .len = len };
        self.name_count += 1;
        return .{ .register = .{ .name = self.name_count - 1, .access = access, .domain = domain } };
    }

    fn lookUp(self: *const Program, text: []const u8) ?u32 {
        for (self.names[0..self.name_count], 0..) |name, i| {
            if (std.mem.eql(u8, name.text, text)) return @intCast(i);
        }
        return null;
    }
};

const Setting = enum { mtu, latency, timeout, retry, rnr_retry, rnr_delay, replay, cq, psn, slow, buffer, ecn, pfc, dcqcn, cnp, rate_timer, rate_bytes };
const Verb = enum { reg, dereg, fill, write, write_imm, read, send, recv, poll, wait, drop, dup, delay, burst };

fn hostOf(text: []const u8) ?u1 {
    if (text.len < 3 or text[1] != '.') return null;
    return switch (text[0]) {
        'a' => 0,
        'b' => 1,
        else => null,
    };
}

const Reader = struct {
    const Error = error{BadStatement};

    program: *Program,
    words: *std.mem.TokenIterator(u8, .any),
    message: []const u8 = "",

    fn fail(r: *Reader, message: []const u8) Error {
        r.message = message;
        return error.BadStatement;
    }

    fn more(r: *Reader) bool {
        return r.words.peek() != null;
    }

    fn take(r: *Reader, word: []const u8) bool {
        const next = r.words.peek() orelse return false;
        if (!std.mem.eql(u8, next, word)) return false;
        _ = r.words.next();
        return true;
    }

    fn host(r: *Reader) Error!u1 {
        if (r.take("a")) return 0;
        if (r.take("b")) return 1;
        return r.fail("expected a host, a or b");
    }

    fn nth(r: *Reader) Error!u32 {
        return if (r.more()) r.number(1, 10_000) else 1;
    }

    /// Decimal, or hexadecimal after 0x, with an optional k for 1024.
    fn number(r: *Reader, low: u32, high: u32) Error!u32 {
        const word = r.words.next() orelse return r.fail("expected a number");
        const kilo = word.len > 1 and word[word.len - 1] == 'k';
        const digits = if (kilo) word[0 .. word.len - 1] else word;
        const value = std.fmt.parseInt(u32, digits, 0) catch return r.fail("expected a number");
        const scaled = std.math.mul(u32, value, if (kilo) 1024 else 1) catch return r.fail("that number is out of range");
        if (scaled < low or scaled > high) return r.fail("that number is out of range");
        return scaled;
    }

    fn place(r: *Reader) Error!Place {
        const word = r.words.next() orelse return r.fail("expected a region such as a.src");
        const plus = std.mem.findScalar(u8, word, '+');
        const name = r.program.lookUp(word[0 .. plus orelse word.len]) orelse
            return r.fail("no region of that name is registered above this line");
        if (plus == null) return .{ .name = name };
        const offset = std.fmt.parseInt(u32, word[plus.? + 1 ..], 0) catch return r.fail("expected a number after the +");
        if (offset >= memory.size) return r.fail("that offset is out of range");
        return .{ .name = name, .offset = offset };
    }

    /// A length may run past its region: seeing that refused is the point of
    /// half the programs anyone will write.
    fn lengthOr(r: *Reader, of: Place) Error!u32 {
        const next = r.words.peek() orelse return r.program.names[of.name].len -| of.offset;
        if (std.mem.eql(u8, next, "fence") or std.mem.eql(u8, next, "unsignaled")) return r.program.names[of.name].len -| of.offset;
        if (!std.ascii.isDigit(next[0])) return r.fail("expected a length");
        return r.number(0, memory.size);
    }

    fn post(r: *Reader, operation: completion.Operation) Error!Action {
        const local = try r.place();
        const remote: ?Place = if (operation == .send) null else try r.place();
        if (remote) |far| {
            if (r.program.names[far.name].host == r.program.names[local.name].host)
                return r.fail("the two regions must be on different hosts, the local one first");
        }
        const len = try r.lengthOr(local);
        var immediate: u32 = 0;
        if (operation == .write_imm) if (r.words.peek()) |next| {
            if (std.ascii.isDigit(next[0])) immediate = try r.number(0, std.math.maxInt(u32));
        };
        var signaled = true;
        var fence = false;
        while (r.more()) {
            if (r.take("unsignaled")) signaled = false else if (r.take("fence")) fence = true else break;
        }
        return .{ .post = .{
            .operation = operation,
            .local = local,
            .remote = remote,
            .len = len,
            .immediate = immediate,
            .signaled = signaled,
            .fence = fence,
        } };
    }
};
