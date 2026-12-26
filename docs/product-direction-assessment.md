# Technical assessment — stabilization and next steps

- **Status:** Draft for review
- **Date:** 2026-12-26
- **Scope:** Pipeline stabilization findings, validation results, engineering
  maintainability plan, and a feasibility read on the proposed product
  priorities. This assessment covers facts and plans. It does not by itself
  authorize new product work.

## 1. Pipeline stabilization

### What failed, and why

The nightly WTS on WTS workflow failed on every scheduled run from December 6
to December 17. Three of 23 product-polish browser tests failed. The
investigation found three separate root causes:

| Failure | Root cause | Fix |
|---|---|---|
| Base branch dropdown visibility ratio | Whole-pixel scroll rounding left one subpixel row of the last option outside the menu. | The test now allows one CSS pixel at the menu edge and asserts the option height is real. |
| Narrow keyboard navigation | The test assumed planning file buttons sit in one row, but they stack in a column at 375px. | The test now checks pairwise rectangle overlap, which is orientation-independent. |
| Narrow MR review reachability | Two stacked defects. The unread-comment fixture produced zero unread comments under the newer read-tracking logic, and the agent feedback drawer measured one pixel wider than the viewport, pinned to the right edge. | The fixture now models comments after Sam's reply so three count as unread, and the drawer uses border-box sizing. |

The drawer defect is a product defect, not a test defect. At 375px the drawer
sat at x = -1, so its left border was invisible to users. The existing
reachability assertion covers the fix.

### A fourth defect found during local validation

Local validation of the cherry-picked commit exposed a fourth, intermittent
failure mode that CI had not yet attributed: mounts of the full app through
the browser fixtures could stall for whole seconds, and 5-second visibility
assertions failed as a result. The root cause is in Vite 7's development
server. When a transform discovers a new dependency, the server starts a
dependency crawl and holds module and optimized-dependency requests until the
crawl ends. The first app mount triggered the crawl, and any lazy chunk that
first loaded mid-suite (diffs, tiptap, mermaid, d3) started a new one.

Each browser fixture now warms its entry module and waits for the crawl to
finish (`waitForRequestsIdle`) before any test mounts the app, and the
product-polish fixture pre-declares every runtime dependency so lazy chunks
start no new crawls. With the warmup in place, the first mount renders the
workspace in about 1.5 seconds instead of 6 to 7 seconds.

### Validation results

| Check | Result |
|---|---|
| Product-polish Playwright suite (23 tests) | 23 passed |
| Desktop WebKit layout checks (fixture audit, two window sizes) | 14 passed, 2 skipped |
| React behavior suite, two workers | 2007 of 2007 passed with no timeouts. Two workers are now the default in the vitest config and the fast gate. |
| Rust workspace tests, toolchain 1.95 | All suites pass. |
| Clippy, all targets, all features, `-D warnings` | Passes after eight pre-existing lint fixes. |
| Self-hosting suite | The browser flow reaches real workspace creation, agent-report promotion, and check execution. The promoted and discovered `npm test --silent` checks pass. The discovered `cargo test --quiet` check still fails intermittently inside the isolated worktree. See the self-hosting section. |

The self-hosting flow surfaced one remaining product defect. The runtime
supervisor reserves the service port, then hands the port to the child
process through `WTS_PORT` and starts it. Between the supervisor closing its
reservation and the child binding the port, the kernel can assign the port as
an ephemeral source port for another loopback connection. The self-hosting
flow runs a live server, a browser, and parallel npm checks, so loopback
traffic is heavy and the race is reproducible: the check log ends with
`StartupExited("api")`, the helper's bind failing. A durable fix hands the
reservation to the child (descriptor inheritance or a bound-then-handover
protocol) so the reserved port cannot be lost between owner processes. This
needs its own focused change in `crates/wts-app/src/runtime.rs`.

The two skipped WebKit tests are the real-workspace scroll audit. They need a
running `wtsd` against real desktop data. They are skipped, not failing.

### Rust test findings

The local Rust run surfaced findings that predate this branch. All reproduced
on `main` in a separate clean clone, so they were environment or stale-test
findings, not regressions from this work. This branch resolves them:

