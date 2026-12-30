# Handoff — stabilization branch `fix/wts-stabilization`

Updated 30 December 2026. [PR #2](https://github.com/nandanhere/wts-ui/pull/2)
is open. The branch includes the workspace restore change in `14e4df2`
and the browser fixture changes through `77a4be0`. SonarQube is optional.
Set both `SONAR_TOKEN` and `SONAR_HOST_URL` in GitHub Actions to enable
the scan. If both secrets are absent, the workflow reports a skipped scan.
If only one secret is present, configuration validation fails.

The runtime now transfers each port reservation to the service that owns
it. Startup errors and cancellation stop earlier children and release
unused claims. A collision on port 65535 returns `PortUnavailable`.
The local test for an abandoned claim failed before the change and
passed after it. The upper limit test also passed. Run the socket tests
on a host that permits loopback listeners.

- **Full context:** read `docs/product-direction-assessment.md` alongside this
  handoff. It records the initial findings, the validation evidence, and the
  product feasibility table.

## What is on the branch

Initial stabilization commits in order

1. `23f0321` — cherry-pick of `713c82b` from the local Codex clone
   (`~/.codex/.chatgpt-projects/g-p-6aae83d369248191b08941d40b15bad3/wts`,
   branch `fix/wts-browser-gate`). It repairs the three nightly browser
   failures, isolates the nightly suites after the build, and fixes the
   GitLab log capture. Review note: the subpixel allowance in the scroll
   audit is one CSS pixel, the planning-file overlap check is
   orientation-independent, and the unread-comment fixture now models the
   read-tracking rules (three unread comments after Sam's reply).
2. `d5933df` — agent feedback drawer border-box fix. The drawer measured one
   pixel wider than a 375px viewport. This is a product defect the narrow
   review test found.
3. `c9914a0` — fixture warmup. Vite 7 holds module requests until a
   dependency crawl ends. The first app mount started the crawl, and every
   lazy chunk that first loaded mid-suite started another one. Each browser
   fixture now warms its entry module and waits for the crawl before tests
   mount the app.
4. `239695c` — all seven pinned actions moved off the deprecated Node 20
   runtime to current SHAs.
5. `3d83618` — eight pre-existing clippy lints fixed, and the turn-check
   exclusion test aligned with the current lease semantics.
6. `6702a78` — the technical assessment document.
7. `0a23f9b` — `LocalWorkspace.tsx` split from 10,273 to 6,359 lines. Twelve
   components moved to their own modules plus `workspacePanelShared`. The
   public re-exports (`StateDot`, `suggestedJiraIssueKeyForReview`) stay, so
   no external import changed.
8. `3228d72` — the four latent `mvp_flow` failures fixed: session observer
   isolation (new constructor with an explicit sessions root), two stale
   interface-copy tests aligned, a fake `graphify` for the graph test, and
   the desktop updater contract aligned with the value `f59ca9a` already
   set. Also aligns the self-hosting browser spec with the current
   interface, and makes two workers the vitest default.
9. `94e8ea4` — the lease-visibility retry in the restart recovery test.
10. `be9e228` — self-host evidence collects the check logs.
11. `cc6b020` — the discovered cargo check requests 25 minutes. The
    browser flow waits up to 30 minutes.
12. `18c705d` — check logs are kept as sanitized text.
13. `022843f` — the assessment records the remaining self-hosting defect.

## Initial validation before the review

| Check | Result |
|---|---|
| Product-polish Playwright suite | 23 of 23 passed |
| Desktop WebKit fixture audit, two window sizes | 14 passed, 2 skipped |
| React behavior suite, two workers | 2007 of 2007 passed |
| Rust workspace tests, toolchain 1.95 | all green |
| Clippy, all targets, all features, warnings denied | clean |
| Root Node contracts | 495 of 495 passed |
| Continuous selftest contract | 28 of 28 passed |
| Self-hosting browser flow | Failed during the Rust check. See finding 3. |
| macOS QA app at its 1120x720 minimum window | drawer verified flush through the accessibility tree |

The two skipped WebKit tests need a running `wtsd` with real desktop data:
start `wtsd` with `WTS_WORKSPACE_ROOT_ID=local-default`, then run
`WTS_REAL_URL=http://127.0.0.1:18990 npm --prefix ui run test:desktop-webkit -- real-desktop-scroll-audit`.

## Review feedback for OpenCode

Review of `68a6703` on 26 December 2026. All 28 tests in
`node --test scripts/continuous-selftest.test.mjs` passed during review.
The existing redaction test does not cover plain text logs.

### 1. Prevent credential exposure in uploaded evidence

`scripts/collect-selfhost-evidence.mjs` copied both of these synthetic
lines unchanged from `.wts/logs/test.log` into the output artifact.

```text
Authorization: Bearer synthetic-test-only
API_KEY=synthetic-test-only
```

The nightly workflow uploads this directory on failure. The review used
fake values. It found no evidence of an actual credential disclosure.

- Add a failing regression test in `scripts/continuous-selftest.test.mjs`.
  Write the two lines above and a harmless error to a fixture log. Run the
  collector and check every output file, including the manifest.
- Keep raw logs local. Export only approved diagnostic fields or omit
  unsafe log content. Verify that no synthetic secret survives and that
  the artifact still identifies the failed check.

### 2. Align the configured and effective Rust check timeouts

`crates/wts-app/src/service.rs` requests 25 minutes for the discovered
Cargo check. `crates/wts-app/src/verification.rs` applies a 15-minute
maximum with `.min(MAX_VERIFICATION_TIMEOUT)`. The effective limit is
15 minutes. The browser wait of 30 minutes cannot extend it.

- Choose one documented budget for the discovered check. Preserve the
  separate limit for agent-proposed checks in `evidence.rs`.
- Test the effective timeout at the executor boundary without a long
  sleep. Check that the nightly job has time for setup, the browser
  suites, verification, and artifact upload.

### 3. Diagnose the runtime startup failure before changing port ownership

The saved `07-repo-1-cargo-test.log` under `ui/test-results/selfhost-evidence/`
shows that `runtime::tests::occupied_preferred_port_is_skipped` failed
with `StartupExited("api")`. The check failed after about 132 seconds.
The log does not show why the child exited.

`crates/wts-app/src/runtime.rs` dropped the listener before it started the
child, so another process could take the port in that interval. The
assessment carried this as a hypothesis until the bind error was captured.

- Capture the child exit status and bind error locally before the temporary
  workspace is removed. Check `.wts/runtime-logs/api.stderr.log`.
- If the error is `AddrInUse`, reproduce it with a controlled competing
  listener. Test the fix with services that bind their own `WTS_PORT`.
  An inherited listener requires explicit support from the child.
- Verify that WTS skips the occupied port and releases its own resources
  after a failed start. Preserve the original startup deadline.

## Review results (2026-12-26)

All three findings are resolved on this branch.

### Finding 1 — resolved

The first redactor missed prefixed assignments, JSON in plain text logs,
and credentials in filenames. The regression test reproduced all three
cases with synthetic values.

The collector now exports fixed diagnostic labels for check and runtime
logs. It keeps known repository test names and uses generic names for
other logs. The same names apply to skipped files in the manifest.
Unknown log messages stay out of the bundle. This change applies only
to log files. Structured evidence uses the existing JSON sanitizer.

The test runs the failure collector and checks every output file. It
also checks that the bundle identifies the Cargo check, the compilation
failure, and the runtime bind error.

### Finding 2 — resolved

The executor now honors the documented budget. `effective_timeout` clamps a
configured timeout to 25 minutes. The discovered cargo check requests 25
minutes and reaches the child process with it. Agent-proposed checks keep
their own 15-minute acceptance cap in `evidence.rs`, so this change cannot
widen them. A unit test checks the boundary without any sleep. The nightly
job timeout grew to 60 minutes: about six minutes of setup and build, seven
for the browser suites, the 25-minute cold-build budget, and artifact upload.

### Finding 3 — resolved

The child's stderr tail now travels with the error. A service that exits
during startup reports its exit status with the last bytes of the child
stderr, so the bind error survives the temporary workspace. The captured
error confirmed the reviewer's suspicion and corrected the mechanism. The
helper child failed with `AddrInUse` when it bound its assigned port, and the
conflict came from parallel stacks in one process reserving adjacent
ephemeral ports, not from an unrelated browser connection.

Two changes fix it. A process-wide claim registry keeps every reserved or
child-owned port out of `reserve_port` until the owner stops, so parallel
stacks never reserve a port that another stack's child is about to bind. A
bounded startup retry (three attempts inside the original startup deadline)
re-reserves a fresh port when a child reports `AddrInUse`, which also covers
external competitors in the reservation-to-bind window.

Tests: `startup_retries_on_a_fresh_port_after_a_bind_collision` (first child
reports the collision, second starts on a fresh port),
`exhausted_bind_retries_surface_the_child_bind_error` (the surfaced error
carries the child's bind error), and
`a_port_claimed_by_a_starting_stack_is_not_reserved_again` (the claim blocks
a second reservation until release). The runtime suite passes 18 of 18
repeatedly.

### Finding 3, second defect — the verification lease handover

With the port race fixed, the self-hosting check still failed. The targeted
verification call right after a full verification returned
`AgentConversationBusy` with no agent activity anywhere. The captured
evidence, which the collector now gathers for every failure, named the
failing test. The probe chain showed: no pending markers, no process
holding the lease file, and the lease flock released about one hundred
milliseconds after the full verification returned. The check children
inherit the operation lease, and a grandchild of the last check was still
exiting when the next verification call raced it for the workspace claim.

The verification runner now drains its own operation lease before it
returns. It waits up to five seconds until every inherited copy of the
lease closed, and only then releases. The next verification call no longer
races a dying child. The full mvp_flow suite passed five consecutive
rounds of 71 tests, which failed about one round in three before.

Three smaller follow-ups in the same area, each found by the next
self-hosting run and fixed the same way:

- The queue fixture's fake agent watchdog gave up after 30 seconds. The
  first fix hung for twenty minutes, so the watchdog now stops at two
  minutes. The orphaned-provider check's host startup wait carries its
  own forty-five-second deadline instead of the shared fifteen.
- The partial-restore and restart-recovery checks poll the retryable
  busy lease instead of asserting instant availability.
- The browser flow polls the persisted trusted verification result
  instead of matching one of several identical Passed labels in the
  plan.

With all of this on the branch, the self-hosting browser flow passed
end to end: workspace creation, the full cargo check inside the isolated
worktree (exit zero in about six minutes), both npm checks, the agent
report promotion, and the targeted rerun.

## Environment notes for this machine

- Rust: CI pins 1.95.0. The local 1.95.0 toolchain cannot compile proc-macro
  crates in release, so build the macOS QA app with the stable toolchain:
  `export PATH="$HOME/.rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH"`.
  Run tests and clippy with the 1.95.0 toolchain to match CI. Plain `cargo`
  is not on the default shell PATH here. Every gate script that spawns
  cargo needs the export.
- The macOS app enforces a 1120x720 minimum window. Narrower layout work is
  verified through the WebKit fixture audit, not by resizing the real app.
- `scripts/install-macos-app.mjs` installs to `/Applications/WTS.app`. A
  fresh install starts with an empty registry, which is enough to check the
  agent feedback drawer through the accessibility tree.
- The local Codex session history is 1.8 GB. Any test that scans it must
  point the observer at a fixture directory first. The mvp_flow fixture
  already does this through the new constructor.

## Local verification on 28 December

All 29 continuous self-test contracts passed. The production UI build
passed with a chunk size warning. In the existing Rust test binary,
16 tests passed and one Go integration test was ignored. The sandbox
denied the loopback bind in 12 runtime tests. The browser tests also
require a listener, so the two repeat runs remain open.

## Before merge

1. Check the Linux and macOS results on the latest PR commit. Confirm
   that the cancellation and partial startup tests pass. If SonarQube is
   configured, check the scan result.
2. Run `npm --prefix ui run test:e2e:selfhost` twice in succession.
   Investigate any failure and retain the sanitized evidence.
3. Run the real-workspace WebKit audit against a local `wtsd`.
   Check the restored tab, repository, board filter and scroll position
   after a restart.
