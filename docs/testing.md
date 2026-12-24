# Testing

Type: guide; document types 1. Run the project’s focused checks, hygiene and explicit
broad verification. See [installation](install.md) and the [terminal contract](terminal-rendering.md)
for prerequisites and evidence boundaries.

Use the just front door so each invocation is timed by `tools/tt`:

```sh
just test-one tests/test-runner.test.js
just test-one tests/attention-signals.slow.test.js integrations/niri-desktop/logic.test.mjs
just test-fast
just test
just test-full
just check
just check-code
```

`test-one` accepts one or more explicit discovered module paths, including absolute
paths inside the checkout. It preserves caller order and argv boundaries. Empty
selections, options, directories, unknown paths, paths outside the checkout and
normalized duplicates fail before a worker starts. It does not support name filters
or automatic change selection. Do not list the entire inventory to evade policy.

`test-fast` selects the fixed fast partition, also defined by `npm test`. `test`
selects fast and then slow (`npm run test:slow`); both broad recipes skip under the
local policy unless forced. The slow inventory has four modules under
test—attention signals, attention episodes, relay integration and real-tmux pty—and
one Noctalia cadence integration module. Both .js and .mjs slow suffixes are excluded
from fast runs. The pty cases require tmux and util-linux script; focused runs of a
slow module need its usual prerequisites too. Run `just setup` in a fresh worktree
to install the locked npm dependencies and provision the pinned Luau runtime.

The runner keeps its suite lease, isolated temporary HOME, explicit worker environment,
Git isolation and cleanup for focused runs. Concurrent suite workers are refused.
On macOS use `TMPDIR=/tmp`; an overlong temporary root is refused before fixtures
are created because Unix-socket paths are short on that platform.

By default runs use `scripts/quiet-reporter.mjs`, Node's spec reporter without
passing tests: a green run prints its skips, what tests print and the closing totals
tt counts; a failure prints in full, with its file and line in the closing recap.
The macOS hosted gate sets `FAMILIAR_TEST_SHOW_PASSES=1` to print passing names
through Node's standard spec reporter and verify required Darwin coverage.
Under tt the worker also writes JUnit to the `TT_JUNIT_DIR` tt offers, so each run
records its slowest tests (`slowest` in the shared log). Node runs test files in
parallel but a file's tests in turn, so split a module whose tests each spawn the CLI
by surface (`tests/bin-familiar*.test.js`, sharing `tests/helpers/familiar-cli.js`;
`integrations/noctalia-plugin/*.test.mjs`, sharing `tests/helpers/noctalia-contract.mjs`),
and run a test's many independent short subprocesses through
`tests/helpers/spawn-all.js`.

## Gates and policy

`just check` runs hygiene first through `check-hygiene` (ops-check, ops-docs and
tasks check), then runs `check-code`, which is not a broad target and runs by
default. Pre-commit and both push recipes run the same mandatory hygiene. The full
push route then calls `just test`, and the fast push route calls `just test-fast`.

`check-code` runs the lockfile-installed TypeScript compiler with `checkJs` and
`noEmit`, using Node 22 types, over two configs. `tsconfig.json` covers shipped and
maintenance code (`src/`, `bin/`, `scripts/`, the integrations) with
`strictNullChecks`. `tests/tsconfig.json` covers the tests, their helpers and the test
modules beside each integration, without it. Unchecked are the extensionless launchers
in `bin/` and the QML libraries `integrations/niri-desktop/logic.js`,
`choreography.js` and `preview.js`, which TypeScript cannot parse and `tsconfig.json` excludes. The configs include whole directories, so a
new `.js`, `.mjs` or `.ts` file there is checked from its first commit. Run
`just check-code` after changing any of them.

Type a seam in JSDoc where the code is defined rather than suppressing an error at its
caller: no `@ts-nocheck`, and `@ts-expect-error` only where a test passes a wrong type on
purpose. `integrations/pi/host.d.ts` restates the few pi types the extension uses;
update it when the supported pi version changes one of them.

