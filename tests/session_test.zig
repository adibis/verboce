// SPDX-License-Identifier: MIT

const std = @import("std");
const verboce = @import("verboce");

const Session = verboce.session.Session;
const expectEqual = std.testing.expectEqual;
const gpa = std.testing.allocator;

fn load(source: []const u8) !*Session {
    const s = try gpa.create(Session);
    s.load(source);
    return s;
}

fn finish(s: *Session) !void {
    for (0..100_000) |_| if (!s.step()) return;
    return error.NeverFinished;
}

fn expectProblem(line: u32, source: []const u8) !void {
    const s = try load(source);
    defer gpa.destroy(s);
    try expectEqual(.invalid, s.status);
    try expectEqual(line, s.line);
    try std.testing.expect(s.message.len > 0);
    try expectEqual(false, s.step());
}

test "mistakes are reported against their own line" {
    try expectProblem(2, "reg a.src 64\nwrte a.src b.dst");
    try expectProblem(1, "mtu 1000");
    try expectProblem(2, "reg a.src 64\nmtu 1024");
    try expectProblem(1, "reg c.src 64");
    try expectProblem(2, "reg a.x 64\nreg a.x 64");
    try expectProblem(1, "send a.src");
    try expectProblem(3, "reg a.x 64\nreg a.y 64\nwrite a.x a.y");
    try expectProblem(1, "reg a.x 9999999999");
    try expectProblem(1, "reg a.x 4194304k");
    try expectProblem(2, "reg a.x 64\nsend a.x 64 64");
    try expectProblem(1, "poll");
    try expectProblem(1, "poll c");
}

test "an empty program is done before it starts" {
    const s = try load("# nothing here\n\n");
    defer gpa.destroy(s);
    try expectEqual(.done, s.status);
    try expectEqual(false, s.step());
}

test "lengths default to the rest of the region and take k" {
    const s = try load("reg a.src 4k\nreg b.dst 4k write\nfill a.src 7\nwrite a.src+1024 b.dst\npoll a");
    defer gpa.destroy(s);
    try finish(s);
    try expectEqual(.done, s.status);
    const got = s.sim.hosts[1].memory.slice(s.regions[1].addr, 4096);
    try expectEqual(7, got[3071]);
    try expectEqual(0, got[3072]);
}

test "a poll nothing can satisfy is reported, not waited for" {
    const s = try load("poll a");
    defer gpa.destroy(s);
    try expectEqual(.stuck, s.status);
    try expectEqual(1, s.line);
}

test "a statement that cannot run stops the program at its line" {
    const s = try load("reg a.x 40k\nreg a.y 40k");
    defer gpa.destroy(s);
    try finish(s);
    try expectEqual(.stopped, s.status);
    try expectEqual(2, s.line);
}

/// Enough of the state that two different moments are told apart.
fn fingerprint(s: *Session) u64 {
    var h = std.hash.Wyhash.init(0);
    for (&s.sim.hosts) |*host| {
        h.update(&host.memory.bytes);
        const rq = &host.qp.requester;
        std.hash.autoHash(&h, .{ rq.next_psn, rq.send_psn, rq.oldest_unacked, rq.timer, rq.wait_until, rq.retries_left, rq.replay.count, rq.work.count });
        const rs = &host.qp.responder;
        std.hash.autoHash(&h, .{ rs.expected_psn, rs.msn, rs.complained, rs.answers.count, rs.receives.count });
        std.hash.autoHash(&h, host.qp.counters);
        std.hash.autoHash(&h, host.completions.entries.count);
    }
    std.hash.autoHash(&h, .{ s.sim.now, s.sim.link.next_id, s.status, s.line, s.sim.trace.count });
    std.hash.autoHash(&h, s.sim.link.occupied);
    return h.final();
}

const examples = .{
    @embedFile("write"),
    @embedFile("lost-packet"),
    @embedFile("lost-ack"),
    @embedFile("read"),
    @embedFile("receiver-not-ready"),
    @embedFile("refused-key"),
    @embedFile("small-replay"),
    @embedFile("immediate"),
    @embedFile("headroom"),
    @embedFile("send"),
};

test "every example runs to its end" {
    inline for (examples) |source| {
        const s = try load(source);
        defer gpa.destroy(s);
        try finish(s);
        try expectEqual(.done, s.status);
    }
}

test "stepping back lands in exactly the state that was there" {
    inline for (examples) |source| {
        const s = try load(source);
        defer gpa.destroy(s);
        var seen: [4096]u64 = undefined;
        seen[0] = fingerprint(s);
        while (s.step()) seen[s.steps] = fingerprint(s);
        while (s.steps > 0) {
            s.back();
            try expectEqual(seen[s.steps], fingerprint(s));
        }
    }
}

test "a packet removed by hand stays lost when a later step is taken back" {
    const s = try load(examples[0]);
    defer gpa.destroy(s);
    while (s.sim.link.next() == null) _ = s.step();
    const lost_at = s.steps;
    const id = s.sim.link.flights[s.sim.link.next().?].id;
    try expectEqual(true, s.lose(id));
    try expectEqual(false, s.lose(id));
    _ = s.step();
    _ = s.step();
    const before = fingerprint(s);
    _ = s.step();
    s.back();
    try expectEqual(before, fingerprint(s));
    try expectEqual(1, s.loss_count);
    // Going back past the moment of the loss undoes it.
    s.goTo(lost_at - 1);
    try finish(s);
    try expectEqual(0, s.sim.hosts[0].qp.counters.packets_resent);
}

