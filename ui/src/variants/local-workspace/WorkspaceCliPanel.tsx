import type { AgentProvider } from "../../lib/wtsClient";
import type { SetupSnapshot } from "../../lib/wtsClient";
import type { TerminalProvider } from "../../lib/wtsClient";
import type { Workspace } from "./workspaceTypes";
import type { WorkspaceCliLaunchResult } from "../../lib/wtsClient";
import type { WorkspaceMaterialization } from "../../lib/wtsClient";
import { AdapterPlaceholder } from "./AdapterPlaceholder";
import { Button } from "react-aria-components";
import { Glyph } from "./Glyph";
import { InfoTooltip } from "./InfoTooltip";
import { preferredTerminalProvider } from "./workspacePanelShared";
import { providerFromView } from "./workspacePanelShared";
import { providerMarks } from "./workspaceCreation";
import { terminalNames } from "./workspacePanelShared";
import { useEffect } from "react";
import { useRef } from "react";
import { useState } from "react";
import styles from "./LocalWorkspace.module.css";

type CliPanelState =
  "idle" | "launching" | "openingVscode" | "accepted" | "error";

const cliProviderCommands: Record<AgentProvider, string> = {
  codex: "codex --sandbox workspace-write --ask-for-approval on-request",
  openCode: "opencode .",
  hermes: "hermes chat --tui",
  copilot: "copilot",
};


function providerSetupLabel(
  provider: AgentProvider,
  integrations: SetupSnapshot["integrations"] | undefined,
): string {
  const integration = integrations?.find((item) => item.id === provider);
  if (!integration) return "Setup not checked";
  if (integration.installation === "missing") return "Not detected";
  if (integration.setup === "needsAuth") return "Sign-in handled by CLI";
  if (integration.status === "ready") {
    return integration.version
      ? `Detected · ${integration.version}`
      : "Detected";
  }
  return integration.detail || "Detected · setup may be required";
}

