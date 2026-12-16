// SPDX-License-Identifier: MIT

//! The state of a session as JSON, for a page to draw.
//!
//! Everything derived is worked out here. A page that had to recompute why a
//! host is waiting could disagree with the model about it.

const std = @import("std");
const psn = @import("psn.zig");
const requester = @import("requester.zig");
const Session = @import("session.zig").Session;

const Json = std.json.Stringify;

pub fn write(session: *Session, out: *std.Io.Writer) Json.Error!void {
    var j: Json = .{ .writer = out };
    const sim = &session.sim;
    try j.beginObject();
    try field(&j, "status", session.status);
    try field(&j, "message", session.message);
    try field(&j, "line", session.line);
    try field(&j, "steps", session.steps);
    try field(&j, "now", sim.now);
    try field(&j, "config", sim.config);

    try j.objectField("hosts");
    try j.beginArray();
    for (0..2) |i| try host(session, @intCast(i), &j);
    try j.endArray();

    try j.objectField("wire");
    try j.beginArray();
    for (sim.link.occupied, 0..) |used, i| {
        if (!used) continue;
        const f = &sim.link.flights[i];
        try j.write(.{ .id = f.id, .from = f.from, .sent_at = f.sent_at, .arrives_at = f.arrives_at, .packet = f.packet });
    }
    try j.endArray();

    try j.objectField("notes");
    try j.write(sim.trace.slice());
    try j.endObject();
}

fn host(session: *Session, h: u1, j: *Json) Json.Error!void {
    const it = &session.sim.hosts[h];
    const rq = &it.qp.requester;
    const rs = &it.qp.responder;
    try j.beginObject();

    try j.objectField("regions");
    try j.beginArray();
    for (session.program.names[0..session.program.name_count], session.regions[0..session.program.name_count]) |name, region| {
        if (name.host != h or region.len == 0) continue;
        try j.write(.{
            .name = name.text,
            .key = region.key,
            .addr = region.addr,
            .len = region.len,
            .domain = region.domain,
            .valid = it.memory.isRegistered(region.key),
            .local_write = region.access.local_write,
            .remote_write = region.access.remote_write,
            .remote_read = region.access.remote_read,
        });
    }
    try j.endArray();

    try j.objectField("qp");
    try j.write(.{
        .state = it.qp.state,
        .next_psn = rq.next_psn,
        .send_psn = rq.send_psn,
        .oldest_unacked = rq.oldest_unacked,
        .retries_left = rq.retries_left,
        .receiver_retries_left = rq.receiver_retries_left,
        .timer = rq.timer,
        .wait_until = rq.wait_until,
        .stall = requester.stall(&session.sim, h),
        .expected_psn = rs.expected_psn,
        .msn = rs.msn,
        .complained = rs.complained,
    });
    try field(j, "counters", it.qp.counters);

    try j.objectField("sends");
    try j.beginArray();
    var i: u32 = 0;
    while (rq.work.at(i)) |w| : (i += 1) try j.write(w.*);
    try j.endArray();

    try j.objectField("replay");
    try j.beginArray();
    i = 0;
    while (rq.replay.at(i)) |e| : (i += 1) try j.write(.{
        .psn = e.psn,
        .span = e.span,
        .work_id = e.work_id,
        .ack_request = e.ack_request,
        .transmissions = e.transmissions,
        // Behind the sending position means it is out on the wire.
        .waiting_to_resend = psn.distance(e.psn, rq.send_psn) >= 0,
    });
    try j.endArray();

    try j.objectField("receives");
    try j.beginArray();
    i = 0;
    while (rs.receives.at(i)) |w| : (i += 1) try j.write(w.*);
    try j.endArray();

    try j.objectField("answers");
    try j.beginArray();
    i = 0;
    while (rs.answers.at(i)) |a| : (i += 1) try j.write(a.*);
    try j.endArray();

    try j.objectField("completions");
    try j.beginArray();
    i = 0;
    while (it.completions.entries.at(i)) |e| : (i += 1) try j.write(e.*);
    try j.endArray();
    try field(j, "completions_lost", it.completions.lost);
    try j.endObject();
}

fn field(j: *Json, name: []const u8, value: anytype) Json.Error!void {
    try j.objectField(name);
    try j.write(value);
}
