# Handoff — stabilization branch `fix/wts-stabilization`

- **Date:** 2026-12-26
- **Status:** The branch is local. Resolve the three review findings below
  before merge. Start with the log collector.
- **Full context:** read `docs/product-direction-assessment.md` alongside this
  handoff. It records the initial findings, the validation evidence, and the
  product feasibility table.

## What is on the branch

Thirteen commits, in order:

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

## Validation state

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

`crates/wts-app/src/runtime.rs` drops the listener before it starts the
child. Another process could acquire the port in that interval. Treat
the port collision in the assessment as a hypothesis until confirmed.

- Capture the child exit status and bind error locally before the temporary
  workspace is removed. Check `.wts/runtime-logs/api.stderr.log`.
- If the error is `AddrInUse`, reproduce it with a controlled competing
  listener. Test the fix with services that bind their own `WTS_PORT`.
  An inherited listener requires explicit support from the child.
- Verify that WTS skips the occupied port and releases its own resources
  after a failed start. Preserve the original startup deadline.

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

## Suggested next steps, in order

1. Resolve findings 1 through 3. Record the tests and results here.
2. Run the CI harness and the affected Rust tests. Run
   `npm --prefix ui run test:e2e:selfhost` twice in succession. Investigate
   any failure and retain the sanitized evidence.
3. After approval, push the branch and open a pull request. Verify the PR
   gate and run WTS on WTS on the branch before merge.
4. Run the real-workspace WebKit audit against a local `wtsd` (command
   above).
5. Start the P0 product work with the assessment as the plan: persist the
   open tab, filter, and scroll offset per workspace, and restore them in
   `workspaceFromView`.
