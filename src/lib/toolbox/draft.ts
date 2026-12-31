// The stage editor's form and the Toolbox it stands for. Lists are edited as lines and numbers as text,
// so nothing moves under the cursor while typing. Pure.
import type { Toolbox, ToolboxLane } from "../ipc";

export interface Draft {
  /** What the editor does not change: id, version, builtin. */
  base: Toolbox;
  name: string;
  guidance: string;
  includeFiles: string;
  excludeGlobs: string;
  planner: Toolbox["planner"];
  implementer: Toolbox["implementer"];
  useConnectedApps: boolean;
  setup: string;
  test: string;
  teardown: string;
  timeoutSeconds: string;
  retryFailedOnce: boolean;
  lanes: ToolboxLane[];
  stopThreshold: Toolbox["loop"]["stopThreshold"];
  maxIterations: string;
  reReview: Toolbox["loop"]["reReview"];
  maxTokens: string;
  maxMinutes: string;
  onFailure: Toolbox["onFailure"];
  actions: Toolbox["handoff"]["actions"];
  conventionalCommits: boolean;
  denylist: string;
}

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
/** A whole number the backend can read; anything else is 0, which validation explains. */
const whole = (text: string) => {
  const n = Math.floor(Number(text.replace(/[,_\s]/g, "")));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 4_000_000_000) : 0;
};

export function toDraft(t: Toolbox): Draft {
  return {
    base: t,
    name: t.name,
    guidance: t.guidance,
    includeFiles: t.context.includeFiles.join("\n"),
    excludeGlobs: t.context.excludeGlobs.join("\n"),
    planner: { ...t.planner },
    implementer: { ...t.implementer },
    useConnectedApps: !!t.useConnectedApps,
    setup: t.environment.setup.join("\n"),
    test: t.environment.test.join("\n"),
    teardown: t.environment.teardown.join("\n"),
    timeoutSeconds: String(t.environment.timeoutSeconds),
    retryFailedOnce: t.environment.retryFailedOnce,
    lanes: t.lanes.map((l) => ({ ...l })),
    stopThreshold: t.loop.stopThreshold,
    maxIterations: String(t.loop.maxIterations),
    reReview: t.loop.reReview,
    maxTokens: t.loop.maxTokens == null ? "" : String(t.loop.maxTokens),
    maxMinutes: t.loop.maxMinutes == null ? "" : String(t.loop.maxMinutes),
    onFailure: t.onFailure,
    actions: [...t.handoff.actions],
    conventionalCommits: t.handoff.conventionalCommits,
    denylist: t.commandDenylist.join("\n"),
  };
}

export function fromDraft(d: Draft): Toolbox {
  const stage = (s: Toolbox["planner"]) => ({ agent: s.agent, model: s.model?.trim() || null, instructions: s.instructions });
  return {
    id: d.base.id,
    version: d.base.version,
    builtin: d.base.builtin,
    name: d.name,
    guidance: d.guidance,
    context: { includeFiles: lines(d.includeFiles), excludeGlobs: lines(d.excludeGlobs) },
    planner: stage(d.planner),
    implementer: stage(d.implementer),
    useConnectedApps: d.useConnectedApps || undefined,
    environment: { setup: lines(d.setup), test: lines(d.test), teardown: lines(d.teardown), timeoutSeconds: whole(d.timeoutSeconds), retryFailedOnce: d.retryFailedOnce },
    lanes: d.lanes.map((l) => ({ id: l.id, enabled: l.enabled, prompt: l.prompt, agent: l.agent, model: l.model?.trim() || null })),
    loop: {
      stopThreshold: d.stopThreshold,
      maxIterations: whole(d.maxIterations),
      reReview: d.reReview,
      maxTokens: d.maxTokens.trim() ? whole(d.maxTokens) : null,
      maxMinutes: d.maxMinutes.trim() ? whole(d.maxMinutes) : null,
    },
    onFailure: d.onFailure,
    handoff: { actions: d.actions, conventionalCommits: d.conventionalCommits },
    commandDenylist: lines(d.denylist),
  };
}

/** A copy that saves as a new toolbox. */
export const copyOf = (t: Toolbox, name = `${t.name} copy`): Toolbox => ({ ...structuredClone(t), id: "", builtin: false, name: name.slice(0, 100) });

/** A new or unsaved toolbox, or one edited away from what was saved. */
export function isDirty(d: Draft) {
  return !d.base.id || JSON.stringify(fromDraft(d)) !== JSON.stringify(fromDraft(toDraft(d.base)));
}

export type EditorSection = "guidance" | "planner" | "implementer" | "environment" | "lanes" | "loop" | "onFailure" | "handoff" | "name";

/** Which part of the editor a message from `toolbox_validate` is about. */
export function sectionOf(problem: string): EditorSection {
  if (/^(Setup|Test|Teardown):|command timeout/.test(problem)) return "environment";
  if (/\blanes?\b/i.test(problem)) return "lanes";
  if (/iterations|token budget|time budget/i.test(problem)) return "loop";
  if (/^Included file|^Exclude patterns|guidance/i.test(problem)) return "guidance";
  if (/name/i.test(problem)) return "name";
  return "guidance";
}

/** What the editor holds once `sent` was saved as `saved`: what was typed meanwhile stays. */
export function afterSave(now: Draft | null, sent: Draft, saved: Toolbox): Draft | null {
  if (now === sent) return toDraft(saved);
  // Another toolbox is open by now.
  if (!now || now.base !== sent.base) return now;
  return { ...now, base: saved, name: now.name === sent.name ? saved.name : now.name };
}
