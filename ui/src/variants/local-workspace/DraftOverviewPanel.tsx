import * as Dialog from "@radix-ui/react-dialog";
import type { AgentMrLinkProposal } from "../../lib/wtsClient";
import type { AgentSessionList } from "../../lib/wtsClient";
import type { GitlabMergeRequest } from "../../lib/wtsClient";
import type { GitlabMergeRequestInbox } from "../../lib/wtsClient";
import type { GitlabReview } from "../../lib/wtsClient";
import type { GitlabReviewTarget } from "../../lib/wtsClient";
import type { MaterializedWorktree } from "../../lib/wtsClient";
import type { ReactNode } from "react";
import type { RepositoryCatalog } from "../../lib/wtsClient";
import type { RepositoryForgeTarget } from "./workspaceCreation";
import type { Workspace } from "./workspaceTypes";
import type { WorkspaceActionState } from "./workspacePanelShared";
import type { WorkspaceChangeRequestDraft } from "../../lib/wtsClient";
import type { WorkspaceClient } from "../../lib/wtsClient";
import type { WorkspaceMaterialization } from "../../lib/wtsClient";
import type { WorkspacePreflight } from "../../lib/wtsClient";
import type { WorkspaceRepositoryAlignmentPreflight } from "../../lib/wtsClient";
import type { WorkspaceRepositoryAlignmentResult } from "../../lib/wtsClient";
import type { WorkspaceRepositoryRemovalResult } from "../../lib/wtsClient";
import type { WorkspaceRepositorySyncResult } from "../../lib/wtsClient";
import { AgentStatePrototype } from "./AgentStatePrototype";
import { Button } from "react-aria-components";
import { Glyph } from "./Glyph";
import { InfoTooltip } from "./InfoTooltip";
import { Input } from "react-aria-components";
import { Label } from "react-aria-components";
import { RepositoryAlignmentDialog } from "./RepositoryAlignmentDialog";
import { StateDot } from "./StateDot";
import { WorkspaceChangeRequestDialog } from "./WorkspaceChangeRequestDialog";
import { WorkspaceClientError } from "../../lib/wtsClient";
import { WorkspaceProvisionPanel } from "./WorkspaceProvisionPanel";
import { WorkspaceWorkItemsPanel } from "./WorkspaceWorkItemsPanel";
import { forgeDisplayName } from "./workspaceCreation";
import { invalidateWorkspaceGitlabMergeRequests } from "./gitlabMergeRequestDiscovery";
import { loadAgentSessions } from "../../lib/agentSessionDiscovery";
import { loadWorkspaceGitlabMergeRequests } from "./gitlabMergeRequestDiscovery";
import { preferredAgentProvider } from "./workspacePanelShared";
import { repositoryEvidenceKey } from "./workspaceCreation";
import { repositoryForgeTarget } from "./workspaceCreation";
import { useCallback } from "react";
import { useEffect } from "react";
import { useRef } from "react";
import { useState } from "react";
import { useVisiblePolling } from "../../lib/useVisiblePolling";
import styles from "./LocalWorkspace.module.css";

export function suggestedJiraIssueKeyForReview(
  review: Partial<Pick<GitlabReview, "sourceBranch" | "title">>,
): string | undefined {
  const keys = new Set<string>();
  const jiraKey = /[A-Z0-9_]{1,32}-[0-9]{1,16}/g;
  for (const value of [review.title, review.sourceBranch]) {
    if (!value) continue;
    for (const match of value.matchAll(jiraKey)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      const previous = value[start - 1];
      const next = value[end];
      if (
        (previous && /[A-Za-z0-9_]/.test(previous)) ||
        (next && /[A-Za-z0-9_]/.test(next))
      ) {
        continue;
      }
      keys.add(match[0]);
    }
  }
  return keys.size === 1 ? [...keys][0] : undefined;
}