1. `agent_turn_checks::saved_check_changes_at_the_same_revision_do_not_dispatch_after_lock_wait`
   encoded older semantics. A workspace verification run holds the workspace
   operation lease for its whole run, so an agent turn check requested in
   parallel now returns `AgentConversationBusy` before it records anything.
   This matches the exclusion the sibling test asserts in the other direction.
   The test now asserts the current trusted boundary: busy, no recorded run,
   and no second check dispatch. The protected invariant is unchanged.
2. Four `mvp_flow` tests failed. Their causes and fixes:
   - `managed_agent_process_drives_the_persisted_session_lifecycle` polled
     `list_agent_sessions(None)`, which rescans the host Codex sessions on
     every call. On a host with 1.8 GB of Codex session history each poll took
     hundreds of milliseconds, so the poller missed the short `Running` window
     of a fast fake agent. The service constructor gained an explicit sessions
     root (`open_with_repository_roots_launcher_adapter_and_sessions_root`),
     and the fixture points it inside its sandbox. A product follow-up
     remains: session observation should cache or bound its host scan instead
     of rescanning on every read.
   - `preflight_branch_conflict_exposes_a_non_destructive_recovery` asserted
     older interface copy. The test now matches the current blocker message,
     and the message's stray lowercase sentence start is fixed.
   - `manual_removal_blocks_file_changes_ignored_files_and_unknown_root_entries`
     predated the destructive-removal assertion path. It now asserts both
     sides: without the assertion the removal stays blocked and files
     survive, and with it the removal completes and removes the root.
   - `records_and_validates_an_existing_workspace_graph` needs a `graphify`
     executable. It now installs the same no-op fake CLI its sibling tests
     use, so the index flow runs inside the fixture instead of requiring a
     host tool.

Clippy with Rust 1.95 flagged eight pre-existing lints in `wts-app` and
`wts-server` (collapsible `if let`s, `sort_by_key`, a dead `#[cfg(test)]`
helper, and one `too_many_arguments`). All are fixed mechanically, matching
the existing `#[allow(clippy::too_many_arguments)]` pattern in `wts-store`.

## 2. Scheduled workflows

GitHub shows both scheduled workflows as `disabled_inactivity`. GitHub disables
scheduled workflows in a repository with 60 days of default-branch inactivity.
The performance workflow also failed once (December 12) because the hosted
macOS runner was not acquired within the queue limit. That failure was
infrastructure, not the profiling matrix. The same matrix passed on December 5
and December 19.

Both workflows can be re-enabled with the workflow API once this branch lands.
The nightly's step isolation (each browser suite and the self-host step run
independently after the build, each with separate artifact output) keeps one
failing suite from hiding the state of the others.

## 3. GitHub Actions dependencies

Every pinned action still targeted the deprecated Node 20 runtime. Runners
warned on every scheduled run. This branch moves each pin to the current major
and a fresh SHA: checkout v7.0.1, setup-node v7.2.0, upload-artifact v7.0.2,
rust-cache v2.9.3, sonarqube-scan-action v9.0.0, action-gh-release v3.1.1, and
a current rust-toolchain master snapshot.

## 4. Engineering maintainability

### LocalWorkspace.tsx

`LocalWorkspace.tsx` is 10,273 lines. The file contains the board, the
workbench shell, and twelve panel components in one module. The main
`LocalWorkspace` component starts at line 4818, so the pre-main half is mostly
self-contained components with known dependencies. The breakdown plan:

1. Extract leaf components first: `StateDot`,
   `WorkspaceCreationTaskCard`, `WorkspaceActionsMenu`,
   `PreparedVerificationBrief`. Keep the existing re-exports
   (`StateDot`, `agentProviderLabels`, `WorkspaceAgentSnapshot`) because
   `WorkspaceCard.tsx` and `WorkspaceBoardDnd.tsx` import them.
2. Extract the dialog cluster: `AddWorkspaceRepositoryDialog`,
   `RepositoryAlignmentDialog`, `BaseReferenceRecovery`,
   `WorkspaceProvisionPanel`.
3. Extract `DraftOverviewPanel` with `suggestedJiraIssueKeyForReview`
   re-exported for its contract test.
4. Extract `AgentWorkspacePanel` and `WorkspaceCliPanel` with their label
   helpers. Both are currently unreachable from the render tree. Keep them
   intact and flag them, or delete them in a separate review.
