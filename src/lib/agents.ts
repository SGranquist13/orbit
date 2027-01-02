// The agents Orbit can run, as the window knows them. Rust's agent/provider.rs is the source of truth;
// `agent_catalog` brings what depends on this PC (installed, turned on, what each can do).
import type { AgentEntry, AgentKind, Settings } from "./ipc";

/** Short names for chips and menus. */
export const agentLabel: Record<AgentKind, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", grok: "Grok" };
/** The products' full names. */
export const agentTitle: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity", grok: "Grok Build" };

export const AGENT_KINDS = Object.keys(agentLabel) as AgentKind[];
/** The two that Toolbox, splitting into parts, read-only roles, local models and remote targets are built on. */
export const CORE_AGENTS = ["claude", "codex"] as const satisfies readonly AgentKind[];
export const isCore = (agent: AgentKind): agent is (typeof CORE_AGENTS)[number] => agent === "claude" || agent === "codex";

/** Agents to offer in a picker: Claude and Codex, any other that is installed and turned on, and the one already chosen. */
export function offeredAgents(catalog: AgentEntry[], current?: AgentKind | "" | null): AgentKind[] {
  return AGENT_KINDS.filter((id) => {
    if (isCore(id) || id === current) return true;
    const entry = catalog.find((a) => a.id === id);
    return !!entry?.enabled && !!entry.path;
  });
}

/** Why this agent can't do what was picked, or "". The backend refuses the same things. */
export function agentProblem(agent: AgentKind, wants: { readOnly?: boolean; remote?: boolean }): string {
  if (isCore(agent)) return "";
  if (wants.readOnly) return `Orbit can't hold ${agentTitle[agent]} to read-only. Choose Claude or Codex for this role.`;
  return wants.remote ? `${agentTitle[agent]} only runs on this PC for now.` : "";
}

/** A settings patch that changes one agent's own choices and keeps the rest. */
export function agentPrefsPatch(settings: Settings, agent: AgentKind, change: Partial<Settings["agentPrefs"][string]>): Pick<Settings, "agentPrefs"> {
  const old = settings.agentPrefs[agent] ?? { enabled: null, model: "", effort: "", extraModels: [], access: "" };
  return { agentPrefs: { ...settings.agentPrefs, [agent]: { ...old, ...change } } };
}

/** Whether chats with this agent may do anything. Mirrors `full_access` in settings.rs. */
export function fullAccess(agent: AgentKind, settings: Settings | null): boolean {
  const claude = settings?.claudePermissionMode !== "acceptEdits";
  const codex = settings?.codexSandbox !== "workspace-write";
  if (agent === "claude") return claude;
  if (agent === "codex") return codex;
  const own = settings?.agentPrefs[agent]?.access;
  return own ? own === "full" : claude && codex;
}