export function WorkspaceCliPanel({
  workspace,
  materialization,
  onOpenCli,
  onOpenVscode,
  draft,
  onRetryBrief,
  focusRevision,
  integrations,
}: {
  workspace: Workspace;
  materialization: WorkspaceMaterialization | null;
  onOpenCli: (
    provider: AgentProvider,
    terminal: TerminalProvider,
  ) => Promise<WorkspaceCliLaunchResult>;
  onOpenVscode: () => Promise<boolean>;
  draft: {
    prompt: string;
    revision: number;
    briefState: "saving" | "ready" | "error";
    briefDisplayPath?: string;
    briefError?: string;
  } | null;
  onRetryBrief: () => void;
  focusRevision: number;
  integrations?: SetupSnapshot["integrations"];
}) {
  const preferred: AgentProvider =
    workspace.provider === "OpenCode"
      ? "openCode"
      : workspace.provider === "Hermes"
        ? "hermes"
        : workspace.provider === "Copilot"
          ? "copilot"
          : "codex";
  const [provider, setProvider] = useState<AgentProvider>(preferred);
  const warpIntegration = integrations?.find((item) => item.id === "warp");
  const warpAvailable =
    warpIntegration?.installation === "detected" &&
    warpIntegration.status !== "error";
  const preferredTerminal = preferredTerminalProvider(integrations);
  const [terminal, setTerminal] = useState<TerminalProvider>(preferredTerminal);
  const [state, setState] = useState<CliPanelState>("idle");
  const [message, setMessage] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pending = state === "launching" || state === "openingVscode";

  useEffect(() => {
    setProvider(preferred);
    setTerminal(preferredTerminal);
    setState("idle");
    setMessage("");
  }, [preferred, preferredTerminal, workspace.id]);

  useEffect(() => {
    if (focusRevision > 0) {
      headingRef.current?.focus();
    }
  }, [focusRevision]);

  const copyValue = async (value: string, success: string, announce = true) => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard access is unavailable.");
      }
      await navigator.clipboard.writeText(value);
      if (announce) {
        setState("idle");
        setMessage(success);
      }
      return true;
    } catch {
      setState("error");
      setMessage("Could not copy. Select the text manually.");
      return false;
    }
  };

  const openCli = async (requestedProvider: AgentProvider) => {
    if (!materialization || pending) return;
    const requestedTerminal = terminal;
    const terminalName = terminalNames[requestedTerminal];
    setProvider(requestedProvider);
    setState("launching");
    setMessage(
      `Requesting a new ${terminalName} window for ${providerFromView[requestedProvider]}…`,
    );
    try {
      const result = await onOpenCli(requestedProvider, requestedTerminal);
      if (
        result.workspaceId !== workspace.id ||
        result.provider !== requestedProvider ||
        result.terminal !== requestedTerminal ||
        result.workspaceDisplayPath !== materialization.workspaceDisplayPath ||
        !result.accepted
      ) {
        throw new Error("Received a mismatched CLI launch handoff.");
      }
      setState("accepted");
      setMessage(
        draft
          ? `${providerFromView[requestedProvider]} opened in ${terminalName}. The agent can read WTS.md from the workspace root.`
          : `${providerFromView[requestedProvider]} opened in ${terminalName} at the workspace root.`,
      );
    } catch (error) {
      setState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : `${terminalName} did not accept the CLI launch.`,
      );
    }
  };

  const openVscode = async () => {
    if (pending) return;
    setState("openingVscode");
    setMessage("Opening the workspace in VS Code…");
    const opened = await onOpenVscode();
    if (!opened) {
      setState("error");
      setMessage(
        draft
          ? "VS Code could not open the workspace. WTS.md remains saved at the workspace root."
          : "VS Code could not open the workspace.",
      );
      return;
    }
    setState("accepted");
    setMessage(
      draft
        ? "Workspace opened in VS Code. WTS.md remains the durable agent brief at the workspace root."
        : "Workspace opened in VS Code.",
    );
  };

  if (!materialization) {
    return (
      <AdapterPlaceholder
        eyebrow="WORKSPACE CLI"
        title="Create the worktrees before opening a CLI"
        description="Launches an interactive provider only after the workspace boundary is verified."
        next="Review and create the workspace in Overview, then return to CLI."
      />
    );
  }

  return (
    <section
      aria-busy={pending || undefined}
      aria-labelledby="workspace-cli-title"
      className={styles.workspaceCliPanel}
      data-ui="workspace-launcher.panel"
      data-ui-label="Workspace launcher"
    >
      <header className={styles.cliPanelHeader}>
        <span className={styles.cliPanelIcon}>
          <Glyph name="terminal" size={22} />
        </span>
        <div>
          <small>WORKSPACE CLI</small>
          <h2 id="workspace-cli-title" ref={headingRef} tabIndex={-1}>
            Start an agent in {workspace.key}
          </h2>
          <p>
            Reopen this workspace directly in an editor or agent. Every launch
            uses the same workspace root.
          </p>
        </div>
      </header>

      <div
        className={styles.cliWorkspaceContext}
        data-ui="workspace-launcher.location"
        data-ui-label="Workspace location"
      >
        <span>
          <small>WORKING DIRECTORY</small>
          <InfoTooltip content={materialization.workspaceDisplayPath}>
            <code tabIndex={0}>
              {materialization.workspaceDisplayPath}
            </code>
          </InfoTooltip>
        </span>
        <Button
          isDisabled={pending}
          onPress={() =>
            void copyValue(
              materialization.workspaceDisplayPath,
              "Workspace path copied.",
            )
          }
        >
          <Glyph name="copy" size={13} /> Copy path
        </Button>
      </div>

      <div className={styles.cliLaunchLayout}>
        <section
          aria-labelledby="cli-provider-title"
          className={styles.cliLaunchCard}
          data-ui="workspace-launcher.apps"
          data-ui-label="Open workspace options"
        >
          <div className={styles.cliSectionHeading}>
            <span>
              <small>OPEN WITH</small>
              <h3 id="cli-provider-title">Open this workspace</h3>
            </span>
            <small>Agents open in {terminalNames[terminal]}</small>
          </div>

          <div
            aria-label="Open workspace with"
            className={styles.cliProviderPicker}
            role="group"
          >
            <button
              aria-label={
                draft
                  ? `Open ${providerFromView[preferred]} with WTS.md`
                  : `Open ${providerFromView[preferred]}`
              }
              data-primary
              disabled={
                pending || (draft !== null && draft.briefState !== "ready")
              }
              onClick={() => void openCli(preferred)}
              type="button"
            >
              <span>{providerMarks[providerFromView[preferred]]}</span>
              <b>
                {state === "launching" && provider === preferred
                  ? `Opening ${providerFromView[preferred]}…`
                  : `Open ${providerFromView[preferred]} in ${terminalNames[terminal]}`}
              </b>
              <small>{providerSetupLabel(preferred, integrations)}</small>
            </button>
            <button
              aria-label="Open workspace in VS Code"
              data-editor
              disabled={pending}
              onClick={() => void openVscode()}
              type="button"
            >
              <span>{providerMarks["VS Code"]}</span>
              <b>
                {state === "openingVscode"
                  ? "Opening VS Code…"
                  : "Open VS Code"}
              </b>
              <small>Existing multi-root workspace</small>
            </button>
            <div className={styles.cliAlternatives}>
              <small>OTHER AGENTS</small>
              {(["codex", "openCode", "hermes"] as const)
                .filter((item) => item !== preferred)
                .map((item) => (
                  <button
                    aria-label={
                      draft
                        ? `Open ${providerFromView[item]} with WTS.md`
                        : `Open ${providerFromView[item]}`
                    }
                    disabled={
                      pending ||
                      (draft !== null && draft.briefState !== "ready")
                    }
                    key={item}
                    onClick={() => void openCli(item)}
                    type="button"
                  >
                    <span>{providerMarks[providerFromView[item]]}</span>
                    <b>
                      {state === "launching" && provider === item
                        ? `Opening ${providerFromView[item]}…`
                        : `Open ${providerFromView[item]}`}
                    </b>
                    <small>{providerSetupLabel(item, integrations)}</small>
                  </button>
                ))}
            </div>
          </div>

          <div className={styles.cliTerminalRow}>
            <span>
              <small>TERMINAL</small>
              <b>Open the session in</b>
            </span>
            <div aria-label="Terminal application" role="group">
              {(["warp", "terminal"] as const).map((item) => (
                <InfoTooltip
                  key={item}
                  content={
                    item === "warp" && !warpAvailable
                      ? "Warp.app was not detected in Applications"
                      : pending
                        ? "CLI launch in progress"
                        : undefined
                  }
                >
                  <Button
                    aria-pressed={terminal === item}
                    isDisabled={pending || (item === "warp" && !warpAvailable)}
                    onPress={() => {
                      setTerminal(item);
                      setMessage("");
                      setState("idle");
                    }}
                  >
                    {item === "warp" ? "WP" : ">_"}
                    <span>{terminalNames[item]}</span>
                    {item === "warp" && warpAvailable && <small>Detected</small>}
                  </Button>
                </InfoTooltip>
              ))}
            </div>
          </div>

          <p className={styles.cliLaunchNote}>
            Agent buttons open a foreground {terminalNames[terminal]} session.
            VS Code reopens the existing multi-root workspace.
          </p>
        </section>
      </div>

      {draft && (
        <section
          aria-labelledby="prepared-cli-task-title"
          className={styles.cliPreparedTask}
          data-ui="workspace-launcher.task"
          data-ui-label="Prepared agent task"
        >
          <span className={styles.cliPreparedTaskIcon}>
            <Glyph name="code" size={17} />
          </span>
          <div className={styles.cliPreparedTaskCopy}>
            <small>PREPARED FROM VERIFICATION</small>
            <h3 id="prepared-cli-task-title">
              {draft.briefState === "saving"
                ? "Saving WTS.md…"
                : draft.briefState === "error"
                  ? "WTS.md could not be saved"
                  : "WTS.md is ready"}
            </h3>
            <p>
              {draft.briefState === "ready"
                ? `The durable brief is saved outside the repository worktrees at ${draft.briefDisplayPath ?? "the workspace root"}. Agents opened here read it first.`
                : draft.briefState === "error"
                  ? draft.briefError
                  : "Updating the workspace agent brief…"}
            </p>
            <details className={styles.cliPreparedTaskPreview}>
              <summary>Review prepared prompt</summary>
              <pre aria-label="Prepared CLI task">{draft.prompt}</pre>
            </details>
          </div>
          {draft.briefState === "error" && (
            <div className={styles.cliPreparedTaskActions}>
              <button
                className={styles.secondaryAction}
                disabled={pending}
                onClick={onRetryBrief}
                type="button"
              >
                Save WTS.md again
              </button>
            </div>
          )}
        </section>
      )}

      {message && (
        <div className={styles.cliPanelMessages}>
          <p
            aria-live={state === "error" ? "assertive" : "polite"}
            data-error={state === "error" || undefined}
            role={state === "error" ? "alert" : "status"}
          >
            {message}
          </p>
        </div>
      )}

      <details className={styles.cliLaunchDetails}>
        <summary>Launch details</summary>
        <dl>
          <div>
            <dt>Provider command</dt>
            <dd>
              <code>{cliProviderCommands[provider]}</code>
            </dd>
          </div>
          <div>
            <dt>Process owner</dt>
            <dd>{terminalNames[terminal]} after handoff</dd>
          </div>
          <div>
            <dt>WTS lifecycle visibility</dt>
            <dd>Launch accepted or rejected only</dd>
          </div>
        </dl>
      </details>
    </section>
  );
}