The checkout's `.tt.toml` sets `automatic_broad = false` for `test` and `test-fast`;
`check-code` is not listed in `broad_targets`, so policy never skips it. Policy
comes only from that file at the invoking code checkout's Git top level, validated
by its tt wrapper; detached records and sibling checkouts never supply it. Use
fresh focused tests for changed behavior and always-run hygiene. A broad policy
skip launches no child and records null outcomes, not a passing suite. Invalid
policy is an error. `TT_FORCE=1 just test` or `just test-full` deliberately runs
broad verification; test-full records only its inner test invocation. Never persist
TT_FORCE in host configuration.

The shared hook checks SSH keepalive before starting a gate. Declared hosted
coverage is `refs/heads/* refs/tags/*` on origin, including branch names with slashes.
Only a valid push whose non-deleted refs are all covered selects the fast recipe.
Malformed input, another remote or uncovered refs select the full recipe. Policy-off
still skips that broad child, and an uncovered push warns about undeclared hosted
coverage. Both routes keep hygiene. Existing tests have platform-specific omissions,
optional absent in-tree theme fixtures and physical-terminal/live-desktop calibration
outside automated coverage; a pty pass does not certify every terminal. Physical Mac
verification is deferred separately; Linux evidence is not native Darwin evidence.

## Hosted verification

The workflow runs on all branch and tag pushes and manual dispatch.
In-repository PR events skip all verification jobs because their push already
runs them; fork PR events retain verification. Workflow/ref concurrency cancels
an older run on the same ref. A cancelled or incomplete revision is unverified;
diagnose failures before rerunning and back off for known provider outages. Coverage
declarations describe configured routes; check the actual latest-head job results
to confirm execution.

TT_FORCE=1 is explicit at workflow scope. Ubuntu Node 22 and 26 each run the fast
and slow partitions once via `just test`. macOS 15 Node 22 uses `just test-fast`,
retaining its Darwin output assertions and linked-command smoke. The Ubuntu Node
26 clean-install smoke preserves its unlocked dependency install. Every job has a
20-minute timeout, standard runners and read-only repository permission.

Mac streams stdout through tee, captures stderr separately, then appends stderr to
the same displayed log before checking the suite status and Darwin assertions.
Node can make an inherited pipe nonblocking; merging it with the Python timing
collector's stdout can lose output under backpressure. Separate stderr preserves
the complete log and the original failure status; stderr appears after stdout.

Suite jobs run portable hygiene and `just check-code` after npm ci and the
pinned Luau fetch. The compiler runs at every stage, and a nonzero result fails
the job. The independent install smoke exercises the
unlocked dependency install and CLI entry point.

Timing series combine hosted and local requests: separate execution reason and host
context before comparing them. Renaming a target or combining partitions is not a
measured speedup; historical before-series comparisons belong with their evidence.

Qualification must account for actual counts, skips, modules with skips, zero
excluded modules and capability omissions in all four jobs. Platform-specific cases,
optional missing theme fixtures and physical terminal/desktop calibration remain
explicit limits. Missing Luau or pty prerequisites must not become accepted skips.

## Timing and rollback

Historically hook-pre-push timed hygiene and the suite together. Its new series
(and hook-pre-push-fast) measures hygiene only; broad children have their own timing
rows. Do not compare those hook medians as if their workloads were identical.

To restore automatic local broad tests, change automatic_broad to true in .tt.toml,
update the installed-policy behavior assertion in tests/test-routes.test.js to expect
an executed child, and restore enabled test cadence in this guide and AGENTS.md. Preserve forced failure
checks, the remote workflow, both push recipes and declared coverage refs. Covered
pushes then run hygiene plus the fast partition; uncovered pushes run hygiene plus
the full suite. Use test-full for deliberate full verification. Record the rollback's
integrated revision/time on the adoption task to restart latency eligibility;
re-enabling policy is not proof of a performance remedy. `check-code` already runs
by default and needs no rollback.
