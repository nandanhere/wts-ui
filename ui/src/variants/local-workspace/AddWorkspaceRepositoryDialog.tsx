import * as Dialog from "@radix-ui/react-dialog";
import type { RepositoryCatalog } from "../../lib/wtsClient";
import type { RepositorySummary } from "../../lib/wtsClient";
import type { Workspace } from "./workspaceTypes";
import type { WorkspaceClient } from "../../lib/wtsClient";
import type { WorkspaceRepositoryAdditionPreflight } from "../../lib/wtsClient";
import type { WorkspaceRepositoryAdditionResult } from "../../lib/wtsClient";
import { Button } from "react-aria-components";
import { Glyph } from "./Glyph";
import { Label } from "react-aria-components";
import { SelectMenu } from "../../components/SelectMenu";
import { baseBranchValue } from "../../lib/branchOrder";
import { useEffect } from "react";
import { useMemo } from "react";
import { useState } from "react";
import styles from "./LocalWorkspace.module.css";

function repositoryCatalogIdentity(repository: RepositorySummary): string {
  const origin = repository.originUrl?.trim();
  if (!origin) return repository.checkoutLeaf;
  let path = "";
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(origin)) {
      path = new URL(origin).pathname;
    } else {
      path = origin.match(/^(?:[^@/:\\]+@)?[^/:\\]+:(.+)$/)?.[1] ?? "";
    }
  } catch {
    return repository.checkoutLeaf;
  }
  const project = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  return project.includes("/") ? project : repository.checkoutLeaf;
}

