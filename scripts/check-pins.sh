#!/bin/sh
# Fails unless the local Zig matches pins.json and CI reads its Zig from
# pins.json rather than from a second hardcoded copy.
set -eu
cd "$(dirname "$0")/.."

fail() { echo "check-pins: $1" >&2; exit 1; }

command -v zig >/dev/null 2>&1 || fail "zig not on PATH"

pinned_zig=$(sed -n 's/^  "zig_version": "\(.*\)"$/\1/p' pins.json)
[ -n "$pinned_zig" ] || fail "cannot read zig_version from pins.json"
[ "$(zig version)" = "$pinned_zig" ] || fail "zig is $(zig version), pins.json wants $pinned_zig"

grep -q 'steps.pins.outputs.zig' .github/workflows/ci.yml || fail "ci.yml does not read zig from pins.json"
echo "check-pins: zig $pinned_zig ok, ci.yml reads pins.json"
