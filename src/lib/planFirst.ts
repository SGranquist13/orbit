import type { AgentKind } from "./ipc";

/** Codex's read-only sandbox does not cover MCP servers set up in its own settings, so say so. */
export function planFirstNote(agent: AgentKind): string {
  return agent === "codex" ? "Codex can't write files for this message, but MCP servers from your own Codex settings still load and are not limited." : "";
}