export function AddWorkspaceRepositoryDialog({
  open,
  onOpenChange,
  onComplete,
  client,
  workspace,
  repositoryCatalog,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: (result: WorkspaceRepositoryAdditionResult) => void;
  client: WorkspaceClient;
  workspace: Workspace;
  repositoryCatalog: RepositoryCatalog | null;
}) {
  const [clonedRepositories, setClonedRepositories] = useState<RepositoryCatalog["repositories"]>([]);
  const [remoteUrl, setRemoteUrl] = useState("");
  const [cloning, setCloning] = useState(false);
  const availableRepositories = useMemo(() => {
    const currentIds = new Set(
      workspace.repositoryPlans.flatMap((repository) =>
        repository.repositoryId ? [repository.repositoryId] : [],
      ),
    );
    const currentLabels = new Set(
      workspace.repositoryPlans.map((repository) => repository.label.toLowerCase()),
    );
    const catalog = repositoryCatalog?.repositories ?? [];
    const catalogIds = new Set(catalog.map((repository) => repository.id));
    return [
      ...catalog,
      ...clonedRepositories.filter((repository) => !catalogIds.has(repository.id)),
    ].filter(
      (repository) =>
        !currentIds.has(repository.id) &&
        !currentLabels.has(repository.label.toLowerCase()),
    );
  }, [repositoryCatalog, clonedRepositories, workspace.repositoryPlans]);
  const [repositoryId, setRepositoryId] = useState("");
  const [baseRef, setBaseRef] = useState("");
  const [preflight, setPreflight] =
    useState<WorkspaceRepositoryAdditionPreflight | null>(null);
  const [state, setState] = useState<"idle" | "reviewing" | "ready" | "adding">("idle");
  const [error, setError] = useState("");
  const selectedRepository = availableRepositories.find(
    (repository) => repository.id === repositoryId,
  );

  useEffect(() => {
    if (!open) return;
    setRepositoryId((current) => {
      const kept = availableRepositories.find((repository) => repository.id === current);
      const repository = kept ?? availableRepositories[0];
      if (!kept) setBaseRef(repository?.defaultBranch.name ?? "");
      return repository?.id ?? "";
    });
    setPreflight(null);
    setState("idle");
    setError("");
  }, [open, availableRepositories]);

  useEffect(() => {
    if (!open) {
      setRemoteUrl("");
      setRepositoryId("");
    }
  }, [open]);

  const cloneFromUrl = async () => {
    const url = remoteUrl.trim();
    if (!url || cloning || state !== "idle") return;
    setCloning(true);
    setError("");
    try {
      const result = await client.cloneRepository({ remoteUrl: url });
      const repository = result.repository;
      setClonedRepositories((current) => [
        ...current.filter((item) => item.id !== repository.id),
        repository,
      ]);
      setRepositoryId(repository.id);
      setBaseRef(result.selectedBaseRef ?? repository.defaultBranch.name);
      setRemoteUrl("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not clone this repository.");
    } finally {
      setCloning(false);
    }
  };

  const review = async () => {
    if (!repositoryId || !baseRef || state !== "idle") return;
    setState("reviewing");
    setError("");
    try {
      const result = await client.preflightWorkspaceRepositoryAddition(
        workspace.id,
        repositoryId,
        baseRef,
      );
      if (result.workspaceId !== workspace.id || result.repositoryId !== repositoryId) {
        throw new Error("Received a repository review for another workspace.");
      }
      setPreflight(result);
      setState("ready");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not review this repository.");
      setState("idle");
    }
  };

  const add = async () => {
    if (!preflight || state !== "ready") return;
    setState("adding");
    setError("");
    try {
      const result = await client.addWorkspaceRepository(
        workspace.id,
        preflight.repositoryId,
        preflight.baseRef,
        preflight.effectDigest,
      );
      if (result.workspaceId !== workspace.id) {
        throw new Error("The repository was added to another workspace.");
      }
      onComplete(result);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add this repository.");
      setState("ready");
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => state !== "adding" && onOpenChange(next)}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.dialogOverlay} />
        <Dialog.Content
          aria-describedby="add-workspace-repository-description"
          className={`${styles.portalSurface} ${styles.createDialog} ${styles.addRepositoryDialog}`}
          data-ui="workspace.add-repository-dialog"
          data-ui-label="Add repository dialog"
        >
          <div className={styles.dialogHeader}>
            <div>
              <span className={styles.dialogEyebrow}>CURRENT WORKSPACE</span>
              <Dialog.Title className={styles.dialogTitle}>
                Add repository to {workspace.key}
              </Dialog.Title>
              <Dialog.Description className={styles.dialogDescription} id="add-workspace-repository-description">
                Adds one managed worktree here. Existing work and local changes stay in place.
              </Dialog.Description>
            </div>
            <Dialog.Close aria-label="Close add repository" className={styles.iconButton} disabled={state === "adding"}>
              <Glyph name="close" />
            </Dialog.Close>
          </div>
          <div className={styles.dialogBody}>
            <form className={styles.sourceForm} onSubmit={(event) => { event.preventDefault(); void review(); }}>
              <div className={styles.field}>
                <Label>Repository</Label>
                <div data-ui="workspace.add-repository-select" data-ui-label="Repository to add">
                  <SelectMenu
                    aria-label="Repository to add"
                    disabled={availableRepositories.length === 0 || state !== "idle"}
                    onChange={(nextRepositoryId) => {
                      const repository = availableRepositories.find((item) => item.id === nextRepositoryId);
                      setRepositoryId(nextRepositoryId);
                      setBaseRef(repository?.defaultBranch.name ?? "");
                      setPreflight(null);
                      setError("");
                    }}
                    searchable
                    searchPlaceholder="Search repositories"
                    value={repositoryId}
                  >
                    {availableRepositories.length === 0 && <option value="">No repositories available</option>}
                    {availableRepositories.map((repository) => (
                      <option key={repository.id} value={repository.id}>
                        {repositoryCatalogIdentity(repository)} · {repository.defaultBranch.name} · {repository.checkoutLeaf}
                      </option>
                    ))}
                  </SelectMenu>
                </div>
              </div>
              <div className={styles.field}>
                <Label htmlFor="add-workspace-repository-url">Or clone from URL</Label>
                <div
                  className={styles.inputWithIcon}
                  data-ui="workspace.add-repository-url"
                  data-ui-label="Repository URL"
                >
                  <Glyph name="branch" size={16} />
                  <input
                    aria-label="Repository URL"
                    disabled={cloning || state !== "idle"}
                    id="add-workspace-repository-url"
                    onChange={(event) => setRemoteUrl(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void cloneFromUrl();
                      }
                    }}
                    placeholder="https://gitlab.example.com/group/repo.git"
                    type="url"
                    value={remoteUrl}
                  />
                  <Button
                    className={styles.inlineFieldButton}
                    isDisabled={!remoteUrl.trim() || cloning || state !== "idle"}
                    onPress={() => void cloneFromUrl()}
                  >
                    {cloning ? "Cloning…" : "Clone"}
                  </Button>
                </div>
              </div>
              {selectedRepository && (
                <dl className={styles.repositoryIdentityReview}>
                  <div><dt>Namespace</dt><dd>{repositoryCatalogIdentity(selectedRepository)}</dd></div>
                  <div><dt>Orders</dt><dd>{selectedRepository.checkoutLeaf}</dd></div>
                  <div><dt>Selected branch</dt><dd>{baseRef}</dd></div>
                  <div><dt>Remote</dt><dd>{selectedRepository.originUrl ?? "No remote reported"}</dd></div>
                </dl>
              )}
              <div className={styles.field}>
                <Label>Base branch</Label>
                <div className={styles.inputWithIcon}>
                  <Glyph name="branch" size={16} />
                  <SelectMenu
                    aria-label="Base branch"
                    disabled={!selectedRepository || state !== "idle"}
                    onChange={(value) => { setBaseRef(value); setPreflight(null); setError(""); }}
                    value={baseRef}
                  >
                    {(selectedRepository?.availableBranches?.length
                      ? selectedRepository.availableBranches
                      : selectedRepository ? [selectedRepository.defaultBranch] : []
                    ).map((branch, _index, branches) => (
                      <option key={branch.fullRef} value={baseBranchValue(branch, branches)}>
                        {branch.name} · {"remote" in branch && branch.remote ? "remote" : "local"} · {branch.commitOid.slice(0, 8)}
                      </option>
                    ))}
                  </SelectMenu>
                </div>
              </div>
              {preflight && (
                <div className={styles.repositoryAdditionReview} role="status">
                  <strong>{preflight.repositoryLabel}</strong>
                  <span>{preflight.resolvedBaseRef}</span>
                  <small>New managed worktree · {preflight.branchName}</small>
                </div>
              )}
              {availableRepositories.length === 0 && <p>No additional local repositories are available. Enter a URL to clone one.</p>}
              {error && <p className={styles.sourceImportMessage} data-error>{error}</p>}
            </form>
          </div>
          <div className={styles.dialogFooter}>
            <span className={styles.dialogFootnote}><Glyph name="check" size={13} /> The workspace ID and existing worktrees do not change.</span>
            <span className={styles.dialogActions}>
              <Dialog.Close className={styles.secondaryButton} disabled={state === "adding"}>Cancel</Dialog.Close>
              {!preflight ? (
                <Button className={styles.primaryButton} isDisabled={!repositoryId || !baseRef || state !== "idle"} onPress={() => void review()}>
                  {state === "reviewing" ? "Reviewing…" : "Review repository"}
                </Button>
              ) : (
                <Button className={styles.primaryButton} isDisabled={state !== "ready"} onPress={() => void add()}>
                  {state === "adding" ? "Adding…" : "Add to workspace"}
                </Button>
              )}
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
