import type { AgentProvider } from "../../lib/wtsClient";
import type { AgentRunResult } from "../../lib/wtsClient";
import type { FormEvent } from "react";
import type { GraphIndexResult } from "../../lib/wtsClient";
import type { Workspace } from "./workspaceTypes";
import type { WorkspaceAgentEvidence } from "../../lib/wtsClient";
import type { WorkspaceClient } from "../../lib/wtsClient";
import type { WorkspaceGraphManifest } from "../../lib/wtsClient";
import type { WorkspaceMaterialization } from "../../lib/wtsClient";
import { AdapterPlaceholder } from "./AdapterPlaceholder";
import { Glyph } from "./Glyph";
import { preferredAgentProvider } from "./workspacePanelShared";
import { providerFromView } from "./workspacePanelShared";
import { providerMarks } from "./workspaceCreation";
import { useCallback } from "react";
import { useEffect } from "react";
import { useMemo } from "react";
import { useRef } from "react";
import { useState } from "react";
import { useVisiblePolling } from "../../lib/useVisiblePolling";
import styles from "./LocalWorkspace.module.css";

const AGENT_EVIDENCE_POLL_INTERVAL_MS = 1_000;
const AGENT_EVIDENCE_POLL_LIMIT = 120;
const RECENT_AGENT_RUN_LIMIT = 8;

type AgentRequestState =
  "idle" | "graphRequestPending" | "agentRequestPending" | "complete" | "error";

