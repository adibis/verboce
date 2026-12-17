# Proofs

Three pieces of arithmetic where a mistake would be easy to make and hard to
see have proofs in Lean 4:

| Proof | Code | What holds |
|---|---|---|
| [psn_distance.lean](psn_distance.lean) | `advance` and `distance` in [psn.zig](../src/psn.zig) | From any sequence number, a step of less than half the number space in either direction is measured as exactly that step, across the wrap too. |
| [rate_limiter.lean](rate_limiter.lean) | `cut` and `raise` in [rate_limiter.zig](../src/rate_limiter.zig) | The rate arithmetic never overflows, and the rate stays between its floor and the line rate. A cut never raises it and a raise never lowers it. After five steps of recovery, every further raise brings it closer to the line rate. |
| [mark_chance.lean](mark_chance.lean) | `markChance` and the running total in `admit` in [network_switch.zig](../src/network_switch.zig) | The arithmetic never overflows, for any setting the language accepts. No mark at or below the low threshold, and always one above the high threshold. |

Each proof is about a transcription of the function, made by hand, and not
about the compiled code. When they were written, the transcriptions and the
Zig agreed on 6,000 edge and random inputs each. Nothing else in the
simulator is proved; the rest is tested.

## Check them

The proofs import the Lean library of
[code-proof](https://github.com/facebookresearch/code-proof), which is not
copied here. They were checked with its commit `cfc4616`. With
[elan](https://github.com/leanprover/elan) installed:

```sh
git clone https://github.com/facebookresearch/code-proof ../code-proof
git -C ../code-proof checkout cfc4616452dbd273e2a14286441f40b89d174c9f
proofs/check.sh ../code-proof
```

The script first compares the three source files with the sums in
`sources.sha256`. If one has changed, bring its proof in step, record
the new sums, and run the script again:

```sh
shasum -a 256 src/psn.zig src/rate_limiter.zig src/network_switch.zig > proofs/sources.sha256
```

CI does not run this.
