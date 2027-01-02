// Signing in to an agent: telling when it is what's wrong. Rust has the same words (signin.rs).
import { AGENT_KINDS, agentTitle } from "./agents";
import type { AgentKind, Toolbox } from "./ipc";

export { agentTitle };
export type AgentName = AgentKind;

/** Does an agent's failure mean it needs signing in? */
export const isAuthFailure = (text: string) =>
  // The CLIs' own phrases: a bare "oauth" or "authenticate" also turns up in MCP and proxy errors.
  /failed to authenticate|oauth session expired|oauth token|not logged in|run \/login|invalid api key|codex login|authentication_error|401 unauthorized| is signed out\. sign in, then try again\./i.test(text);

/** The agent named when the backend refuses to start because it is signed out. */
export function signedOutAgent(error: string | null | undefined): AgentName | null {
  return AGENT_KINDS.find((a) => error?.includes(`${agentTitle[a]} is signed out.`)) ?? null;
}

/** The agents a Toolbox run calls with this computer's sign-in. */
export function toolboxAgents(toolbox: Toolbox): AgentName[] {
  const used = [toolbox.planner, toolbox.implementer, ...toolbox.lanes.filter((l) => l.enabled).map((l) => ({ agent: l.agent ?? toolbox.planner.agent, model: l.model }))];
  return [...new Set(used.filter((s) => !s.model?.startsWith("local:")).map((s) => s.agent))];
}
