import type { RepositoryCatalog } from "../../lib/wtsClient";
import type { Workspace } from "./workspaceTypes";
import type { WorkspaceActionState } from "./workspacePanelShared";
import type { WorkspaceMaterialization } from "../../lib/wtsClient";
import type { WorkspacePreflight } from "../../lib/wtsClient";
import { BaseReferenceRecovery } from "./BaseReferenceRecovery";
import { Button } from "react-aria-components";
import { Glyph } from "./Glyph";
import { NATIVE_PREVIEW_READ_ONLY_MESSAGE } from "../../lib/nativePreview";
import { RecoveryCopyButton } from "./RecoveryCopyButton";
import { nativePreviewAllowsCommand } from "../../lib/nativePreview";
import styles from "./LocalWorkspace.module.css";

export function WorkspaceProvisionPanel({
  workspace,
  state,
  commandBusy,
  preflight,
  materialization,
  repositoryCatalog,
  error,
  errorCode,
  driftDetected,
  onReview,
  onFetchBranches,
  onReviseBase,
  onCreateRevisedCopy,
  onReconcile,
  onMaterialize,
  onReviewRemainingFiles,
  onRecoverSetup,
}: {
  workspace: Workspace;
  state: WorkspaceActionState;
  commandBusy: boolean;
  preflight: WorkspacePreflight | null;
  materialization: WorkspaceMaterialization | null;
  repositoryCatalog: RepositoryCatalog | null;
  error: string;
  errorCode: string;
  driftDetected: boolean;
  onReview: () => void;
  onFetchBranches: (repositoryId: string) => void;
  onReviseBase: (repositoryId: string, baseRef: string) => void;
  onCreateRevisedCopy: () => void;
  onReconcile: () => void;
  onMaterialize: () => void;
  onReviewRemainingFiles: () => void;
  onRecoverSetup: () => void;
}) {
  const isCheckingRecordedMaterialization =
    !materialization &&
    state === "checking" &&
    workspace.lifecycleState === "materialized";

  if (materialization) {
    return (
      <section
        aria-label="Workspace facts"
        className={styles.workspaceReadyBar}
        data-ui="workspace-overview.facts"
        data-ui-label="Workspace facts"
      >
        <div className={styles.workspaceReadyIcon}>
          <Glyph name="branch" size={16} />
        </div>
        <dl className={styles.workspaceReadyFacts}>
          <div>
            <dt>Branch</dt>
            <dd>
              <code>{materialization.branchName}</code>
            </dd>
          </div>
          <div>
            <dt>Repositories</dt>
            <dd>{workspace.repos} resolved</dd>
          </div>
          <div>
            <dt>Worktrees</dt>
            <dd>{materialization.worktrees.length} created</dd>
          </div>
          <div>
            <dt>Graph</dt>
            <dd>
              {materialization.graph.status === "ready"
                ? "Index available"
                : "Not indexed"}
            </dd>
          </div>
        </dl>
      </section>
    );
  }

  if (isCheckingRecordedMaterialization) {
    return (
      <div
        className={styles.workbenchSkeleton}
        aria-label="Loading workspace details"
        role="status"
        aria-busy="true"
        data-testid="workbench-skeleton"
      >
        <div className={`${styles.skeletonLine} ${styles.skeletonLineShort}`} />
        <div className={`${styles.skeletonLine} ${styles.skeletonLineLong}`} />
        <div className={`${styles.skeletonLine} ${styles.skeletonLineMedium}`} />
      </div>
    );
  }

  const busy = commandBusy || state === "checking" || state === "materializing";
  const setupRecovery = preflight?.setupRecovery;
  const creationReady = preflight?.ready && !setupRecovery;
  const blocked = preflight && (!preflight.ready || Boolean(setupRecovery));
  const recoveryReadOnly = !nativePreviewAllowsCommand("recover_workspace_setup");
  const cleanupIncomplete = Boolean(error) && (
    errorCode === "generated_workspace_cleanup_incomplete" ||
    errorCode === "materialization_cleanup_incomplete"
  );
  const workspacePathConflict = blocked && preflight.blockers.some((blocker) =>
    blocker.code === "targetConflict" && !blocker.repositoryId && !blocker.repositoryLabel,
  );
  return (
    <section
      className={styles.provisionCard}
      data-ui="workspace-overview.setup"
      data-ui-label="Workspace setup"
      data-state={blocked || error ? "attention" : "pending"}
    >
      <div className={styles.provisionCardIcon}>
        <Glyph
          name={blocked || error ? "warning" : busy ? "refresh" : "branch"}
          size={19}
        />
      </div>
      <div className={styles.provisionCardCopy}>
        <small>
          {driftDetected
            ? "WORKSPACE CHANGES DETECTED"
            : "CREATE LOCAL WORKSPACE"}
        </small>
        <h2>
          {driftDetected
            ? "Register the current Git state"
            : setupRecovery
              ? "Review the files from the failed setup"
              : cleanupIncomplete
              ? "Inspect the remaining workspace files"
              : state === "checking"
                ? "Checking the exact Git effects"
                : state === "materializing"
                  ? `Creating ${workspace.key}`
                  : blocked
                    ? "Resolve the blockers before creating worktrees"
                    : creationReady
                      ? "Review complete · ready to create"
                      : "Turn this saved plan into isolated worktrees"}
        </h2>
        <p>
          {driftDetected
            ? "Re-reads the managed worktrees, registers their current branches, HEAD commits, origins, and upstreams, then rebuilds the workspace graph."
            : setupRecovery
              ? "Your saved plan is kept. Review the paths below before you clean setup files."
              : cleanupIncomplete
              ? "Could not finish cleanup. Inspect the preserved files before you review setup again."
              : state === "checking"
                ? "Resolving local repositories, base commits, branch names, and target paths."
                : state === "materializing"
                  ? "Creating the worktrees transactionally and writing the VS Code workspace."
                  : creationReady
                    ? "Review these exact effects. They are checked again before creation."
                    : "Inspects only the configured local repository catalog. Preflight does not write to Git."}
        </p>
        {error && (
          <div className={styles.provisionError} role="alert">
            <Glyph name="warning" size={14} />
            {error}
          </div>
        )}
        {!setupRecovery && (cleanupIncomplete || workspacePathConflict) && (
          <div className={styles.branchRecovery}>
            <button className={styles.baseRecoveryAction} disabled={busy} onClick={onReviewRemainingFiles} type="button">
              Review remaining files
              <Glyph name="arrow" size={11} />
            </button>
            <RecoveryCopyButton label="Copy setup path" text={preflight?.workspaceDisplayPath ?? workspace.path} disabled={busy} />
            <small>Checks the remaining paths and shows recovery steps. This check does not remove files.</small>
          </div>
        )}
        {setupRecovery && (
          <section className={styles.branchRecovery} aria-label="Setup file recovery" data-ui="workspace-overview.setup-recovery" data-ui-label="Setup file recovery">
            <p>Removes only unchanged files from the failed setup and its unchanged worktrees and branches.</p>
            <p>Changed files, ignored files, and new commits stay. Inspect the paths that block cleanup.</p>
            {setupRecovery.blockers.length > 0 && (
              <ul className={styles.blockerList} aria-label="Setup cleanup blockers">
                {setupRecovery.blockers.map((blocker, index) => <li key={`${index}-${blocker}`}>{blocker}</li>)}
              </ul>
            )}
            {recoveryReadOnly && <p role="status">{NATIVE_PREVIEW_READ_ONLY_MESSAGE}</p>}
            <button className={styles.baseRecoveryAction} disabled={busy || !setupRecovery.ready || setupRecovery.blockers.length > 0 || recoveryReadOnly} onClick={onRecoverSetup} type="button">
              Clean setup files
            </button>
            <small>After cleanup, a fresh setup review opens. Select Create workspace only after you review it.</small>
            {setupRecovery.paths.length > 0 && (
              <details>
                <summary>Review {setupRecovery.paths.length} setup path{setupRecovery.paths.length === 1 ? "" : "s"}</summary>
              <ul className={styles.blockerList} aria-label="Setup recovery paths">
                {setupRecovery.paths.map((path) => (
                  <li key={path}>
                    <div className={`${styles.blockerCopy} ${styles.removalRecoveryActions}`}>
                      <code>{path}</code>
                      <RecoveryCopyButton label={`Copy path ${path}`} text={path}>Copy path</RecoveryCopyButton>
                    </div>
                  </li>
                ))}
              </ul>
              </details>
            )}
          </section>
        )}
        {driftDetected && (
          <div className={styles.branchRecovery}>
            <p>
              Repository contents are user-owned. The workspace root,
              generated files, and repository identities protected while
              accepting normal Git evolution.
            </p>
            <button
              className={styles.baseRecoveryAction}
              disabled={busy}
              onClick={onReconcile}
              type="button"
            >
              Register changes &amp; re-index
              <Glyph name="refresh" size={11} />
            </button>
            <small>
              This does not reset, checkout, fetch, pull, or modify repository
              content.
            </small>
          </div>
        )}
        {blocked && (
          <ul className={styles.blockerList}>
            {preflight.blockers.map((blocker, index) => (
              <li key={`${blocker.code}-${index}`}>
                <Glyph name="warning" size={13} />
                <div className={styles.blockerCopy}>
                  <b>{blocker.repositoryLabel ?? "Workspace"}</b>
                  {blocker.message}
                  {blocker.code === "baseReferenceUnavailable" &&
                    blocker.repositoryId && (
                      <BaseReferenceRecovery
                        busy={busy}
                        onFetchBranches={() =>
                          onFetchBranches(blocker.repositoryId!)
                        }
                        onReviseBase={(baseRef) =>
                          onReviseBase(blocker.repositoryId!, baseRef)
                        }
                        repository={repositoryCatalog?.repositories.find(
                          (repository) =>
                            repository.id === blocker.repositoryId,
                        )}
                        requestedBaseRef={blocker.requestedBaseRef}
                      />
                    )}
                  {blocker.code === "branchConflict" && (
                    <div className={styles.branchRecovery}>
                      <p>
                        Existing branch <code>{preflight.branchName}</code>{" "}
                        stays unchanged.
                      </p>
                      <button
                        className={styles.baseRecoveryAction}
                        disabled={busy}
                        onClick={onCreateRevisedCopy}
                        type="button"
                      >
                        Create with a new branch
                        <Glyph name="arrow" size={11} />
                      </button>
                      <small>
                        Prefills a separate plan with the same
                        repositories and bases. Saving it allocates a new
                        workspace branch.
                      </small>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {creationReady && (
          <div
            className={styles.effectTable}
            role="table"
            aria-label="Workspace creation effects"
          >
            <div role="row">
              <span role="columnheader">Repository</span>
              <span role="columnheader">Base commit</span>
              <span role="columnheader">Worktree</span>
            </div>
            {preflight.repositories.map((repository) => (
              <div role="row" key={repository.repositoryId}>
                <b role="cell">{repository.label}</b>
                <code role="cell">
                  {repository.resolvedBaseRef} ·{" "}
                  {repository.baseCommitOid.slice(0, 8)}
                </code>
                <code role="cell">{repository.targetDisplayPath}</code>
              </div>
            ))}
          </div>
        )}
      </div>
      <Button
        className={
          creationReady ? styles.primaryButton : styles.secondaryButton
        }
        onPress={creationReady ? onMaterialize : onReview}
        isDisabled={busy}
      >
        {busy && <Glyph name="refresh" size={14} />}
        {state === "checking"
          ? "Checking…"
          : state === "materializing"
            ? "Creating…"
            : creationReady
              ? "Create workspace"
              : blocked
                ? "Check again"
                : "Review setup"}
      </Button>
    </section>
  );
}