export function DraftOverviewPanel({
  client,
  workspace,
  actionState,
  commandBusy,
  preflight,
  materialization,
  repositoryCatalog,
  actionError,
  actionErrorCode,
  driftDetected,
  onReview,
  onFetchBranches,
  onReviseBase,
  onCreateRevisedCopy,
  onAddRepositories,
  onRemoveRepository,
  onReconcile,
  onSyncRepository,
  onAlignRepository,
  onMaterialize,
  onReviewChanges,
  onOpenWorkspace,
  onNotice,
  onOpenIntegrations,
  onRefreshWorkspace,
  onReviewRemainingFiles,
  onRecoverSetup,
  gitlabReview,
  onRetryReviewStatus,
  reviewInboxFresh = false,
  reviewInboxLoading = false,
  reviewAttention,
}: {
  client: WorkspaceClient;
  workspace: Workspace;
  actionState: WorkspaceActionState;
  commandBusy: boolean;
  preflight: WorkspacePreflight | null;
  materialization: WorkspaceMaterialization | null;
  repositoryCatalog: RepositoryCatalog | null;
  actionError: string;
  actionErrorCode: string;
  driftDetected: boolean;
  onReview: () => void;
  onFetchBranches: (repositoryId: string) => void;
  onReviseBase: (repositoryId: string, baseRef: string) => void;
  onCreateRevisedCopy: () => void;
  onAddRepositories: () => void;
  onRemoveRepository: (repositoryId: string) => Promise<WorkspaceRepositoryRemovalResult>;
  onReconcile: () => void;
  onSyncRepository: (
    repositoryId: string,
  ) => Promise<WorkspaceRepositorySyncResult>;
  onAlignRepository: (
    repositoryId: string,
    effectDigest: string,
  ) => Promise<WorkspaceRepositoryAlignmentResult>;
  onMaterialize: () => void;
  onReviewChanges: (repositoryId: string) => void;
  onOpenWorkspace: () => void;
  onNotice: (message: string, kind?: "info" | "error") => void;
  onOpenIntegrations?: () => void;
  onRefreshWorkspace: () => void;
  onReviewRemainingFiles: () => void;
  onRecoverSetup: () => void;
  gitlabReview?: GitlabReviewTarget & Partial<GitlabReview>;
  onRetryReviewStatus?: () => void;
  /** True when GitLab answered the review inbox read. A missing MR is then not an error. */
  reviewInboxFresh?: boolean;
  /** True while the first review inbox read waits for GitLab. */
  reviewInboxLoading?: boolean;
  /** Review counts and the next review step. It shows below the MR summary. */
  reviewAttention?: ReactNode;
}) {
  type GitlabInboxView =
    | { state: "loading" }
    | { state: "ready"; inbox: GitlabMergeRequestInbox }
    | { state: "error"; detail: string };
  type GitlabHandoffView = {
    repositoryId: string;
    headCommitOid: string;
    state: "formOpened" | "checking";
  };
  const [openingRepositoryId, setOpeningRepositoryId] = useState<string | null>(null);
  const [syncingRepositoryId, setSyncingRepositoryId] = useState<string | null>(null);
  const [repositoryNotice, setRepositoryNotice] = useState("");
  const [repositoryNoticeError, setRepositoryNoticeError] = useState(false);
  const [changeRequestPublishRepositoryId, setChangeRequestPublishRepositoryId] =
    useState<string | null>(null);
  const [changeRequestBranchName, setChangeRequestBranchName] = useState("");
  const [publishingChangeRequestId, setPublishingChangeRequestId] =
    useState<string | null>(null);
  const [changeRequestProposalRepositoryId, setChangeRequestProposalRepositoryId] =
    useState<string | null>(null);
  const [requestingChangeRequestProposalId, setRequestingChangeRequestProposalId] =
    useState<string | null>(null);
  const [repositoryToRemove, setRepositoryToRemove] = useState<MaterializedWorktree | null>(null);
  const [removingRepositoryId, setRemovingRepositoryId] = useState<string | null>(null);
  const [syncBlockedRepositoryId, setSyncBlockedRepositoryId] = useState<
    string | null
  >(null);
  const removeRepository = async () => {
    if (!repositoryToRemove || removingRepositoryId) return;
    setRemovingRepositoryId(repositoryToRemove.repositoryId);
    setRepositoryNotice("");
    try {
      const result = await onRemoveRepository(repositoryToRemove.repositoryId);
      setRepositoryNotice(`${result.repositoryLabel} was removed from this workspace.`);
      setRepositoryNoticeError(false);
      setRepositoryToRemove(null);
    } catch (cause) {
      setRepositoryNotice(
        cause instanceof Error ? cause.message : "Could not remove this repository.",
      );
      setRepositoryNoticeError(true);
    } finally {
      setRemovingRepositoryId(null);
    }
  };
  const [changeRequestDraft, setChangeRequestDraft] =
    useState<WorkspaceChangeRequestDraft | null>(null);
  const [preparingChangeRequestId, setPreparingChangeRequestId] = useState<string | null>(null);
  const [openingChangeRequest, setOpeningChangeRequest] = useState(false);
  const [requestingChangeRequestVerification, setRequestingChangeRequestVerification] = useState(false);
  const [changeRequestError, setChangeRequestError] = useState("");
  const [gitlabInbox, setGitlabInbox] = useState<GitlabInboxView>({
    state: "loading",
  });
  const [gitlabHandoff, setGitlabHandoff] =
    useState<GitlabHandoffView | null>(null);
  const gitlabHandoffRef = useRef(gitlabHandoff);
  gitlabHandoffRef.current = gitlabHandoff;
  const [openingGitlabMergeRequestId, setOpeningGitlabMergeRequestId] =
    useState<string | null>(null);
  const [linkingMergeRequestWorktree, setLinkingMergeRequestWorktree] =
    useState<MaterializedWorktree | null>(null);
  const [mergeRequestHint, setMergeRequestHint] = useState("");
  const [mergeRequestLinkError, setMergeRequestLinkError] = useState("");
  const [openBranchNoteId, setOpenBranchNoteId] = useState<string | null>(null);
  const [linkingMergeRequest, setLinkingMergeRequest] = useState(false);
  const [agentMrHints, setAgentMrHints] = useState<AgentMrLinkProposal[]>([]);
  const [agentMrHintsError, setAgentMrHintsError] = useState(false);
  const agentMrHintsInFlight = useRef(false);
  const refreshAgentMrHints = useCallback(async () => {
    if (agentMrHintsInFlight.current) return;
    agentMrHintsInFlight.current = true;
    try {
      const list: AgentSessionList = await loadAgentSessions(client, workspace.id);
      setAgentMrHintsError(false);
      setAgentMrHints([
        ...list.sessions.filter((session) => session.workspaceId === workspace.id),
        ...(list.observedSessions ?? []).filter((session) => session.workspaceId === workspace.id),
      ].sort((left, right) =>
        ("lastEventAtUnixMs" in right ? right.lastEventAtUnixMs : right.lastHeartbeatAtUnixMs)
        - ("lastEventAtUnixMs" in left ? left.lastEventAtUnixMs : left.lastHeartbeatAtUnixMs)
      ).flatMap((session) => session.mrLinkProposals ?? []));
    } catch {
      // Keep the last good hints and surface a distinct error state so a
      // backend failure is not mistaken for "no proposals".
      setAgentMrHintsError(true);
    } finally {
      agentMrHintsInFlight.current = false;
    }
  }, [client, workspace.id]);
  useEffect(() => {
    void refreshAgentMrHints();
  }, [refreshAgentMrHints]);
  useVisiblePolling(refreshAgentMrHints, 10_000);
  const [alignmentOpen, setAlignmentOpen] = useState(false);
  const [alignmentRepositoryId, setAlignmentRepositoryId] = useState<string | null>(null);
  const alignmentGeneration = useRef(0);
  const alignmentWorkspaceId = useRef(workspace.id);
  alignmentWorkspaceId.current = workspace.id;
  const [alignmentPreflight, setAlignmentPreflight] =
    useState<WorkspaceRepositoryAlignmentPreflight | null>(null);
  const [alignmentState, setAlignmentState] =
    useState<"loading" | "ready" | "aligning" | "error">("loading");
  const [alignmentError, setAlignmentError] = useState("");
  useEffect(() => {
    alignmentGeneration.current += 1;
    setAlignmentOpen(false);
    setAlignmentRepositoryId(null);
    setAlignmentPreflight(null);
    return () => { alignmentGeneration.current += 1; };
  }, [workspace.id]);

  const reviewRepositoryAlignment = async (repositoryId: string) => {
    if (alignmentWorkspaceId.current !== workspace.id) return;
    const generation = ++alignmentGeneration.current;
    setAlignmentRepositoryId(repositoryId);
    setAlignmentOpen(true);
    setAlignmentState("loading");
    setAlignmentError("");
    setAlignmentPreflight(null);
    try {
      const preflight = await client.preflightWorkspaceRepositoryAlignment(workspace.id, repositoryId);
      if (generation !== alignmentGeneration.current) return;
      if (preflight.workspaceId !== workspace.id || preflight.repositoryId !== repositoryId) {
        throw new Error("Received alignment details for another repository.");
      }
      setAlignmentPreflight(preflight);
      setAlignmentState("ready");
    } catch (cause) {
      if (generation !== alignmentGeneration.current) return;
      setAlignmentError(cause instanceof Error ? cause.message : "Could not review repository alignment.");
      setAlignmentState("error");
    }
  };
  const materializedById = new Map(
    materialization?.worktrees.map((worktree) => [
      worktree.repositoryId,
      worktree,
    ]),
  );
  const materializedByLabel = new Map(
    materialization?.worktrees.map((worktree) => [
      worktree.label.toLowerCase(),
      worktree,
    ]),
  );
  const reviewWorktree = gitlabReview
    ? materialization?.worktrees.find(
        (worktree) =>
          worktree.repositoryId === gitlabReview.repositoryId ||
          worktree.label === gitlabReview.repository.split("/").at(-1),
      )
    : undefined;
  const suggestedJiraIssueKey = gitlabReview
    ? suggestedJiraIssueKeyForReview(gitlabReview)
    : undefined;
  const reviewStatusLabel = gitlabReview
    ? !gitlabReview.status
      ? reviewInboxFresh
        ? "Not in your reviews"
        : reviewInboxLoading
          ? "Checking status"
          : "Status unavailable"
      : gitlabReview.status === "merged"
      ? "Merged"
      : gitlabReview.status === "closed"
        ? "Closed"
        : gitlabReview.reviewState === "changesAfterApproval"
          ? "New changes"
          : gitlabReview.reviewState === "approved"
            ? "Approved"
            : gitlabReview.draft
              ? "Draft"
              : "Review requested"
    : "";
  const reviewStatusDetail = gitlabReview
    ? !gitlabReview.status
      ? reviewInboxFresh
        ? "GitLab no longer asks you to review this MR. It can be approved, merged, or given to another reviewer. Open the MR in GitLab to see its state."
        : reviewInboxLoading
          ? "Reading the MR status from GitLab. You can review the changes now."
          : "Cannot read the current status of this MR from GitLab. Retry the status check or open the MR in GitLab."
      : gitlabReview.status === "merged"
      ? "GitLab merged this change. No review action remains."
      : gitlabReview.status === "closed"
        ? "GitLab closed this change. No review action remains."
        : gitlabReview.reviewState === "changesAfterApproval"
          ? "The author added commits after your approval."
          : gitlabReview.reviewState === "approved"
            ? "Your approval is recorded. GitLab has not merged this change."
            : gitlabReview.draft
              ? "This merge request is a draft."
              : "GitLab requests your review."
    : "";
  const isCheckingRecordedMaterialization =
    !materialization &&
    actionState === "checking" &&
    workspace.lifecycleState === "materialized";
  const localWorkSummary = (
    created: WorkspaceMaterialization["worktrees"][number] | undefined,
  ) => {
    if (!created) {
      return isCheckingRecordedMaterialization ? "Checking…" : "Not created";
    }
    if (!created.activity) return "Checking…";
    const parts: string[] = [];
    if (created.activity.changedFileCount) {
      parts.push(
        `${created.activity.changedFileCount} changed ${created.activity.changedFileCount === 1 ? "file" : "files"}`,
      );
    }
    if (created.activity.commitsAhead) {
      parts.push(
        `${created.activity.commitsAhead} ${created.activity.commitsAhead === 1 ? "commit" : "commits"} ahead`,
      );
    }
    return parts.length ? parts.join(" · ") : "Clean";
  };
  const gitlabDeliveryTargets = (materialization?.worktrees ?? []).flatMap(
    (worktree) => {
      const target = repositoryForgeTarget(worktree.gitState?.originUrl);
      return target?.forge === "gitlab" ? [{ worktree, target }] : [];
    },
  );
  const gitlabDeliveryTargetKey = gitlabDeliveryTargets
    .map(({ worktree }) =>
      [
        worktree.repositoryId,
        worktree.branchName,
        worktree.gitState?.headCommitOid ?? "",
      ].join(":"),
    )
    .sort()
    .join("\n");
  const workspaceMergeRequests =
    gitlabInbox.state === "ready"
      ? gitlabInbox.inbox.mergeRequests.filter(
          (mergeRequest) =>
            mergeRequest.status === "open" &&
            materialization?.worktrees.some((worktree) =>
              worktree.repositoryId === mergeRequest.repositoryId &&
              worktree.branchName === mergeRequest.sourceBranch
            ),
        )
      : [];
  const workItemDeliveryLabel =
    workspaceMergeRequests.length === 1
      ? `Workspace · MR !${workspaceMergeRequests[0]!.iid}`
      : workspaceMergeRequests.length > 1
        ? `Workspace · ${workspaceMergeRequests.length} MRs`
        : undefined;
  useEffect(() => {
    let active = true;
    if (!gitlabDeliveryTargetKey) {
      return () => {
        active = false;
      };
    }
    setGitlabHandoff(null);
    setGitlabInbox({ state: "loading" });
    void loadWorkspaceGitlabMergeRequests(client, workspace.id).then(
      (inbox) => {
        if (active) {
          setGitlabInbox({ state: "ready", inbox });
        }
      },
      (cause: unknown) => {
        if (!active) return;
        setGitlabInbox({
          state: "error",
          detail:
            cause instanceof Error
              ? cause.message
              : "Could not check GitLab for merge requests.",
        });
      },
    );
    return () => {
      active = false;
    };
  }, [client, gitlabDeliveryTargetKey, workspace.id]);
  useEffect(() => {
    let active = true;
    let requestPending = false;
    let requestGeneration = 0;
    const refreshAfterHandoff = () => {
      const handoff = gitlabHandoffRef.current;
      if (
        !active ||
        requestPending ||
        !handoff ||
        handoff.state !== "formOpened"
      ) return;
      requestPending = true;
      const generation = ++requestGeneration;
      setGitlabHandoff((current) =>
        current?.repositoryId === handoff.repositoryId &&
        current.headCommitOid === handoff.headCommitOid
          ? { ...current, state: "checking" }
          : current,
      );
      void loadWorkspaceGitlabMergeRequests(client, workspace.id, { force: true }).then(
        (inbox) => {
          requestPending = false;
          const current = gitlabHandoffRef.current;
          if (
            !active ||
            generation !== requestGeneration ||
            current?.repositoryId !== handoff.repositoryId ||
            current.headCommitOid !== handoff.headCommitOid
          ) return;
          setGitlabInbox({ state: "ready", inbox });
          setGitlabHandoff((latest) => {
            if (
              latest?.repositoryId !== handoff.repositoryId ||
              latest.headCommitOid !== handoff.headCommitOid
            ) return latest;
            return inbox.state === "fresh"
              ? null
              : { ...latest, state: "formOpened" };
          });
        },
        () => {
          requestPending = false;
          if (!active || generation !== requestGeneration) return;
          setGitlabHandoff((latest) =>
            latest?.repositoryId === handoff.repositoryId &&
            latest.headCommitOid === handoff.headCommitOid
              ? { ...latest, state: "formOpened" }
              : latest,
          );
        },
      );
    };
    window.addEventListener("focus", refreshAfterHandoff);
    return () => {
      active = false;
      requestGeneration += 1;
      window.removeEventListener("focus", refreshAfterHandoff);
    };
  }, [client, gitlabDeliveryTargetKey, workspace.id]);
  const openRepositoryUpstream = async (
    repository: Workspace["repositoryPlans"][number],
    repositoryId: string,
    target: RepositoryForgeTarget,
  ) => {
    if (openingRepositoryId) return;
    setOpeningRepositoryId(repositoryId);
    setRepositoryNotice("");
    try {
      const result = await client.openRepositoryBase(
        repositoryId,
        repository.baseRef,
      );
      if (
        result.repositoryId !== repositoryId ||
        result.baseRef !== repository.baseRef ||
        result.forge !== target.forge ||
        result.host !== target.host ||
        !result.accepted
      ) {
        throw new Error("Received a different repository link.");
      }
      setRepositoryNotice(
        `${repository.label} opened on ${forgeDisplayName(target.forge)}.`,
      );
    } catch (cause) {
      setRepositoryNotice(
        cause instanceof Error
          ? cause.message
          : "Could not open the repository.",
      );
    } finally {
      setOpeningRepositoryId(null);
    }
  };
  const reviewRepositoryChanges = (
    created: WorkspaceMaterialization["worktrees"][number],
  ) => {
    onReviewChanges(created.repositoryId);
  };
  const openGitlabMergeRequest = async (
    created: WorkspaceMaterialization["worktrees"][number],
    mergeRequest: Pick<GitlabMergeRequest, "iid">,
  ) => {
    if (openingGitlabMergeRequestId) return;
    setOpeningGitlabMergeRequestId(created.repositoryId);
    setRepositoryNotice("");
    setRepositoryNoticeError(false);
    try {
      const result = await client.openGitlabMergeRequest(
        created.repositoryId,
        mergeRequest.iid,
      );
      if (
        !result.accepted ||
        result.repositoryId !== created.repositoryId ||
        result.iid !== mergeRequest.iid
      ) {
        throw new Error("Received a different merge request link.");
      }
      setRepositoryNotice(
        `${created.label} · merge request !${mergeRequest.iid} opened.`,
      );
      onNotice("GitLab merge request opened");
    } catch (cause) {
      setRepositoryNoticeError(true);
      setRepositoryNotice(
        cause instanceof Error
          ? cause.message
          : "Could not open this merge request.",
      );
    } finally {
      setOpeningGitlabMergeRequestId(null);
    }
  };
  const linkExistingMergeRequest = async (
    created: MaterializedWorktree, iid: number, fromDialog = false,
  ) => {
    if (linkingMergeRequest) return;
    setLinkingMergeRequest(true);
    setMergeRequestLinkError("");
    const workspaceId = workspace.id;
    try {
      const linked = await client.linkWorkspaceGitlabMergeRequest(
        workspaceId, created.repositoryId, iid,
      );
      if (linked.repositoryId !== created.repositoryId || linked.iid !== iid) {
        throw new Error("Received a different merge request.");
      }
      if (alignmentWorkspaceId.current !== workspaceId) return;
      setGitlabInbox((current) => {
        const inbox = current.state === "ready"
          ? current.inbox
          : {
              schemaVersion: 1 as const,
              state: "stale" as const,
              mergeRequests: [],
              fetchedAtUnixMs: null,
              detail: "MR linked. Other MR status is not current.",
            };
        return {
          state: "ready",
          inbox: {
            ...inbox,
            mergeRequests: [
              ...inbox.mergeRequests.filter((item) =>
                item.repositoryId !== linked.repositoryId ||
                item.sourceBranch === created.branchName
              ),
              linked,
            ],
          },
        };
      });
      setLinkingMergeRequestWorktree(null);
      setMergeRequestHint("");
      setRepositoryNotice(`${created.label} · MR !${iid} linked. The local branch did not change.`);
      setRepositoryNoticeError(false);
      invalidateWorkspaceGitlabMergeRequests(client, workspaceId);
      void loadWorkspaceGitlabMergeRequests(client, workspaceId, { force: true }).then(
        (inbox) => {
          if (alignmentWorkspaceId.current !== workspaceId) return;
          setGitlabInbox({
            state: "ready",
            inbox: {
              ...inbox,
              mergeRequests: inbox.mergeRequests.some((item) =>
                item.repositoryId === linked.repositoryId && item.iid === linked.iid
              ) ? inbox.mergeRequests : [
                ...inbox.mergeRequests.filter((item) =>
                  item.repositoryId !== linked.repositoryId ||
                  item.sourceBranch === created.branchName
                ),
                linked,
              ],
            },
          });
        },
        () => {
          if (alignmentWorkspaceId.current !== workspaceId) return;
          setRepositoryNotice(
            `${created.label} · MR !${iid} linked. Could not refresh other MRs.`,
          );
        },
      );
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "Could not link this merge request.";
      if (fromDialog) setMergeRequestLinkError(detail);
      else {
        setRepositoryNotice(detail);
        setRepositoryNoticeError(true);
      }
    } finally {
      setLinkingMergeRequest(false);
    }
  };
  const prepareChangeRequest = async (
    created: WorkspaceMaterialization["worktrees"][number],
  ) => {
    if (preparingChangeRequestId || openingChangeRequest) return;
    setPreparingChangeRequestId(created.repositoryId);
    setRepositoryNotice("");
    setRepositoryNoticeError(false);
    setChangeRequestPublishRepositoryId(null);
    setChangeRequestProposalRepositoryId(null);
    try {
      const draft = await client.prepareWorkspaceChangeRequest(
        workspace.id,
        created.repositoryId,
      );
      setChangeRequestError("");
      setChangeRequestDraft(draft);
    } catch (cause) {
      setRepositoryNoticeError(true);
      if (
        cause instanceof WorkspaceClientError &&
        (cause.code === "change_request_branch_not_published" ||
          cause.code === "change_request_remote_mismatch")
      ) {
        setChangeRequestPublishRepositoryId(created.repositoryId);
        setChangeRequestBranchName(created.branchName);
      }
      if (
        cause instanceof WorkspaceClientError &&
        cause.code === "change_request_agent_proposal_unavailable"
      ) {
        setChangeRequestProposalRepositoryId(created.repositoryId);
      }
      setRepositoryNotice(
        cause instanceof Error
          ? cause.message
          : "Could not prepare this change request.",
      );
    } finally {
      setPreparingChangeRequestId(null);
    }
  };
  const publishChangeRequestBranch = async () => {
    if (!changeRequestPublishRepositoryId || publishingChangeRequestId) return;
    const created = materialization?.worktrees.find(
      (worktree) => worktree.repositoryId === changeRequestPublishRepositoryId,
    );
    if (!created) return;
    setPublishingChangeRequestId(created.repositoryId);
    setRepositoryNoticeError(false);
    setRepositoryNotice(`${created.label} · publishing branch…`);
    let published = false;
    try {
      const publication = await client.publishWorkspaceChangeRequestBranch(
        workspace.id,
        created.repositoryId,
        changeRequestBranchName.trim() || undefined,
      );
      setRepositoryNotice(
        `${publication.repositoryLabel} · published to ${publication.remoteName}/${publication.branchName}. Preparing change request…`,
      );
      published = true;
      setChangeRequestPublishRepositoryId(null);
      setChangeRequestBranchName("");
      const draft = await client.prepareWorkspaceChangeRequest(
        workspace.id,
        created.repositoryId,
      );
      setChangeRequestError("");
      setChangeRequestDraft(draft);
      setRepositoryNotice(`${publication.repositoryLabel} · branch published.`);
      onNotice("Branch published");
    } catch (cause) {
      if (
        !published &&
        cause instanceof WorkspaceClientError &&
        cause.code === "change_request_worktree_dirty"
      ) {
        setChangeRequestPublishRepositoryId(null);
        setSyncBlockedRepositoryId(created.repositoryId);
      }
      setRepositoryNoticeError(true);
      setRepositoryNotice(
        `${published ? "Branch published. " : ""}${
          cause instanceof Error
            ? cause.message
            : "Could not publish this branch."
        }`,
      );
    } finally {
      setPublishingChangeRequestId(null);
    }
  };
  const requestChangeRequestProposal = async () => {
    if (!changeRequestProposalRepositoryId || requestingChangeRequestProposalId) return;
    const created = materialization?.worktrees.find(
      (worktree) => worktree.repositoryId === changeRequestProposalRepositoryId,
    );
    if (!created) return;
    const provider = preferredAgentProvider(workspace.provider) ?? "codex";
    setRequestingChangeRequestProposalId(created.repositoryId);
    setRepositoryNoticeError(false);
    setRepositoryNotice(`${created.label} · starting agent…`);
    try {
      await client.launchAgentSession(workspace.id, {
        provider,
        category: "review",
        prompt: [
          `Prepare a change-request proposal for repository ${created.repositoryId} at its current published HEAD.`,
          "Read WTS.md and the trusted workspace context before you start.",
          "Inspect the complete branch change. Do not modify repository files.",
          "Report the complete change-request proposal in your final response using the exact WTS_CHANGE_REQUEST_PROPOSAL format from WTS.md.",
          "Include only linked Jira issues that this repository change directly serves.",
        ].join(" "),
      });
      const agentName =
        provider === "codex" ? "Codex" : provider === "openCode" ? "OpenCode" : "Hermes";
      setChangeRequestProposalRepositoryId(null);
      setRepositoryNotice(
        `${created.label} · ${agentName} started. Prepare the change request again after the agent finishes.`,
      );
      onNotice(`${agentName} started change-request preparation`);
    } catch (cause) {
      setRepositoryNoticeError(true);
      setRepositoryNotice(
        cause instanceof Error
          ? cause.message
          : "Could not start the change-request agent.",
      );
    } finally {
      setRequestingChangeRequestProposalId(null);
    }
  };
  const openChangeRequest = async (title: string, body: string) => {
    if (!changeRequestDraft || openingChangeRequest) return;
    setOpeningChangeRequest(true);
    setChangeRequestError("");
    try {
      const result = await client.openWorkspaceChangeRequestDraft(
        workspace.id,
        changeRequestDraft.repositoryId,
        changeRequestDraft.effectDigest,
        title,
        body,
      );
      if (!result.accepted || result.sourceHeadCommitOid !== changeRequestDraft.sourceHeadCommitOid) {
        throw new Error("Received a different change-request handoff.");
      }
      setChangeRequestDraft(null);
      const requestName = result.forge === "github" ? "pull request" : "merge request";
      if (result.forge === "gitlab") {
        setGitlabHandoff({
          repositoryId: changeRequestDraft.repositoryId,
          headCommitOid: changeRequestDraft.sourceHeadCommitOid,
          state: "formOpened",
        });
        setRepositoryNotice("");
      } else {
        setRepositoryNotice(`${changeRequestDraft.repositoryLabel} · ${requestName} form opened.`);
      }
      onNotice(`${requestName === "pull request" ? "GitHub" : "GitLab"} form opened`);
    } catch (cause) {
      setChangeRequestError(
        cause instanceof Error
          ? cause.message
          : "Could not open this change-request form.",
      );
    } finally {
      setOpeningChangeRequest(false);
    }
  };
  const requestChangeRequestVerification = async () => {
    if (!changeRequestDraft || requestingChangeRequestVerification) return;
    setRequestingChangeRequestVerification(true);
    setChangeRequestError("");
    const provider = changeRequestDraft.proposedByProvider;
    try {
      await client.launchAgentSession(workspace.id, {
        provider,
        category: "verification",
        prompt: [
          `Verify the pushed change for repository ${changeRequestDraft.repositoryId} at exact HEAD ${changeRequestDraft.sourceHeadCommitOid}.`,
          "Read WTS.md and the trusted workspace context before you start.",
          "Inspect the complete branch change and run the relevant checks. Do not modify code.",
          "Report blocked or incomplete checks as partial.",
          "Refresh the complete change-request proposal for this repository and HEAD in your final response, including the structured verification result required by WTS.md.",
          "Include only linked Jira issues that this repository change directly serves.",
        ].join(" "),
      });
      const agentName = provider === "codex" ? "Codex" : provider === "openCode" ? "OpenCode" : "Hermes";
      setChangeRequestDraft(null);
      setRepositoryNotice(`${changeRequestDraft.repositoryLabel} · ${agentName} started verification. Prepare the change request again after the agent finishes.`);
      onNotice(`${agentName} started change-request verification`);
    } catch (cause) {
      setChangeRequestError(
        cause instanceof Error
          ? cause.message
          : "Could not start change-request verification.",
      );
    } finally {
      setRequestingChangeRequestVerification(false);
    }
  };
  const syncRepository = async (
    created: WorkspaceMaterialization["worktrees"][number],
  ) => {
    if (syncingRepositoryId || openingRepositoryId) return;
    setSyncingRepositoryId(created.repositoryId);
    setSyncBlockedRepositoryId(null);
    setRepositoryNoticeError(false);
    setRepositoryNotice(`${created.label} · fetching upstream and rebuilding the graph…`);
    try {
      const result = await onSyncRepository(created.repositoryId);
      if (
        result.workspaceId !== workspace.id ||
        result.repositoryId !== created.repositoryId
      ) {
        throw new Error("Received a sync result for another repository.");
      }
      const commit = result.baseCommitOid.slice(0, 8);
      if (!result.graphRefreshed) {
        setRepositoryNoticeError(true);
        setRepositoryNotice(
          `${result.repositoryLabel} updated to ${commit}, but the graph needs a re-index.`,
        );
      } else if (result.updated) {
        setRepositoryNotice(
          `${result.repositoryLabel} updated ${result.previousBaseCommitOid.slice(0, 8)} → ${commit}. Graph refreshed.`,
        );
      } else {
        setRepositoryNotice(
          `${result.repositoryLabel} is current at ${commit}. Graph refreshed.`,
        );
      }
    } catch (cause) {
      if (
        cause instanceof WorkspaceClientError &&
        cause.code === "repository_sync_blocked"
      ) {
        setSyncBlockedRepositoryId(created.repositoryId);
        setRepositoryNoticeError(true);
        setRepositoryNotice(
          `${created.label} has local changes or commits. Sync only updates a worktree before local work starts.`,
        );
        return;
      }
      if (
        cause instanceof WorkspaceClientError &&
        cause.code === "repository_sync_diverged"
      ) {
        setRepositoryNoticeError(false);
        setRepositoryNotice(
          `${created.label} has different upstream history. Review alignment before moving the worktree.`,
        );
        await reviewRepositoryAlignment(created.repositoryId);
        return;
      }
      setRepositoryNoticeError(true);
      setRepositoryNotice(
        cause instanceof Error
          ? cause.message
          : "Could not sync this repository.",
      );
    } finally {
      setSyncingRepositoryId(null);
    }
  };
  const alignRepository = async () => {
    if (!alignmentPreflight || alignmentState !== "ready") return;
    setAlignmentState("aligning");
    setAlignmentError("");
    try {
      const result = await onAlignRepository(
        alignmentPreflight.repositoryId,
        alignmentPreflight.effectDigest,
      );
      setAlignmentOpen(false);
      setRepositoryNoticeError(!result.graphRefreshed);
      setRepositoryNotice(
        result.graphRefreshed
          ? `${result.repositoryLabel} aligned ${result.previousBaseCommitOid.slice(0, 8)} → ${result.baseCommitOid.slice(0, 8)}. Backup saved and graph refreshed.`
          : `${result.repositoryLabel} now uses ${result.baseCommitOid.slice(0, 8)}. Backup saved, but the graph needs a re-index.`,
      );
      setAlignmentState("ready");
    } catch (cause) {
      setAlignmentError(
        cause instanceof Error
          ? cause.message
          : "Could not align this repository.",
      );
      setAlignmentState("error");
    }
  };

  return (
    <div
      className={styles.overviewGrid}
      data-ui="workspace-overview.page"
      data-ui-label="Workspace overview"
    >
      {actionError && (materialization || gitlabReview) &&
        !(repositoryNoticeError && (
          repositoryNotice === actionError ||
          (syncBlockedRepositoryId && actionErrorCode === "repository_sync_blocked")
        )) && <section
        aria-label="Workspace recovery"
        className={styles.workspaceRecovery}
        data-ui="workspace-overview.recovery"
        data-ui-label="Workspace status recovery"
      >
        <p role="alert">{actionError}</p>
        {driftDetected && <p>If the change is expected, register it before you continue.</p>}
        <div>
          <button disabled={commandBusy} className={styles.secondaryButton} onClick={driftDetected ? onReconcile : onRefreshWorkspace} type="button">{driftDetected ? "Register changes & re-index" : "Refresh workspace"}</button>
          {onOpenIntegrations && <button disabled={commandBusy} className={styles.secondaryButton} onClick={onOpenIntegrations} type="button">Open integrations</button>}
        </div>
      </section>}
      <div className={styles.mainColumn}>
        {gitlabReview && reviewWorktree && (
          <section
            aria-label="Workspace review action"
            className={styles.reviewWorkspaceCallout}
            data-status={gitlabReview.status}
            data-ui="workspace-overview.review"
            data-ui-label="Workspace review action"
          >
            <div className={styles.reviewWorkspaceSummary}>
              <span className={styles.reviewWorkspaceMeta}>
                <button
                  aria-label={`Open merge request !${gitlabReview.number} in GitLab`}
                  className={styles.reviewWorkspaceLink}
                  disabled={openingGitlabMergeRequestId !== null}
                  onClick={() =>
                    void openGitlabMergeRequest(reviewWorktree, {
                      iid: gitlabReview.number,
                    })
                  }
                  role="link"
                  type="button"
                >
                  GITLAB MR !{gitlabReview.number}
                  <Glyph name="external" size={10} />
                </button>
                <span
                  className={styles.reviewWorkspaceStatus}
                  data-status={gitlabReview.status}
                >
                  {reviewStatusLabel}
                </span>
              </span>
              <h2>{gitlabReview.title ?? `Review ${gitlabReview.repository}`}</h2>
              <p className={styles.reviewWorkspaceOutcome}>{reviewStatusDetail}</p>
              <p className={styles.reviewWorkspaceByline}>
                {gitlabReview.repository}
                {gitlabReview.authorLogin ? ` · ${gitlabReview.authorLogin}` : ""}
              </p>
              {gitlabReview.sourceBranch && gitlabReview.targetBranch && (
                <p className={styles.reviewWorkspaceBranches}>
                  <code>{gitlabReview.sourceBranch}</code>
                  <Glyph name="arrow" size={11} />
                  <code>{gitlabReview.targetBranch}</code>
                </p>
              )}
            </div>
            <div className={styles.reviewWorkspaceActions}>
              {!gitlabReview.status && !reviewInboxFresh && !reviewInboxLoading && onRetryReviewStatus && (
                <button
                  className={styles.reviewWorkspaceSecondaryAction}
                  data-ui="workspace-overview.review-retry"
                  data-ui-label="Retry MR status"
                  onClick={onRetryReviewStatus}
                  type="button"
                >
                  <Glyph name="refresh" size={12} />
                  Retry status
                </button>
              )}
              <button
                className={styles.reviewWorkspaceSecondaryAction}
                disabled={openingGitlabMergeRequestId !== null}
                onClick={() =>
                  void openGitlabMergeRequest(reviewWorktree, {
                    iid: gitlabReview.number,
                  })
                }
                type="button"
              >
                Open in GitLab
                <Glyph name="external" size={11} />
              </button>
              <button
                className={styles.reviewWorkspacePrimaryAction}
                onClick={() => onReviewChanges(reviewWorktree.repositoryId)}
                type="button"
              >
                {gitlabReview.reviewState === "changesAfterApproval"
                  ? "Review new changes"
                  : gitlabReview.status === "merged"
                    ? "View merged changes"
                    : "Review changes"}
                <Glyph name="arrow" size={12} />
              </button>
            </div>
          </section>
        )}
        {gitlabReview && reviewWorktree && reviewAttention}
        {gitlabReview && reviewWorktree ? (
          <>
            {suggestedJiraIssueKey && (
              <section
                aria-label="Review issue context"
                className={styles.reviewContextPanel}
                data-ui="workspace-overview.review-context"
                data-ui-label="Review issue context"
              >
                <span className={styles.reviewContextIcon} aria-hidden="true">
                  <Glyph name="issue" size={15} />
                </span>
                <span>
                  <small>LINKED WORK</small>
                  <strong>{suggestedJiraIssueKey}</strong>
                </span>
                <p>Detected in the merge request title or source branch.</p>
              </section>
            )}
            <section
              aria-label="Review scope"
              className={styles.reviewScopePanel}
              data-ui="workspace-overview.review-scope"
              data-ui-label="Review scope"
            >
              <header>
                <span>
                  <small>REVIEW SCOPE</small>
                  <h2>Repository changes</h2>
                </span>
              </header>
              <div className={styles.reviewScopeRow}>
                <span className={styles.reviewScopeRepository}>
                  <span className={styles.repoGlyph} aria-hidden="true">
                    <Glyph name="branch" size={15} />
                  </span>
                  <span>
                    <strong>{reviewWorktree.label}</strong>
                    <small>
                      {gitlabReview?.sourceBranch ?? reviewWorktree.branchName}
                      {gitlabReview?.targetBranch
                        ? ` → ${gitlabReview.targetBranch}`
                        : ""}
                    </small>
                  </span>
                </span>
                <span className={styles.reviewScopeWork}>
                  {localWorkSummary(reviewWorktree)}
                </span>
                <button
                  onClick={() => onReviewChanges(reviewWorktree.repositoryId)}
                  type="button"
                >
                  View changes
                  <Glyph name="arrow" size={11} />
                </button>
              </div>
            </section>
          </>
        ) : (
          <>
            <WorkspaceProvisionPanel
              workspace={workspace}
              state={actionState}
              commandBusy={commandBusy}
              preflight={preflight}
              materialization={materialization}
              repositoryCatalog={repositoryCatalog}
              error={actionError}
              errorCode={actionErrorCode}
              driftDetected={driftDetected}
              onReview={onReview}
              onFetchBranches={onFetchBranches}
              onReviseBase={onReviseBase}
              onCreateRevisedCopy={onCreateRevisedCopy}
              onReconcile={onReconcile}
              onMaterialize={onMaterialize}
              onReviewRemainingFiles={onReviewRemainingFiles}
              onRecoverSetup={onRecoverSetup}
            />
            <WorkspaceWorkItemsPanel
              client={client}
              onOpenIntegrations={onOpenIntegrations}
              deliveryLabel={workItemDeliveryLabel}
              workspaceId={workspace.id}
              workspaceKey={workspace.key}
              onNotice={onNotice}
            />
            <section
          className={styles.panel}
          data-ui="workspace-overview.repositories"
          data-ui-label="Workspace repositories"
        >
          <div className={styles.panelHeading}>
            <span>
              <small>REPOSITORIES</small>
              <h2>
                {materialization ? "Managed worktrees" : "Repository requests"}
              </h2>
            </span>
            <button
              className={styles.panelInlineAction}
              onClick={onAddRepositories}
              type="button"
            >
              <Glyph name="plus" size={12} />
              Add repositories
            </button>
          </div>
          <div
            className={styles.repoTable}
            role="table"
            aria-label={
              materialization ? "Managed worktrees" : "Repository requests"
            }
          >
            <div className={styles.repoTableHeader} role="row">
              <span role="columnheader">Repository</span>
              <span role="columnheader">Base</span>
              <span role="columnheader">Work</span>
            </div>
            {workspace.repositoryPlans.map((repository) =>
              (() => {
                const created = repository.repositoryId
                  ? materializedById.get(repository.repositoryId)
                  : materializedByLabel.get(repository.label.toLowerCase());
                const catalogMatches = (repositoryCatalog?.repositories ?? []).filter(
                  (item) =>
                    repository.repositoryId
                      ? item.id === repository.repositoryId
                      : item.label.toLowerCase() === repository.label.toLowerCase(),
                );
                const catalogRepository =
                  catalogMatches.length === 1 ? catalogMatches[0] : undefined;
                const upstreamRepositoryId =
                  created?.repositoryId ?? catalogRepository?.id;
                const forgeTarget = repositoryForgeTarget(
                  created?.gitState?.originUrl ?? catalogRepository?.originUrl,
                );
                const workSummary = localWorkSummary(created);
                const mergeRequests =
                  created &&
                  forgeTarget?.forge === "gitlab" &&
                  gitlabInbox.state === "ready"
                    ? gitlabInbox.inbox.mergeRequests.filter(
                        (mergeRequest) =>
                          mergeRequest.repositoryId === created.repositoryId,
                      )
                    : [];
                const reviewForRepository =
                  created &&
                  gitlabReview &&
                  (created.repositoryId === gitlabReview.repositoryId ||
                    created.label === gitlabReview.repository.split("/").at(-1))
                    ? gitlabReview
                    : undefined;
                return (
                  <div
                    className={styles.repoTableRow}
                    role="row"
                    key={repositoryEvidenceKey(
                      repository.repositoryId,
                      repository.label,
                    )}
                  >
                    <span role="cell">
                      <span className={styles.repoGlyph}>
                        <Glyph name="branch" size={15} />
                      </span>
                      {upstreamRepositoryId && forgeTarget ? (
                        <button
                          aria-label={`Open ${repository.label} on ${forgeDisplayName(forgeTarget.forge)}`}
                          className={styles.repositoryLink}
                          disabled={openingRepositoryId !== null}
                          onClick={() =>
                            void openRepositoryUpstream(
                              repository,
                              upstreamRepositoryId,
                              forgeTarget,
                            )
                          }
                          type="button"
                        >
                          {repository.label}
                          <Glyph name="external" size={11} />
                        </button>
                      ) : (
                        <b>{repository.label}</b>
                      )}
                      {created && (materialization?.worktrees.length ?? 0) > 1 && (
                        <button
                          aria-label={`Remove ${repository.label} from this workspace`}
                          className={styles.repoRemoveButton}
                          disabled={commandBusy || removingRepositoryId !== null}
                          onClick={() => setRepositoryToRemove(created)}
                          type="button"
                        >
                          <Glyph name="trash" size={11} />
                        </button>
                      )}
                    </span>
                    <span className={styles.repoBase} role="cell">
                      <span className={styles.repoBaseMeta}>
                        <code>{repository.baseRef}</code>
                        {created && (
                          <>
                          <small>{created.baseCommitOid.slice(0, 8)}</small>
                          <InfoTooltip
                            content={
                              syncingRepositoryId === created.repositoryId
                                ? "Sync in progress"
                                : commandBusy
                                  ? "Workspace command in progress"
                                  : workSummary !== "Clean"
                                    ? "Sync is only available before local work starts. Review this repository instead."
                                  : `Fetch the tracking remote for ${repository.baseRef}, fast-forward this clean worktree, and rebuild the graph`
                            }
                          >
                            <Button
                              aria-label={`Sync ${repository.label} with upstream ${repository.baseRef}`}
                              className={styles.repoSyncButton}
                              isDisabled={
                                commandBusy ||
                                workSummary !== "Clean" ||
                                syncingRepositoryId !== null ||
                                openingRepositoryId !== null
                              }
                              onPress={() => void syncRepository(created)}
                            >
                              <Glyph name="refresh" size={10} />
                              {syncingRepositoryId === created.repositoryId
                                ? "Syncing…"
                                : "Sync"}
                            </Button>
                          </InfoTooltip>
                          </>
                        )}
                      </span>
                    </span>
                    <div className={styles.repoWorkCell} role="cell">
                      <div className={styles.repoLocalWork} role="group" aria-label={`Local work in ${repository.label}`}>
                        <span className={styles.repoWorkLabel}>Local</span>
                        {created?.activity && workSummary !== "Clean" ? (
                          <button
                            aria-label={`Review changes in ${repository.label}: ${workSummary}`}
                            className={styles.repoChangesLink}
                            onClick={() => void reviewRepositoryChanges(created)}
                            type="button"
                          >
                            <StateDot state="attention" />
                            {workSummary}
                            <Glyph name="arrow" size={11} />
                          </button>
                        ) : (
                          <span className={styles.repoSignal}>
                            <StateDot
                              state={created?.activity ? "active" : "planned"}
                            />
                            {workSummary}
                          </span>
                        )}
                      </div>
                      {created && reviewForRepository ? (
                        <span className={styles.repoReviewLinks}>
                          <button
                            aria-label={`Open merge request !${reviewForRepository.number} in GitLab`}
                            className={styles.repoDeliveryLink}
                            disabled={openingGitlabMergeRequestId !== null}
                            onClick={() =>
                              void openGitlabMergeRequest(created, {
                                iid: reviewForRepository.number,
                              })
                            }
                            role="link"
                            type="button"
                          >
                            <Glyph name="external" size={11} />
                            MR !{reviewForRepository.number} ·{
                              reviewForRepository.status === "merged"
                                ? " Merged"
                                : reviewForRepository.status === "closed"
                                  ? " Closed"
                                  : " Open"
                            }
                          </button>
                          <button
                            aria-label={`Review merge request !${reviewForRepository.number} changes in ${repository.label}`}
                            className={styles.repoReviewChangesLink}
                            onClick={() => void reviewRepositoryChanges(created)}
                            type="button"
                          >
                            Review changes
                          </button>
                        </span>
                      ) : created &&
                      workSummary !== "Clean" &&
                      forgeTarget?.forge === "github" ? (
                        <button
                          className={styles.repoDeliveryLink}
                          disabled={
                            commandBusy ||
                            preparingChangeRequestId !== null ||
                            openingChangeRequest
                          }
                          onClick={() => void prepareChangeRequest(created)}
                          type="button"
                        >
                          <Glyph name="branch" size={11} />
                          {preparingChangeRequestId === created.repositoryId
                            ? "Checking…"
                            : "Prepare PR"}
                        </button>
                      ) : created && forgeTarget?.forge === "gitlab" ? (
                          gitlabHandoff?.repositoryId === created.repositoryId ? (
                            <span
                              aria-label={`${repository.label} merge request status`}
                              className={styles.repoDeliveryStatus}
                              data-state={gitlabHandoff.state}
                              role="status"
                            >
                              <span
                                aria-hidden="true"
                                className={styles.repoDeliveryStatusIcon}
                                data-animated={
                                  gitlabHandoff.state === "checking" || undefined
                                }
                              >
                                <Glyph
                                  name={
                                    gitlabHandoff.state === "checking"
                                      ? "refresh"
                                      : "check"
                                  }
                                  size={9}
                                />
                              </span>
                              {gitlabHandoff.state === "checking"
                                ? "Checking GitLab for the MR…"
                                : "MR form opened"}
                            </span>
                          ) : gitlabInbox.state === "loading" ? (
                            <span
                              aria-label={`${repository.label} merge request status`}
                              className={styles.repoDeliveryStatus}
                              role="status"
                            >
                              <span
                                aria-hidden="true"
                                className={styles.repoDeliveryStatusIcon}
                                data-animated="true"
                              >
                                <Glyph name="refresh" size={9} />
                              </span>
                              Checking GitLab…
                            </span>
                          ) : mergeRequests.length > 0 ? (
                            <div className={styles.repoDeliveryFallback}>
                              {mergeRequests.map((mergeRequest) => {
                                const hasNewLocalWork = Boolean(
                                  mergeRequest.sourceBranch === created.branchName &&
                                  mergeRequest.sourceHeadCommitOid &&
                                  created.gitState?.headCommitOid &&
                                  mergeRequest.sourceHeadCommitOid !==
                                    created.gitState.headCommitOid,
                                );
                                return (
                                  <div
                                    aria-label={`Linked MR !${mergeRequest.iid} for ${repository.label}`}
                                    className={styles.repoLinkedMr}
                                    key={mergeRequest.id}
                                    role="group"
                                  >
                                    <span className={styles.repoWorkLabel}>Linked MR</span>
                                    <a
                                      aria-label={`Open ${repository.label} merge request !${mergeRequest.iid} on GitLab: ${mergeRequest.title}`}
                                      className={styles.repoDeliveryLink}
                                      aria-disabled={commandBusy || openingGitlabMergeRequestId !== null}
                                      data-status={mergeRequest.status}
                                      href={mergeRequest.webUrl}
                                      onClick={(event) => {
                                        event.preventDefault();
                                        if (commandBusy || openingGitlabMergeRequestId !== null) return;
                                        void openGitlabMergeRequest(created, mergeRequest);
                                      }}
                                      rel="noreferrer"
                                      target="_blank"
                                    >
                                      <Glyph name="external" size={11} />
                                      {openingGitlabMergeRequestId === created.repositoryId
                                        ? "Opening MR…"
                                        : `${mergeRequest.draft ? "Draft " : ""}MR !${mergeRequest.iid} · ${
                                            mergeRequest.status === "merged"
                                              ? "Merged"
                                              : mergeRequest.status === "closed"
                                                ? "Closed"
                                                : "Open"
                                          }`}
                                      {hasNewLocalWork ? " · New local work" : ""}
                                    </a>
                                    {mergeRequest.sourceBranch !== created.branchName && (
                                      <button
                                        aria-controls={`branch-note-${mergeRequest.id}`}
                                        aria-expanded={openBranchNoteId === mergeRequest.id}
                                        className={styles.repoMrBranchToggle}
                                        data-ui="workspace.repo-branch-mismatch"
                                        data-ui-label="Different branches"
                                        onClick={() =>
                                          setOpenBranchNoteId((current) =>
                                            current === mergeRequest.id ? null : mergeRequest.id,
                                          )
                                        }
                                        type="button"
                                      >
                                        Different branches
                                        <Glyph name="chevron" size={9} />
                                      </button>
                                    )}
                                    {mergeRequest.sourceBranch !== created.branchName &&
                                      openBranchNoteId === mergeRequest.id && (
                                        <div
                                          className={styles.repoMrBranchDetails}
                                          id={`branch-note-${mergeRequest.id}`}
                                        >
                                          <p>This MR is not compared or published from this worktree.</p>
                                          <dl>
                                            <dt>MR</dt>
                                            <dd><code title={mergeRequest.sourceBranch}>{mergeRequest.sourceBranch}</code></dd>
                                            <dt>Local</dt>
                                            <dd><code title={created.branchName}>{created.branchName}</code></dd>
                                          </dl>
                                          <button
                                            className={styles.repoDeliveryLink}
                                            disabled={commandBusy || linkingMergeRequest}
                                            onClick={() => {
                                              setLinkingMergeRequestWorktree(created);
                                              setMergeRequestHint("");
                                              setMergeRequestLinkError("");
                                            }}
                                            type="button"
                                          >
                                            Change MR link
                                          </button>
                                        </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          ) : (workSummary !== "Clean" || agentMrHints.some((proposal) => proposal.repositoryId === created.repositoryId)) &&
                            gitlabInbox.state === "ready" &&
                            gitlabInbox.inbox.state === "fresh" ? (
                            <span className={styles.repoDeliveryActions}>
                              <button
                                className={styles.repoDeliveryLink}
                                disabled={
                                  commandBusy ||
                                  preparingChangeRequestId !== null ||
                                  openingChangeRequest
                                }
                                onClick={() => void prepareChangeRequest(created)}
                                type="button"
                              >
                                <Glyph name="branch" size={11} />
                                {preparingChangeRequestId === created.repositoryId
                                  ? "Checking…"
                                  : "Prepare MR"}
                              </button>
                              {agentMrHintsError && (
                                <span role="status">Agent MR hints unavailable. Retrying…</span>
                              )}
                              {agentMrHints.filter((proposal) =>
                                proposal.repositoryId === created.repositoryId
                              ).slice(0, 1).map((proposal) => (
                                <button
                                  className={styles.repoDeliveryLink}
                                  disabled={commandBusy || linkingMergeRequest}
                                  key={`${proposal.repositoryId}:${proposal.iid}`}
                                  onClick={() => void linkExistingMergeRequest(created, proposal.iid)}
                                  type="button"
                                >
                                  {linkingMergeRequest ? "Checking MR…" : `Link agent MR !${proposal.iid}`}
                                </button>
                              ))}
                            </span>
                          ) : null
                        ) : null}
                    </div>
                  </div>
                );
              })(),
            )}
          </div>
          {repositoryToRemove && (
            <div className={styles.repositoryRemoveConfirm} role="alertdialog" aria-label={`Remove ${repositoryToRemove.label} from this workspace`}>
              <span>
                <strong>Remove {repositoryToRemove.label}?</strong>
                <small>Removes the clean managed worktree. The source checkout and retained branch stay on disk.</small>
              </span>
              <span>
                <Button className={styles.secondaryButton} isDisabled={removingRepositoryId !== null} onPress={() => setRepositoryToRemove(null)}>Cancel</Button>
                <Button className={styles.dangerButton} isDisabled={removingRepositoryId !== null} onPress={() => void removeRepository()}>
                  {removingRepositoryId ? "Removing…" : "Remove repository"}
                </Button>
              </span>
            </div>
          )}
          {repositoryNotice && (
            <div
              className={styles.repositoryNotice}
              data-error={repositoryNoticeError || undefined}
              role={repositoryNoticeError ? "alert" : "status"}
            >
              <span>{repositoryNotice}</span>
              {syncBlockedRepositoryId && (
                <span className={styles.repositoryNoticeActions}>
                  <Button
                    className={styles.secondaryButton}
                    onPress={() => {
                      const created = materialization?.worktrees.find(
                        (worktree) =>
                          worktree.repositoryId === syncBlockedRepositoryId,
                      );
                      if (created) void reviewRepositoryChanges(created);
                    }}
                  >
                    Review work
                  </Button>
                  <Button
                    className={styles.secondaryButton}
                    onPress={onOpenWorkspace}
                  >
                    Open workspace
                  </Button>
                </span>
              )}
              {changeRequestPublishRepositoryId && (
                <span className={styles.repositoryNoticeActions}>
                  <Label className={styles.publishBranchField}>
                    <span>Branch name</span>
                    <Input
                      autoCapitalize="none"
                      autoComplete="off"
                      className={styles.publishBranchInput}
                      maxLength={240}
                      spellCheck={false}
                      value={changeRequestBranchName}
                      onChange={(event) => setChangeRequestBranchName(event.target.value)}
                    />
                  </Label>
                  <Button
                    className={styles.primaryButton}
                    isDisabled={publishingChangeRequestId !== null}
                    onPress={() => void publishChangeRequestBranch()}
                  >
                    <Glyph name="branch" size={11} />
                    {publishingChangeRequestId ? "Publishing…" : "Publish branch"}
                  </Button>
                  <Button
                    className={styles.secondaryButton}
                    onPress={onOpenWorkspace}
                  >
                    Open workspace
                  </Button>
                </span>
              )}
              {changeRequestProposalRepositoryId && (
                <span className={styles.repositoryNoticeActions}>
                  <Button
                    className={styles.primaryButton}
                    isDisabled={requestingChangeRequestProposalId !== null}
                    onPress={() => void requestChangeRequestProposal()}
                  >
                    <Glyph name="play" size={11} />
                    {requestingChangeRequestProposalId
                      ? "Starting agent…"
                      : "Ask agent to prepare"}
                  </Button>
                  <Button
                    className={styles.secondaryButton}
                    onPress={onOpenWorkspace}
                  >
                    Open workspace
                  </Button>
                </span>
              )}
            </div>
          )}
            </section>
            <AgentStatePrototype
              client={client}
              materialized={Boolean(materialization)}
              provider={preferredAgentProvider(workspace.provider) ?? "codex"}
              workspaceId={workspace.id}
            />
          </>
        )}
      </div>
      <RepositoryAlignmentDialog
        error={alignmentError}
        onConfirm={() => void alignRepository()}
        onOpenChange={(open) => {
          setAlignmentOpen(open);
          if (!open) alignmentGeneration.current += 1;
        }}
        onRetry={() => {
          if (alignmentRepositoryId) void reviewRepositoryAlignment(alignmentRepositoryId);
        }}
        open={alignmentOpen}
        preflight={alignmentPreflight}
        state={alignmentState}
      />
      <WorkspaceChangeRequestDialog
        draft={changeRequestDraft}
        error={changeRequestError}
        opening={openingChangeRequest}
        requestingVerification={requestingChangeRequestVerification}
        onOpenChange={(open) => {
          if (!open && !openingChangeRequest) {
            setChangeRequestDraft(null);
            setChangeRequestError("");
          }
        }}
        onRequestVerification={() => void requestChangeRequestVerification()}
        onSubmit={(title, body) => void openChangeRequest(title, body)}
      />
      <Dialog.Root
        open={linkingMergeRequestWorktree !== null}
        onOpenChange={(open) => {
          if (!open && !linkingMergeRequest) {
            setLinkingMergeRequestWorktree(null);
            setMergeRequestLinkError("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className={styles.dialogOverlay} />
          <Dialog.Content
            className={`${styles.portalSurface} ${styles.existingMergeRequestDialog}`}
            data-ui="workspace.link-merge-request-dialog"
            data-ui-label="Link merge request dialog"
          >
            <Dialog.Title>Find existing MR for {linkingMergeRequestWorktree?.label}</Dialog.Title>
            <Dialog.Description>
              Checks this MR in GitLab. This does not change the local branch or worktree.
            </Dialog.Description>
            <form onSubmit={(event) => {
              event.preventDefault();
              const input = mergeRequestHint.trim();
              const iid = Number(input);
              if (!/^[1-9]\d*$/.test(input) || !Number.isSafeInteger(iid)) {
                setMergeRequestLinkError("Enter a valid MR number.");
                return;
              }
              if (linkingMergeRequestWorktree) {
                void linkExistingMergeRequest(linkingMergeRequestWorktree, iid, true);
              }
            }}>
              <label htmlFor="existing-merge-request-hint">MR number</label>
              <input
                autoCapitalize="none"
                autoComplete="off"
                autoFocus
                id="existing-merge-request-hint"
                inputMode="numeric"
                maxLength={16}
                onChange={(event) => {
                  setMergeRequestHint(event.target.value);
                  setMergeRequestLinkError("");
                }}
                placeholder="43"
                value={mergeRequestHint}
              />
              {mergeRequestLinkError && <p role="alert">{mergeRequestLinkError}</p>}
              <div className={styles.dialogActions}>
                <Dialog.Close className={styles.secondaryButton} disabled={linkingMergeRequest}>Cancel</Dialog.Close>
                <button className={styles.primaryButton} disabled={linkingMergeRequest || !mergeRequestHint.trim()} type="submit">
                  {linkingMergeRequest ? "Checking MR…" : "Link MR"}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