5. Move the four helpers shared between the shell and the panels
   (`providerFromView`, `preferredAgentProvider`,
   `preferredTerminalProvider`, `terminalNames`) into one module.
6. The main component remains the largest unit. A second pass can extract the
   history-navigation, command-palette, and board-drag concerns as hooks.

`LocalWorkspace.module.css` is shared by design. Extracted components keep
importing it, which matches the existing pattern for `WorkspaceCard`,
`CommandPalette`, and `ToastStack`.

### Browser fixture consolidation

The three fixture servers (`productPolish`, `agentFeedback`,
`planningDocuments`) repeat the same isolated-Vite-server pattern with
per-suite entry modules. After this branch they share the warmup pattern. A
follow-up can move the server bootstrap into one helper with the entry module
as a parameter. The fixture data lives in one module already. No duplication
was found there.

### Production bundles

The built `ui/dist` is 17MB across 355 files. The eager payload is about
800KB of JavaScript plus 400KB of CSS. The bulk is lazy: `vendor-mermaid`
(3.1MB) is a dynamic import in `PlanningDocumentsPanel`, and the ~340 language
grammar chunks load only when syntax highlighting asks for them. The eager
chunks deserve a `manualChunks` pass to separate the React vendor and to
confirm the two `index-*.js` chunks split at the variants boundary. This is a
This is a P3 optimization. Nothing blocks on it.

### Legacy Next.js surface

The root package still carries `next dev`, `next build`, and `next start`.
No gate runs them. The self-host server is `cargo run -p wts-server`, and the
desktop host serves the compiled Vite interface. The root `src/lib` tree is
still under active contract tests in the fast gate, but `src/app` (App Router
pages and API routes) has no consumer in CI. Per decision 0001, removal
requires an explicit decision and migration review: confirm no external
consumer starts `next start`, then propose a deletion review as its own PR.

### CI failure diagnosability

The nightly now runs four independent steps after the build, each writing to
its own artifact path (`artifacts/browser/<suite>`,
`artifacts/selfhost-evidence`), and the upload step collects all of them. The
GitLab runner script now flushes its artifact and propagates failures from
both sides of the pipeline. A contract test in `continuous-selftest.test.mjs`
locks this behavior in.

## 5. Product direction feasibility

The proposed order is P0 workspace restoration, P1 local PR runs and parallel
implementation comparison, P2 contextual agent feedback and workspace
resource management. Feasibility against the current architecture:

| Priority | Feature | Assessment |
|---|---|---|
| P0 | Reliable workspace restoration | The pieces exist: `WorkspaceMemoryCache` already caches navigation and scroll positions per client, lanes persist in `localStorage`, and `workspaceFromView` rebuilds the board from the registry. The gap is durability: caches are in-memory only, so a host restart loses them. Persist the per-workspace tab, filter, and scroll state in the workspace record (Rust store) or a bounded local store, and restore it in `workspaceFromView`. Smallest scope that delivers the promise: restore the open tab and scroll offset per workspace. |
| P1 | Run any PR locally | Preflight, materialization, and worktree creation already accept pinned commit OIDs and run transactionally in `wts-git`. A PR URL resolves to a commit OID through the forge adapter. The risk is trust: a PR head is an arbitrary fetch, so the flow must fetch into a sandboxed ref namespace and reuse the existing effect-digest path. Medium effort, fits the trust model. |
| P1 | Parallel implementation comparison | The board already places multiple workspaces, and the runtime analyzer can verify two candidate plans side by side. The hard part is behavioral comparison. It needs the verification runner to execute the same plan against two workspaces and diff outcomes. This is medium-high effort. Schedule it after P0. |
| P2 | Contextual agent feedback | The agent feedback drawer already accepts a selection origin (`resolveFeedbackSelectionOrigin`, `uiRegionSelection`). Extending it to arbitrary regions of a running app is incremental. |
| P2 | Workspace resource management | Worktree and disk detection are pure reads over the registry. Port and process detection needs a bounded Rust command (`lsof`-class query scoped to worktree PIDs recorded at materialization). It fits the trust model and is low risk. |

Recommended sequencing: land stabilization first, then P0, then the two P1
items. P2 items can interleave with P1 without architectural conflict.
