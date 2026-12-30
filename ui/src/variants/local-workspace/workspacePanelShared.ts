import type { AgentProvider, SetupSnapshot, TerminalProvider, WorkspaceProvider } from "../../lib/wtsClient";
import type { Provider } from "./workspaceTypes";

/** Shared between the workspace shell and its extracted panels. */

export type WorkspaceActionState =
  | "idle"
  | "checking"
  | "ready"
  | "blocked"
  | "materializing"
  | "materialized"
  | "opening"
  | "error";

export const providerFromView: Record<WorkspaceProvider, Provider> = {
  codex: "Codex",
  openCode: "OpenCode",
  hermes: "Hermes",
  vsCode: "VS Code",
  copilot: "Copilot",
};

export function preferredAgentProvider(provider: Provider): AgentProvider | null {
  switch (provider) {
    case "Codex":
      return "codex";
    case "OpenCode":
      return "openCode";
    case "Hermes":
      return "hermes";
    case "Copilot":
      return "copilot";
    case "VS Code":
      return null;
  }
}

export function preferredTerminalProvider(
  integrations?: SetupSnapshot["integrations"],
): TerminalProvider {
  const warp = integrations?.find((item) => item.id === "warp");
  return warp?.installation === "detected" && warp.status !== "error"
    ? "warp"
    : "terminal";
}

export const terminalNames: Record<TerminalProvider, string> = {
  terminal: "Terminal",
  warp: "Warp",
};
