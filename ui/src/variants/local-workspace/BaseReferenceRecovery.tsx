import type { RepositorySummary } from "../../lib/wtsClient";
import type { Workspace } from "./workspaceTypes";
import { Button } from "react-aria-components";
import { Glyph } from "./Glyph";
import { InfoTooltip } from "./InfoTooltip";
import { SelectMenu } from "../../components/SelectMenu";
import { baseBranchValue } from "../../lib/branchOrder";
import { useEffect } from "react";
import { useMemo } from "react";
import { useState } from "react";
import styles from "./LocalWorkspace.module.css";

export function BaseReferenceRecovery({
  repository,
  requestedBaseRef,
  busy,
  onFetchBranches,
  onReviseBase,
}: {
  repository: RepositorySummary | undefined;
  requestedBaseRef: string | undefined;
  busy: boolean;
  onFetchBranches: () => void;
  onReviseBase: (baseRef: string) => void;
}) {
  const branches = useMemo(
    () => {
      const available = repository?.availableBranches ?? [];
      return available
        .map((branch) => ({ ...branch, value: baseBranchValue(branch, available) }))
        .filter((branch) => branch.value !== requestedBaseRef)
        .sort(
          (left, right) =>
            Number(right.remote) - Number(left.remote) ||
            left.name.localeCompare(right.name),
        );
    },
    [repository, requestedBaseRef],
  );
  const [selectedBaseRef, setSelectedBaseRef] = useState("");

  useEffect(() => {
    if (branches.some((branch) => branch.value === selectedBaseRef)) return;
    setSelectedBaseRef(
      branches.find((branch) => branch.remote)?.value ?? branches[0]?.value ?? "",
    );
  }, [branches, selectedBaseRef]);

  return (
    <div className={styles.baseRecovery}>
      <p>
        <code>{requestedBaseRef ?? "The saved base"}</code> is not on the
        current branch list. Refresh the remote refs, or revise this saved plan
        to a branch that exists.
      </p>
      <div className={styles.baseRecoveryControls}>
        <label>
          <span>Existing base</span>
          <SelectMenu
            aria-label={`Replacement base for ${repository?.label ?? "repository"}`}
            disabled={busy || branches.length === 0}
            onChange={setSelectedBaseRef}
            value={selectedBaseRef}
          >
            {branches.length === 0 ? (
              <option value="">Refresh to discover branches</option>
            ) : (
              branches.map((branch) => (
                <option key={branch.fullRef} value={branch.value}>
                  {branch.name}
                  {branch.remote ? " · origin" : " · local"}
                </option>
              ))
            )}
          </SelectMenu>
        </label>
        <InfoTooltip
          content={
            busy
              ? "Workspace operation in progress"
              : repository?.originUrl
                ? "Fetch current branch heads from origin"
                : "This repository has no configured origin URL"
          }
        >
          <Button
            className={styles.repositoryBaseLink}
            isDisabled={busy || !repository?.originUrl}
            onPress={onFetchBranches}
          >
            <b>Refresh branches</b>
            <Glyph name="refresh" size={11} />
          </Button>
        </InfoTooltip>
        <InfoTooltip
          content={
            busy
              ? "Workspace operation in progress"
              : !selectedBaseRef
                ? "Select an existing base branch to revise saved plan"
                : undefined
          }
        >
          <Button
            className={styles.baseRecoveryAction}
            isDisabled={busy || !selectedBaseRef}
            onPress={() => onReviseBase(selectedBaseRef)}
          >
            Revise saved plan
            <Glyph name="arrow" size={11} />
          </Button>
        </InfoTooltip>
      </div>
      <small>
        The original plan, source checkout, and Git remote stay unchanged. The
        revised plan will still create an isolated worktree during setup.
      </small>
    </div>
  );
}
