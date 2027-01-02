// Pure helpers over `Settings` (see src-tauri/src/settings.rs for the source of truth).
import type { AgentKind, ModelInfo, Settings } from "./ipc";
import { isCore } from "./agents";
import { useApp } from "../stores/app";

/** Built-in model ids per agent; blank = the agent's own configured default. */
export const BUILTIN_MODELS: Record<AgentKind, string[]> = {
  claude: ["opus", "fable", "sonnet", "haiku"],
  codex: ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol"],
  // These list their own once they are signed in.
  antigravity: [],
  grok: [],
};

/** Model ids offered in pickers: agent default, discovered models, then extra ids. */
export function modelsFor(agent: AgentKind, settings: Settings | null, lists = useApp.getState().agentModels): string[] {
  const extra = (agent === "claude" ? settings?.extraModelsClaude : agent === "codex" ? settings?.extraModelsCodex : settings?.agentPrefs[agent]?.extraModels) ?? [];
  const ids = lists[agent]?.map((m) => m.id) ?? BUILTIN_MODELS[agent];
  return ["", ...new Set([...ids, ...extra].filter(Boolean))];
}

export function modelLabelFor(agent: AgentKind, id: string, lists: Partial<Record<AgentKind, ModelInfo[]>>): string {
  return lists[agent]?.find((m) => m.id === id)?.label ?? id;
}

export const EFFORT_LABELS: Record<string, string> = {
  minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra",
};
/** What a model that isn't in the list (typed by hand, or not loaded yet) is offered. */
const COMMON_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** The catalog entry a chat with this model gets; "" is the agent's default model. */
function modelInfo(agent: AgentKind, model: string, lists: Partial<Record<AgentKind, ModelInfo[]>>) {
  return lists[agent]?.find((m) => (model ? m.id === model : m.isDefault));
}

/** The effort levels to offer for a model. None for local models and models without the setting. */
export function effortsFor(agent: AgentKind, model: string, lists: Partial<Record<AgentKind, ModelInfo[]>>): string[] {
  if (model.startsWith("local:")) return [];
  return modelInfo(agent, model, lists)?.efforts ?? (isCore(agent) ? COMMON_EFFORTS : []);
}

/** What the model chip reads: "Opus 5.6 · High", or "Default (Opus 5.6)" when no model is set. */
export function chipLabel(agent: AgentKind, model: string, effort: string, lists: Partial<Record<AgentKind, ModelInfo[]>>): string {
  const known = modelInfo(agent, model, lists);
  const name = !model ? (known ? `Default (${known.label})` : "Default")
    : model.startsWith("local:") ? `Local: ${model.slice(6)}` : (known?.label ?? model);
  // A level the model lacks is not sent, so it is not shown.
  return effortsFor(agent, model, lists).includes(effort) ? `${name} · ${EFFORT_LABELS[effort] ?? effort}` : name;
}

/** Mirrors `valid_for` in agent/models.rs. The newer agents use display names as ids. */
export function validModelId(id: string, agent: AgentKind = "claude"): boolean {
  if (!isCore(agent)) return !!id.trim() && id.length <= 256 && !/\p{Cc}/u.test(id);
  return /^(?!-)[A-Za-z0-9._\-[\]:/@]{1,256}$/.test(id);
}

export function defaultEffortFor(agent: AgentKind, settings: Settings | null): string {
  return (agent === "claude" ? settings?.defaultEffortClaude : agent === "codex" ? settings?.defaultEffortCodex : settings?.agentPrefs[agent]?.effort) ?? "";
}

export function defaultModelFor(agent: AgentKind, settings: Settings | null): string {
  const m = (agent === "claude" ? settings?.defaultModelClaude : agent === "codex" ? settings?.defaultModelCodex : settings?.agentPrefs[agent]?.model) ?? "";
  return m;
}

/** The agent/model a new workspace should start with, from settings. */
export function defaultAgentModel(): { agent: AgentKind; model: string } {
  const settings = useApp.getState().settings;
  const agent = settings?.defaultAgent ?? "claude";
  return { agent, model: defaultModelFor(agent, settings) };
}

/** Mirrors `normalize_prefix` in settings.rs so the live example matches what gets saved. */
export function normalizePrefix(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9/_-]/g, "-")
    .replace(/^[/-]+|[/-]+$/g, "")
    .split("/")
    .filter(Boolean)
    .join("/");
  return cleaned ? `${cleaned}/` : "";
}