function agentDurationLabel(durationMs: number | null): string {
  if (durationMs === null) return "Pending";
  if (durationMs < 1_000) return `${durationMs} ms`;
  const seconds = durationMs / 1_000;
  return seconds < 60
    ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`
    : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

function agentTimestampLabel(unixMs: number): string {
  return new Date(unixMs).toLocaleString();
}

function agentTimestampValue(unixMs: number): string {
  return new Date(unixMs).toISOString();
}

function agentRunStateLabel(state: WorkspaceAgentEvidence["state"]): string {
  switch (state) {
    case "running":
      return "Accepted / preparing";
    case "succeeded":
      return "Succeeded";
    case "failed":
      return "Failed";
  }
}

function agentRunFailureLabel(
  failure: WorkspaceAgentEvidence["failure"],
): string | null {
  switch (failure) {
    case "unavailable":
      return "Provider unavailable";
    case "spawnFailed":
      return "Provider could not be started";
    case "timedOut":
      return "Timed out";
    case "outputTooLarge":
      return "Output limit exceeded";
    case "providerFailed":
      return "Provider reported failure";
    case null:
      return null;
  }
}

export function AgentWorkspacePanel({
  workspace,
  materialization,
  onIndexGraph,
  onRunAgent,
  draft,
  client,
}: {
  workspace: Workspace;
  materialization: WorkspaceMaterialization | null;
  onIndexGraph: () => Promise<GraphIndexResult>;
  onRunAgent: (
    provider: AgentProvider,
    prompt: string,
  ) => Promise<AgentRunResult>;
  draft: { prompt: string; revision: number } | null;
  client: WorkspaceClient;
}) {
  const preferred = preferredAgentProvider(workspace.provider) ?? "codex";
  const [provider, setProvider] = useState<AgentProvider>(preferred);
  const [prompt, setPrompt] = useState("");
  const [requestState, setRequestState] = useState<AgentRequestState>("idle");
  const [requestStartedAt, setRequestStartedAt] = useState<number | null>(null);
  const [requestElapsedMs, setRequestElapsedMs] = useState(0);
  const [result, setResult] = useState<AgentRunResult | null>(null);
  const [message, setMessage] = useState("");
  const [evidenceRuns, setEvidenceRuns] = useState<WorkspaceAgentEvidence[]>(
    [],
  );
  const [graphEvidence, setGraphEvidence] =
    useState<WorkspaceGraphManifest | null>(null);
  const [evidenceState, setEvidenceState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [evidenceError, setEvidenceError] = useState("");
  const [activityOpen, setActivityOpen] = useState(false);
  const requestGenerationRef = useRef(0);
  const evidenceReadGenerationRef = useRef(0);
  const graphReady = materialization?.graph.status === "ready";
  const requestPending =
    requestState === "graphRequestPending" ||
    requestState === "agentRequestPending";
  const canRun = Boolean(
    materialization && graphReady && prompt.trim() && !requestPending,
  );

  const promptStarters = useMemo(
    () => [
      {
        label: "Verify workspace index",
        prompt: `Verify the local structural index for workspace ${workspace.key}. Read graphify-out/graph.json directly and summarize the repositories, important relationships, and any obvious gaps. Do not run commands, tests, or tools, and do not modify any files.`,
      },
      {
        label: "Plan workspace checks",
        prompt: `For workspace ${workspace.key}, read graphify-out/graph.json directly and identify evidence-backed, workspace-specific user journeys and checks. Do not assume WTS application chrome is part of the workspace. Do not run commands, tests, or tools, and do not modify any files.`,
      },
      {
        label: "Review current changes",
        prompt: `Review the current changes in workspace ${workspace.key}. Call out correctness risks, missing tests, and any workspace-boundary concerns before proposing fixes.`,
      },
    ],
    [workspace.key],
  );

  const refreshEvidence = useCallback(
    async (showLoading: boolean) => {
      const generation = ++evidenceReadGenerationRef.current;
      if (showLoading) {
        setEvidenceState("loading");
        setEvidenceError("");
      }
      try {
        const evidence = await client.getWorkspaceEvidence(workspace.id);
        if (generation !== evidenceReadGenerationRef.current) return;
        setEvidenceRuns(evidence?.agentRuns ?? []);
        setGraphEvidence(evidence?.graphManifest ?? null);
        setEvidenceState("ready");
        setEvidenceError("");
      } catch (error) {
        if (generation !== evidenceReadGenerationRef.current) return;
        setEvidenceState("error");
        setEvidenceError(
          error instanceof Error
            ? error.message
            : "Durable activity could not be read.",
        );
      }
    },
    [client, workspace.id],
  );

  useEffect(() => {
    requestGenerationRef.current += 1;
    setProvider(preferred);
    setPrompt(draft?.prompt ?? "");
    setResult(null);
    setMessage("");
    setRequestState("idle");
    setRequestStartedAt(null);
    setRequestElapsedMs(0);
    setActivityOpen(false);
    return () => {
      requestGenerationRef.current += 1;
    };
  }, [draft?.prompt, draft?.revision, preferred, workspace.id]);

  useEffect(() => {
    evidenceReadGenerationRef.current += 1;
    if (!materialization) {
      setEvidenceRuns([]);
      setGraphEvidence(null);
      setEvidenceState("idle");
      setEvidenceError("");
      return;
    }
    void refreshEvidence(true);
    return () => {
      evidenceReadGenerationRef.current += 1;
    };
  }, [materialization, refreshEvidence]);

  useEffect(() => {
    if (requestState !== "agentRequestPending" || !materialization) {
      return;
    }
    let cancelled = false;
    let attempts = 0;
    let timeoutId: number | undefined;
    const poll = async () => {
      attempts += 1;
      await refreshEvidence(false);
      if (!cancelled && attempts < AGENT_EVIDENCE_POLL_LIMIT) {
        timeoutId = window.setTimeout(
          () => void poll(),
          AGENT_EVIDENCE_POLL_INTERVAL_MS,
        );
      }
    };
    timeoutId = window.setTimeout(
      () => void poll(),
      AGENT_EVIDENCE_POLL_INTERVAL_MS,
    );
    return () => {
      cancelled = true;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [materialization, refreshEvidence, requestState]);

  useEffect(() => {
    if (requestPending && requestStartedAt !== null) {
      setRequestElapsedMs(Math.max(0, Date.now() - requestStartedAt));
    }
  }, [requestPending, requestStartedAt]);

  useVisiblePolling(
    () => {
      if (requestPending && requestStartedAt !== null) {
        setRequestElapsedMs(Math.max(0, Date.now() - requestStartedAt));
      }
    },
    1000,
    { enabled: Boolean(requestPending && requestStartedAt !== null) },
  );

  const indexGraph = async () => {
    if (requestPending) return;
    const generation = ++requestGenerationRef.current;
    const startedAt = Date.now();
    setRequestState("graphRequestPending");
    setRequestStartedAt(startedAt);
    setRequestElapsedMs(0);
    setResult(null);
    setMessage("");
    setActivityOpen(true);
    try {
      const indexed = await onIndexGraph();
      if (generation !== requestGenerationRef.current) return;
      const elapsed = Math.max(0, Date.now() - startedAt);
      setRequestElapsedMs(elapsed);
      setMessage(
        `Index request returned after ${agentDurationLabel(elapsed)}. ${indexed.detail}`,
      );
      setRequestState("complete");
      void refreshEvidence(false);
    } catch (error) {
      if (generation !== requestGenerationRef.current) return;
      const elapsed = Math.max(0, Date.now() - startedAt);
      setRequestElapsedMs(elapsed);
      setMessage(
        `Index request returned an error after ${agentDurationLabel(elapsed)}. ${
          error instanceof Error ? error.message : "Graph indexing failed."
        }`,
      );
      setRequestState("error");
      void refreshEvidence(false);
    }
  };

  const runAgent = async (event: FormEvent) => {
    event.preventDefault();
    if (!canRun) return;
    const generation = ++requestGenerationRef.current;
    const startedAt = Date.now();
    const requestedProvider = provider;
    setRequestState("agentRequestPending");
    setRequestStartedAt(startedAt);
    setRequestElapsedMs(0);
    setResult(null);
    setMessage("");
    setActivityOpen(true);
    try {
      const next = await onRunAgent(requestedProvider, prompt);
      if (generation !== requestGenerationRef.current) return;
      const elapsed = Math.max(0, Date.now() - startedAt);
      setRequestElapsedMs(elapsed);
      setResult(next);
      setRequestState(next.succeeded ? "complete" : "error");
      setMessage(
        next.succeeded
          ? `Current response returned after ${agentDurationLabel(elapsed)}. The adapter ran for ${agentDurationLabel(next.durationMs)}.`
          : `Current response returned after ${agentDurationLabel(elapsed)}. ${providerFromView[requestedProvider]} did not complete successfully.`,
      );
      void refreshEvidence(false);
    } catch (error) {
      if (generation !== requestGenerationRef.current) return;
      const elapsed = Math.max(0, Date.now() - startedAt);
      setRequestElapsedMs(elapsed);
      setMessage(
        `Run request returned an error after ${agentDurationLabel(elapsed)}. ${
          error instanceof Error ? error.message : "The agent request failed."
        } Durable evidence may still update if backend work continued.`,
      );
      setRequestState("error");
      void refreshEvidence(false);
    }
  };

  const recentRuns = useMemo(
    () =>
      [...evidenceRuns]
        .sort(
          (left, right) =>
            right.startedAtUnixMs - left.startedAtUnixMs ||
            right.runId.localeCompare(left.runId),
        )
        .slice(0, RECENT_AGENT_RUN_LIMIT),
    [evidenceRuns],
  );
  const requestStatus =
    requestState === "graphRequestPending"
      ? `Index request sent from this view · ${agentDurationLabel(requestElapsedMs)} elapsed. Indexing progress is not reported by this API.`
      : requestState === "agentRequestPending"
        ? `Run request sent from this view · ${agentDurationLabel(requestElapsedMs)} elapsed. Provider admission and process start are not reported by this API.`
        : message;
  const providerBoundary =
    provider === "codex"
      ? "Codex runs with WTS workspace-write sandboxing. Provider sign-in still remains Codex-owned."
      : `${providerFromView[provider]} keeps provider-owned confinement and permission behavior. This workspace is its working directory.`;

  if (!materialization) {
    return (
      <AdapterPlaceholder
        eyebrow="WORKSPACE ASSISTANT"
        title="Create the worktrees before delegating"
        description="The assistant starts an agent only after the workspace boundary is verified."
        next="Review and create the workspace in Overview, then return to Assistant."
      />
    );
  }

  return (
    <section
      aria-busy={requestPending || undefined}
      aria-labelledby="workspace-assistant-title"
      className={styles.agentWorkspacePanel}
      data-ui="workspace-overview.assistant"
      data-ui-label="Workspace assistant"
    >
      <header className={styles.agentPanelHeader}>
        <span className={styles.adapterIcon}>
          <Glyph name="terminal" size={22} />
        </span>
        <div>
          <small>ON-DEMAND WORKSPACE ASSISTANT</small>
          <h2 id="workspace-assistant-title">
            Work with an agent inside {workspace.key}
          </h2>
          <p>
            Starts the selected provider with this workspace as its working
            directory only after you submit. The local index is not injected
            automatically; ask the provider to read{" "}
            <code>graphify-out/graph.json</code> when you want it used.
          </p>
        </div>
        {graphReady && (
          <span
            aria-label="Workspace index available at graphify-out/graph.json"
            className={styles.agentBoundaryBadge}
          >
            Index available
          </span>
        )}
      </header>

      {!graphReady && (
        <section
          aria-labelledby="assistant-index-required-title"
          className={styles.graphActionCard}
        >
          <span className={styles.graphTile}>
            <Glyph name="code" size={17} />
          </span>
          <div>
            <b id="assistant-index-required-title">Workspace index required</b>
            <small>
              Graphify writes a local structural index to{" "}
              <code>graphify-out/graph.json</code> without calling an LLM.
            </small>
          </div>
          <button
            className={styles.secondaryAction}
            disabled={requestPending}
            onClick={() => void indexGraph()}
            type="button"
          >
            {requestState === "graphRequestPending"
              ? "Request pending…"
              : "Build index"}
          </button>
        </section>
      )}

      <form className={styles.agentComposer} onSubmit={runAgent}>
        <fieldset disabled={requestPending}>
          <legend>Provider</legend>
          <div className={styles.agentProviderPicker}>
            {(["codex", "openCode", "hermes"] as const).map((item) => (
              <button
                aria-pressed={provider === item}
                key={item}
                onClick={() => setProvider(item)}
                type="button"
              >
                <span>{providerMarks[providerFromView[item]]}</span>
                {providerFromView[item]}
              </button>
            ))}
          </div>
        </fieldset>
        <label htmlFor="agent-prompt">Task for the agent</label>
        <div
          aria-label="Quick prompt starters"
          className={styles.agentPromptStarters}
          role="group"
        >
          {promptStarters.map((starter) => (
            <button
              disabled={requestPending}
              key={starter.label}
              onClick={() => setPrompt(starter.prompt)}
              type="button"
            >
              {starter.label}
            </button>
          ))}
        </div>
        <textarea
          disabled={requestPending}
          id="agent-prompt"
          maxLength={16_384}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="Describe the change, investigation, or test you want completed…"
          rows={6}
          value={prompt}
        />
        <div className={styles.agentComposerFooter}>
          <span>
            <Glyph name="warning" size={13} />
            {providerBoundary}
          </span>
          <button
            className={styles.primaryAction}
            disabled={!canRun}
            type="submit"
          >
            <Glyph name="play" size={13} />
            {requestState === "agentRequestPending"
              ? "Request pending…"
              : `Run ${providerFromView[provider]}`}
          </button>
        </div>
      </form>

      {requestStatus && (
        <p
          aria-atomic="true"
          aria-live={requestState === "error" ? "assertive" : "polite"}
          className={styles.agentMessage}
          data-error={requestState === "error" || undefined}
          role={requestState === "error" ? "alert" : "status"}
        >
          {requestStatus}
        </p>
      )}

      <details
        aria-labelledby="assistant-activity-title"
        className={styles.agentActivity}
        onToggle={(event) => setActivityOpen(event.currentTarget.open)}
        open={activityOpen}
      >
        <summary>
          <div>
            <small>VERBOSE LOCAL EVIDENCE</small>
            <h3 id="assistant-activity-title">Activity</h3>
          </div>
          <span>
            {evidenceState === "loading"
              ? "Reading…"
              : `${graphEvidence ? "1 index · " : ""}${recentRuns.length} run${recentRuns.length === 1 ? "" : "s"}`}
          </span>
        </summary>
        {graphEvidence && (
          <article
            className={styles.agentGraphEvidence}
            data-state={graphEvidence.status}
          >
            <header>
              <span className={styles.graphTile}>
                <Glyph name="code" size={15} />
              </span>
              <div>
                <h4>Graph index</h4>
                <p>{graphEvidence.detail}</p>
              </div>
              <strong>
                {graphEvidence.status === "ready"
                  ? "Available"
                  : graphEvidence.status === "failed"
                    ? "Failed"
                    : "Not started"}
              </strong>
            </header>
            <dl>
              <div>
                <dt>Indexed</dt>
                <dd>
                  {graphEvidence.indexedAtUnixMs === null ? (
                    "Not recorded"
                  ) : (
                    <time
                      dateTime={agentTimestampValue(
                        graphEvidence.indexedAtUnixMs,
                      )}
                    >
                      {agentTimestampLabel(graphEvidence.indexedAtUnixMs)}
                    </time>
                  )}
                </dd>
              </div>
              <div>
                <dt>Graph path</dt>
                <dd>
                  <code>
                    {graphEvidence.graphDisplayPath ?? "Not recorded"}
                  </code>
                </dd>
              </div>
              <div>
                <dt>Graph SHA-256</dt>
                <dd>
                  <code>{graphEvidence.graphSha256 ?? "Not recorded"}</code>
                </dd>
              </div>
            </dl>
            <p className={styles.agentGraphFreshness}>
              This is the latest retained index evidence. Current worktree
              freshness is not asserted here.
            </p>
          </article>
        )}
        {evidenceState === "error" && (
          <p className={styles.agentActivityEmpty} data-error>
            Durable activity is unavailable. {evidenceError}
          </p>
        )}
        {evidenceState !== "error" && recentRuns.length === 0 && (
          <p className={styles.agentActivityEmpty}>
            {evidenceState === "loading"
              ? "Reading retained run summaries from this workspace…"
              : "No retained agent runs for this workspace yet."}
          </p>
        )}
        {recentRuns.length > 0 && (
          <ol
            aria-label="Recent durable agent runs"
            className={styles.agentActivityList}
          >
            {recentRuns.map((run) => {
              const failure = agentRunFailureLabel(run.failure);
              return (
                <li data-state={run.state} key={run.runId}>
                  <span
                    aria-hidden="true"
                    className={styles.agentActivityDot}
                  />
                  <div className={styles.agentActivityRun}>
                    <div className={styles.agentActivityTitle}>
                      <b>{providerFromView[run.provider]}</b>
                      <span>{agentRunStateLabel(run.state)}</span>
                      {failure && <em>{failure}</em>}
                    </div>
                    <dl>
                      <div>
                        <dt>Run ID</dt>
                        <dd>
                          <code>{run.runId}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Started</dt>
                        <dd>
                          <time
                            dateTime={agentTimestampValue(run.startedAtUnixMs)}
                          >
                            {agentTimestampLabel(run.startedAtUnixMs)}
                          </time>
                        </dd>
                      </div>
                      <div>
                        <dt>Completed</dt>
                        <dd>
                          {run.completedAtUnixMs === null ? (
                            "Not recorded"
                          ) : (
                            <time
                              dateTime={agentTimestampValue(
                                run.completedAtUnixMs,
                              )}
                            >
                              {agentTimestampLabel(run.completedAtUnixMs)}
                            </time>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Duration</dt>
                        <dd>{agentDurationLabel(run.durationMs)}</dd>
                      </div>
                      <div>
                        <dt>Prompt SHA-256</dt>
                        <dd>
                          <code>{run.promptSha256}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Output SHA-256</dt>
                        <dd>
                          <code>{run.outputSha256 ?? "Not recorded"}</code>
                        </dd>
                      </div>
                    </dl>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <p className={styles.agentActivityNote}>
          <Glyph name="file" size={13} />
          “Accepted / preparing” is durable WTS evidence. It does not confirm
          that a provider process has spawned.
        </p>
      </details>

      {result && (
        <section
          aria-labelledby="agent-current-output-title"
          className={styles.agentOutput}
          data-ui="workspace-overview.agent-output"
          data-ui-label="Agent response"
        >
          <header>
            <span aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <h3 id="agent-current-output-title">
              Current response — not retained
            </h3>
            <small>{providerFromView[result.provider]}</small>
          </header>
          <pre
            aria-label={`${providerFromView[result.provider]} current response, not retained`}
            role="region"
            tabIndex={0}
          >
            {result.output}
          </pre>
        </section>
      )}
    </section>
  );
}
