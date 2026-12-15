#!/usr/bin/env bash
# Mechanical pre-commit checks. Run before every git commit.
#
# Usage:
#   scripts/precommit-check.sh staged [MSGFILE]  # staged diff, and the message
#   scripts/precommit-check.sh head              # the commit already made
#
# Exit codes: 0 = pass, 1 = FAIL (do not commit), 2 = usage error.
#
# Design review stays manual; this covers only what a machine can judge.

set -euo pipefail

mode="${1:-staged}"
cd "$(git rev-parse --show-toplevel)"

errors=0
fail() { printf '\033[31mFAIL: %s\033[0m\n' "$*"; errors=$((errors + 1)); }
pass() { printf '\033[32mPASS: %s\033[0m\n' "$*"; }

# This script's own patterns would match their source lines.
self_exclude=':(exclude)scripts/precommit-check.sh'

case "$mode" in
    staged)
        diff_content="$(git diff --cached --unified=0 -- . "$self_exclude")"
        msg_content=""
        if [[ -n "${2:-}" ]]; then msg_content="$(cat "$2")"; fi
        ;;
    head)
        diff_content="$(git show HEAD --format= --unified=0 -- . "$self_exclude")"
        msg_content="$(git log -1 --format=%B HEAD)"
        ;;
    *)
        echo "Usage: $0 [staged [MSGFILE]|head]" >&2
        exit 2
        ;;
esac

added_lines="$(printf '%s\n' "$diff_content" | grep -E '^\+' | grep -vE '^\+\+\+' || true)"

reject() {
    local text="$1" pattern="$2" label="$3" hits
    hits="$(printf '%s\n' "$text" | grep -nEi "$pattern" || true)"
    if [[ -n "$hits" ]]; then
        fail "$label"
        printf '%s\n' "$hits" | sed 's/^/    /'
    fi
}

plan='(^|[^a-z])(phase|chunk|sprint|milestone)[[:space:]]+[0-9]+'
talk='(as discussed|as decided|per session|per chat)'
reject "$added_lines" "$plan" 'Plan reference in the diff'
reject "$added_lines" "$talk" 'Conversation reference in the diff'
reject "$added_lines" '(TODO|FIXME|XXX|HACK)' 'Unfinished-work marker in the diff'

if [[ -n "$msg_content" ]]; then
    subject="$(printf '%s\n' "$msg_content" | head -n 1)"
    reject "$subject" '^(feat|fix|docs|chore|refactor|test|style|perf|ci|build)(\([^)]*\))?:' 'Conventional-commit prefix'
    reject "$msg_content" "$plan" 'Plan reference in the message'
    reject "$msg_content" "$talk" 'Conversation reference in the message'
    reject "$msg_content" '(co-authored-by|claude-session):' 'Attribution trailer in the message'
fi

run() {
    local label="$1" log
    shift
    log="$(mktemp)"
    if "$@" >"$log" 2>&1; then pass "$label"; else
        fail "$label"
        tail -30 "$log" | sed 's/^/    /'
    fi
    rm -f "$log"
}

run 'pins' sh scripts/check-pins.sh
run 'formatting' zig fmt --check build.zig src tests
run 'unit tests' zig build test
run 'build' zig build
run 'wasm smoke test' zig build smoke

if (( errors > 0 )); then
    echo "$errors FAIL, do not commit"
    exit 1
fi
