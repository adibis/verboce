#!/bin/sh
# Checks the proofs against a checkout of facebookresearch/code-proof, whose
# Lean library they import.
#
# Usage: proofs/check.sh PATH-TO-CODE-PROOF
set -eu
[ $# -eq 1 ] || { echo "Usage: $0 PATH-TO-CODE-PROOF" >&2; exit 2; }
library=$(cd "$1/skills/code-proof/breeze/lean" && pwd)
cd "$(dirname "$0")/.."
root=$(pwd)

# Each proof is about a transcription of the code, so it says nothing about
# code that has changed since. Compare first.
shasum -a 256 -c proofs/sources.sha256 || {
    echo "A source changed. Bring its proof in step, then record the new sum." >&2
    exit 1
}

cd "$library"
lake build BreezeWp
for proof in "$root"/proofs/*.lean; do
    # Lean only warns about a proof left open with "sorry".
    said=$(lake env lean "$proof" 2>&1) || { echo "$said"; exit 1; }
    [ -z "$said" ] || { echo "$said"; exit 1; }
    echo "$(basename "$proof"): proved"
done
