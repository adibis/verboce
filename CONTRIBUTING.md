# Contributing to Verboce

Bug reports, corrections, examples and code are all welcome.

## Found something wrong?

Search the [issues](https://github.com/adibis/verboce/issues) first, then
open one with:

- the program you ran, cut down as far as it will go;
- the step where it goes wrong, and what you expected there;
- for a claim about RDMA itself, the source: a section of the InfiniBand
  specification, an RFC, a paper or a vendor's public manual.

A step that is right but hard to follow is a bug too. The README lists what
the model [leaves out](README.md#what-it-leaves-out) on purpose.

Use public sources only. Do not post anything covered by a confidentiality
agreement or that belongs to your employer.

## Sending a change

Open an issue before anything larger than a small fix, so that the approach
can be agreed first. Keep one concern to a pull request, against `master`.

You need the Zig version in [pins.json](pins.json) and Node. Before every
commit, stage it and run this check. It looks over the diff, then builds and
tests as CI does.

```sh
scripts/precommit-check.sh staged
```

### Code

- `zig fmt` clean, with small files that each cover one topic.
- The core allocates nothing, imports nothing from the operating system and
  uses no randomness. Stepping back depends on this.
- Whatever can be worked out from the state is worked out in the core, so
  that the page cannot disagree with it.
- The page stays plain JavaScript modules, without packages or a build step.
- Every Zig, JavaScript, CSS and Lean file starts with an
  `SPDX-License-Identifier: MIT` line.
- Comments say why, not what.

### Tests

A fix comes with a test that failed before it, and new behavior with one that
covers it. Some changes touch several places:

| Change | Also change |
|---|---|
| A statement | [src/program.zig](src/program.zig), [docs/language.md](docs/language.md) and the list in [web/language.js](web/language.js) |
| A kind of event | [src/trace.zig](src/trace.zig), its words in [web/words.js](web/words.js) and [web/story.js](web/story.js), and a program in [tests/story_test.mjs](tests/story_test.mjs) that reaches it |
| An example | The list in [build.zig](build.zig), a test in [tests/session_test.zig](tests/session_test.zig), its texts in [examples/examples.json](examples/examples.json) and the README. It may take at most 40 steps. Give each suggested change an `expect`: the tests run it and check the result. |
| `psn.zig`, `rate_limiter.zig` or `network_switch.zig` | Their [proofs](proofs), if you can run Lean. If not, say so in the pull request. |

If you change the page, look at it in light and dark, and at the width of a
phone.

### Commit messages

- The subject says what changed, without a `feat:` or `fix:` in front.
- The body, if there is one, says why.
- Write for a reader who has seen neither the issue nor the discussion.

## Licensing your work

Contributions are under the [MIT License](LICENSE), like the rest. By opening
a pull request you certify the
[Developer Certificate of Origin](https://developercertificate.org/) for it:
that you wrote it, or otherwise have the right to submit it under that
license.

AI tools may help you write a contribution, but a person submits it, has
reviewed and tested all of it, and can answer questions about it. Say so in
the pull request if a tool wrote a significant part.
