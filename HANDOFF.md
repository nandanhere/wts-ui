# Handoff — stabilization branch `fix/wts-stabilization`

- **Date:** 2026-12-26
- **Status:** Ready for review. The branch is local only. Push it and open a
  pull request when you accept the summary below.
- **Full context:** read `docs/product-direction-assessment.md` alongside this
  handoff. It records every root cause, the validation evidence, and the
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
11. `cc6b020` — the discovered cargo check gets a 25-minute budget. The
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
| Self-hosting browser flow | reaches check execution. One defect remains. |
| macOS QA app at its 1120x720 minimum window | drawer verified flush through the accessibility tree |

The two skipped WebKit tests need a running `wtsd` with real desktop data:
start `wtsd` with `WTS_WORKSPACE_ROOT_ID=local-default`, then run
`WTS_REAL_URL=http://127.0.0.1:18990 npm --prefix ui run test:desktop-webkit -- real-desktop-scroll-audit`.

## The one open defect: the runtime port handover race

The self-hosting flow's Rust check fails intermittently with
`StartupExited("api")`. The runtime supervisor reserves a port, then closes
the reservation and starts the child, which binds the port from `WTS_PORT`.
Between the close and the child bind, the kernel can give the port to an
unrelated loopback connection. The self-hosting flow runs a live server, a
browser, and parallel npm checks, so the race reproduces. The evidence log
is in `ui/test-results/selfhost-evidence/`. The fix belongs in
`crates/wts-app/src/runtime.rs`: hand the reservation to the child (for
example by descriptor inheritance, the pattern `adapter.rs` already uses for
process leases), or keep the reservation until the child reports readiness.
Do not fix it by timeout changes. The budget changes already landed.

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

1. Push the branch, open the pull request, and let the PR gate run. It has
   not run since October, so treat its result as the first real signal.
2. After merge, watch the first scheduled nightly run. Both workflows are
   enabled again. The nightly's step isolation means a failing suite no
   longer hides the state of the others.
3. Fix the port handover race in `runtime.rs`, then rerun
   `npm --prefix ui run test:e2e:selfhost` until the Rust check passes twice
   in a row.
4. Run the real-workspace WebKit audit against a local `wtsd` (command
   above).
5. Start the P0 product work with the assessment as the plan: persist the
   open tab, filter, and scroll offset per workspace, and restore them in
   `workspaceFromView`.
