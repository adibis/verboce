// SPDX-License-Identifier: MIT

const std = @import("std");
const builtin = @import("builtin");

comptime {
    // A wrong toolchain should fail here with one line, not deep in a build
    // error. Keep in step with pins.json.
    if (builtin.zig_version.major != 0 or builtin.zig_version.minor != 17) {
        @compileError(std.fmt.comptimePrint(
            "Verboce needs Zig 0.17 (see pins.json); this is {}.{}",
            .{ builtin.zig_version.major, builtin.zig_version.minor },
        ));
    }
}

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const core = b.addModule("verboce", .{
        .root_source_file = b.path("src/root.zig"),
        .target = target,
        .optimize = optimize,
    });

    const test_mod = b.createModule(.{
        .root_source_file = b.path("tests/all.zig"),
        .target = target,
        .optimize = optimize,
    });
    test_mod.addImport("verboce", core);
    // The programs shown to readers are the ones the tests run.
    for ([_][]const u8{ "write", "lost-packet", "lost-ack", "read", "receiver-not-ready", "refused-key", "small-replay", "congestion", "pause", "overflow", "burst", "fence", "immediate", "headroom", "send" }) |name| {
        test_mod.addAnonymousImport(name, .{ .root_source_file = b.path(b.fmt("examples/{s}.roce", .{name})) });
    }
    const run_tests = b.addRunArtifact(b.addTest(.{ .root_module = test_mod }));
    b.step("test", "Run unit tests").dependOn(&run_tests.step);

    const wasm_target = b.resolveTargetQuery(.{ .cpu_arch = .wasm32, .os_tag = .freestanding });
    const wasm_core = b.createModule(.{
        .root_source_file = b.path("src/root.zig"),
        .target = wasm_target,
        .optimize = .ReleaseSmall,
    });
    const wasm = b.addExecutable(.{
        .name = "verboce",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/wasm.zig"),
            .target = wasm_target,
            // A page downloads this, so it is built small whatever the mode.
            .optimize = .ReleaseSmall,
            .imports = &.{.{ .name = "verboce", .module = wasm_core }},
        }),
    });
    wasm.entry = .disabled;
    wasm.rdynamic = true;
    b.installArtifact(wasm);

    // Everything the page needs, in one directory a site can copy as it is.
    const web = b.step("web", "Gather the page, the module and the examples in zig-out/web");
    web.dependOn(&b.addInstallArtifact(wasm, .{ .dest_dir = .{ .override = .{ .custom = "web" } } }).step);
    web.dependOn(&b.addInstallDirectory(.{ .source_dir = b.path("web"), .install_dir = .prefix, .install_subdir = "web" }).step);
    web.dependOn(&b.addInstallDirectory(.{ .source_dir = b.path("examples"), .install_dir = .prefix, .install_subdir = "web/examples" }).step);

    const smoke = b.addSystemCommand(&.{ "node", "tests/wasm_smoke.mjs" });
    smoke.step.dependOn(b.getInstallStep());
    const story = b.addSystemCommand(&.{ "node", "tests/story_test.mjs" });
    story.step.dependOn(b.getInstallStep());
    const drive = b.step("smoke", "Drive the built WASM module from Node, alone and through the page's code");
    drive.dependOn(&smoke.step);
    drive.dependOn(&story.step);
}
