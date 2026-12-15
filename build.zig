// SPDX-License-Identifier: MIT

const std = @import("std");
const builtin = @import("builtin");

comptime {
    // A wrong toolchain should fail here with one line, not deep in a build
    // error. Keep in step with pins.json.
    if (builtin.zig_version.major != 0 or builtin.zig_version.minor != 17) {
        @compileError(std.fmt.comptimePrint(
            "rnic-sim needs Zig 0.17 (see pins.json); this is {}.{}",
            .{ builtin.zig_version.major, builtin.zig_version.minor },
        ));
    }
}

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const core = b.addModule("rnic_sim", .{
        .root_source_file = b.path("src/root.zig"),
        .target = target,
        .optimize = optimize,
    });

    const test_mod = b.createModule(.{
        .root_source_file = b.path("tests/all.zig"),
        .target = target,
        .optimize = optimize,
    });
    test_mod.addImport("rnic_sim", core);
    // The programs shown to readers are the ones the tests run.
    for ([_][]const u8{ "write", "lost-packet", "lost-ack", "read", "receiver-not-ready", "refused-key", "small-replay" }) |name| {
        test_mod.addAnonymousImport(name, .{ .root_source_file = b.path(b.fmt("examples/{s}.rnic", .{name})) });
    }
    const run_tests = b.addRunArtifact(b.addTest(.{ .root_module = test_mod }));
    b.step("test", "Run unit tests").dependOn(&run_tests.step);
}
