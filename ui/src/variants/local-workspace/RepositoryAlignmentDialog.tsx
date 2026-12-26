import * as Dialog from "@radix-ui/react-dialog";
import type { WorkspaceRepositoryAlignmentPreflight } from "../../lib/wtsClient";
import { Button } from "react-aria-components";
import { Checkbox } from "react-aria-components";
import { Glyph } from "./Glyph";
import { useEffect } from "react";
import { useState } from "react";
import styles from "./LocalWorkspace.module.css";

export function RepositoryAlignmentDialog({
  open,
  onOpenChange,
  preflight,
  state,
  error,
  onRetry,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preflight: WorkspaceRepositoryAlignmentPreflight | null;
  state: "loading" | "ready" | "aligning" | "error";
  error: string;
  onRetry: () => void;
  onConfirm: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    setConfirmed(false);
  }, [preflight?.effectDigest, open]);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && state === "aligning") return;
        onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.dialogOverlay} />
        <Dialog.Content
          aria-describedby="repository-alignment-description"
          className={`${styles.portalSurface} ${styles.removalDialog}`}
          data-ui="repository-alignment.dialog"
          data-ui-label="Repository alignment dialog"
        >
          <header className={styles.removalHeader}>
            <span className={styles.removalIcon}>
              <Glyph name="branch" size={18} />
            </span>
            <div>
              <span className={styles.dialogEyebrow}>HISTORY CHANGE</span>
              <Dialog.Title>
                {preflight
                  ? `Align ${preflight.repositoryLabel} with ${preflight.remoteFullRef.replace("refs/remotes/", "")}?`
                  : "Review repository alignment"}
              </Dialog.Title>
              <Dialog.Description id="repository-alignment-description">
                The tracking branch no longer contains the workspace commit.
                Cannot use a fast-forward update.
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close alignment dialog"
              className={styles.iconButton}
              disabled={state === "aligning"}
            >
              <Glyph name="close" size={15} />
            </Dialog.Close>
          </header>
          <div className={styles.removalBody}>
            {state === "loading" && (
              <div className={styles.removalLoading} role="status">
                <Glyph name="refresh" size={18} />
                <span>
                  <b>Checking upstream history</b>
                  <small>Fetching and comparing the trusted commits…</small>
                </span>
              </div>
            )}
            {state === "aligning" && (
              <div className={styles.removalProgress} role="status">
                <Glyph name="refresh" size={16} />
                <span>
                  <b>Preserving the old commit and aligning the worktree</b>
                  <small>The graph rebuilds after Git changes.</small>
                </span>
              </div>
            )}
            {preflight && (
              <>
                <div className={styles.removalWorktrees}>
                  <h3>Reviewed Git effect</h3>
                  <div>
                    <span><b>Current worktree</b></span>
                    <code>{preflight.currentCommitOid}</code>
                  </div>
                  <div>
                    <span><b>Tracking branch</b></span>
                    <code>{preflight.targetCommitOid}</code>
                    <small>{preflight.remoteFullRef}</small>
                  </div>
                  <div>
                    <span><b>Backup reference</b></span>
                    <code>{preflight.backupFullRef}</code>
                  </div>
                </div>
                <Checkbox
                  className={styles.confirmationCheck}
                  isSelected={confirmed}
                  onChange={setConfirmed}
                >
                  <span className={styles.confirmationIndicator}>
                    <Glyph name="check" size={12} />
                  </span>
                  <span>
                    <b>I understand that the worktree commit will change</b>
                    <small>The backup reference keeps the current commit.</small>
                  </span>
                </Checkbox>
              </>
            )}
            {error && (
              <p className={styles.removalError} role="alert">
                <Glyph name="warning" size={14} />
                {error}
              </p>
            )}
          </div>
          <footer className={styles.removalFooter}>
            <span>Changes only this clean managed worktree.</span>
            <div>
              {state === "error" && (
                <Button className={styles.secondaryButton} onPress={onRetry}>
                  <Glyph name="refresh" size={14} />
                  Check again
                </Button>
              )}
              <Dialog.Close
                className={styles.secondaryButton}
                disabled={state === "aligning"}
              >
                Cancel
              </Dialog.Close>
              <Button
                className={styles.dangerButton}
                isDisabled={!preflight || !confirmed || state !== "ready"}
                onPress={onConfirm}
              >
                {state === "aligning" ? "Aligning…" : "Align and rebuild graph"}
              </Button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