test "the examples show what their comments say" {
    const s = try load(@embedFile("lost-packet"));
    defer gpa.destroy(s);
    try finish(s);
    try expectEqual(2, s.sim.hosts[1].qp.counters.packets_sent);
    try expectEqual(3, s.sim.hosts[0].qp.counters.packets_resent);

    s.load(@embedFile("lost-ack"));
    try finish(s);
    try expectEqual(1, s.sim.hosts[0].qp.counters.timeouts);

    s.load(@embedFile("read"));
    try finish(s);
    try expectEqual(6, s.sim.hosts[1].qp.counters.packets_sent);

    s.load(@embedFile("send"));
    var received: ?u32 = null;
    while (s.step()) {
        for (s.sim.trace.slice()) |n| if (n.kind == .completion_written and n.host == 1) {
            received = n.bytes;
        };
    }
    try expectEqual(4096, received.?);

    s.load(@embedFile("receiver-not-ready"));
    var waited = false;
    while (s.step()) waited = waited or s.sim.trace.has(.receive_missing);
    try std.testing.expect(waited);

    s.load(@embedFile("refused-key"));
    while (s.step()) {}
    try expectEqual(.failed, s.sim.hosts[0].qp.state);
    try expectEqual(.failed, s.sim.hosts[1].qp.state);

    s.load(@embedFile("small-replay"));
    var full: u64 = 0;
    while (true) {
        const before = s.sim.now;
        const blocked = verboce.requester.stall(&s.sim, 0) == .replay_full;
        if (!s.step()) break;
        if (blocked) full += s.sim.now - before;
    }
    try std.testing.expect(full * 2 > s.sim.now);
}

fn append(text: []u8, at: usize, word: []const u8, end: u8) usize {
    @memcpy(text[at..][0..word.len], word);
    text[at + word.len] = end;
    return at + word.len + 1;
}

test "no text can crash the simulator" {
    const words = [_][]const u8{
        "reg", "dereg", "fill", "write", "write_imm", "read", "send", "recv", "poll",       "wait", "drop", "dup", "delay",
        "a",   "b",     "a.x",  "b.y",   "a.x+60000", "0",    "1",    "64",   "64k",        "9000", "mtu",  "#",   "count",
        "\n",  "\n",    "\n",   "+",     "a.x+",      "-1",   "k",    "0x",   "4294967295", "a.",   ".",    "cq",  "\x00\xff",
    };
    const lines = [_][]const u8{
        "write a.x b.y",     "read a.x b.y",      "read b.y a.x",   "write b.y a.x",  "write_imm a.x b.y 10 7",       "send a.x",
        "send b.y 9000",     "recv a.x",          "recv b.y",       "recv b.y 100",   "write a.x b.y 0",              "read a.x b.y 0",
        "write a.x b.y 64k", "read a.x+8191 b.y", "dereg a.x",      "dereg b.y",      "poll a",                       "poll b",
        "wait 500",          "drop a 3",          "drop b",         "dup a 2",        "dup b",                        "delay a 2 900",
        "delay b 1 5000",    "fill a.x+9000 1",   "reg a.z 1 read", "fill b.y count", "read a.x+65535 b.y+65535 64k",
    };
    const settings = [_][]const u8{ "mtu 256", "mtu 4096", "replay 2", "replay 32", "cq 1", "latency 5000", "latency 1", "psn 0xFFFFFF", "timeout 1", "rnr_delay 1", "retry 0", "rnr_retry 0" };
    const s = try gpa.create(Session);
    defer gpa.destroy(s);
    var ran: u32 = 0;
    for (0..20_000) |seed| {
        var prng = std.Random.DefaultPrng.init(seed);
        const random = prng.random();
        var text: [1024]u8 = undefined;
        var len: usize = 0;
        const whole = random.boolean();
        if (whole) {
            for (0..random.uintLessThan(usize, 4)) |_| len = append(&text, len, settings[random.uintLessThan(usize, settings.len)], '\n');
            len = append(&text, len, "reg a.x 8k read write\nreg b.y 8k read write", '\n');
        }
        for (0..random.uintLessThan(usize, 24)) |_| {
            const from: []const []const u8 = if (whole) &lines else &words;
            len = append(&text, len, from[random.uintLessThan(usize, from.len)], if (whole) '\n' else ' ');
        }
        s.load(text[0..len]);
        if (s.status != .invalid) ran += 1;
        for (0..400) |_| {
            if (random.uintLessThan(u32, 40) == 0) {
                if (s.sim.link.next()) |slot| _ = s.lose(s.sim.link.flights[slot].id);
            }
            if (!s.step()) break;
        }
        if (seed % 50 == 0) s.goTo(s.steps / 2);
    }
    try std.testing.expect(ran > 5000);
}
