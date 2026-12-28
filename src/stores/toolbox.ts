// Agent Toolbox state: runs and their output from the backend, the library, and what is half typed.
// Drafts (task, plan edits, the editor) live here so leaving the view loses nothing; none is stored.
import { create } from "zustand";
import { toolboxApi, type Toolbox, type ToolboxPlan, type ToolboxRun } from "../lib/ipc";
import { actionFailure, errorDetail } from "../lib/actionErrors";
import { confirmAction } from "../lib/confirm";
import { isDirty, toDraft, type Draft } from "../lib/toolbox/draft";
import { isWorking, needsUser } from "../lib/toolbox/view";
import { TAKEOVER_QUESTION } from "../lib/toolbox/takeover";
import { useApp } from "./app";

/** Output lines kept per run. */
export const OUTPUT_LINES = 2000;

export interface StartForm { repoId: string; task: string; toolboxId: string }
export interface PlanDraft { summary: string; filesToModify: string; steps: string; risks: string }

interface ToolboxState {
  runs: Record<string, ToolboxRun>;
  output: Record<string, string[]>;
  loaded: boolean;
  loadError: string;
  toolboxes: Toolbox[] | null;
  toolboxesError: string;
  tab: "Runs" | "Toolboxes";
  /** The run in the monitor; null shows the start form. */
  selectedRun: string | null;
  form: StartForm;
  /** Something the palette asked the library to do once it is showing. */
  ask: "new" | "import" | null;
  editor: Draft | null;
  planEdits: Record<string, PlanDraft | undefined>;
  /** The action in flight per run, so two places showing a run cannot both send it. */
  busy: Record<string, string | undefined>;
  errors: Record<string, string | undefined>;

  init: () => Promise<void>;
  refresh: () => Promise<void>;
  loadToolboxes: () => Promise<void>;
  openRun: (id: string | null) => void;
  openStart: (form?: Partial<StartForm>) => void;
  openLibrary: (ask?: "new" | "import") => void;
  act: (runId: string, label: string, work: () => Promise<unknown>) => Promise<boolean>;
  dismiss: (run: ToolboxRun) => Promise<void>;
  /** Opens a toolbox in the editor, asking first when that would lose edits. */
  edit: (toolbox: Toolbox | null) => Promise<boolean>;
}

/** Runs the user dismissed, so a late event cannot bring one back. */
const dismissed = new Set<string>();
let pending: Record<string, string[]> = {};
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let started: Promise<void> | null = null;

/** Newer wins; an event older than what is shown is ignored. */
export function mergeRun(runs: Record<string, ToolboxRun>, run: ToolboxRun) {
  const old = runs[run.id];
  return old && run.updatedAt < old.updatedAt ? runs : { ...runs, [run.id]: run };
}

export function appendLines(have: string[] | undefined, more: string[]) {
  const all = [...(have ?? []), ...more];
  return all.length > OUTPUT_LINES ? all.slice(-OUTPUT_LINES) : all;
}

function receive(run: ToolboxRun) {
  if (!dismissed.has(run.id)) useToolbox.setState((s) => ({ runs: mergeRun(s.runs, run) }));
}

// A busy command can print thousands of lines: redraw a few times a second, not once per line.
function line(runId: string, text: string) {
  const lines = (pending[runId] ??= []);
  lines.push(text);
  if (lines.length > OUTPUT_LINES) lines.shift();
  flushTimer ??= setTimeout(() => {
    const batch = pending;
    pending = {};
    flushTimer = undefined;
    useToolbox.setState((s) => {
      const output = { ...s.output };
      for (const [id, more] of Object.entries(batch)) if (!dismissed.has(id)) output[id] = appendLines(output[id], more);
      return { output };
    });
  }, 100);
}

export const useToolbox = create<ToolboxState>((set, get) => ({
  runs: {},
  output: {},
  loaded: false,
  loadError: "",
  toolboxes: null,
  toolboxesError: "",
  tab: "Runs",
  selectedRun: null,
  form: { repoId: "", task: "", toolboxId: "" },
  ask: null,
  editor: null,
  planEdits: {},
  busy: {},
  errors: {},

  init: () => {
    started ??= (async () => {
      // Subscribed first, so nothing that changes while the list loads is missed.
      await toolboxApi.onRun(receive);
      await toolboxApi.onOutput((p) => line(p.runId, p.line));
      await get().refresh();
    })().catch((e) => {
      started = null;
      set({ loadError: errorDetail(e) });
    });
    return started;
  },

  refresh: async () => {
    set({ loadError: "" });
    try {
      const list = await toolboxApi.runs();
      list.forEach(receive);
      set({ loaded: true });
    } catch (e) {
      set({ loadError: errorDetail(e) });
    }
  },

  loadToolboxes: async () => {
    set({ toolboxesError: "" });
    try {
      set({ toolboxes: await toolboxApi.list() });
    } catch (e) {
      set({ toolboxesError: errorDetail(e) });
    }
  },

  openRun: (id) => {
    set({ tab: "Runs", selectedRun: id });
    useApp.getState().setView("toolbox");
  },
  openStart: (form) => {
    set((s) => ({ tab: "Runs", selectedRun: null, form: { ...s.form, ...form } }));
    useApp.getState().setView("toolbox");
  },
  openLibrary: (ask) => {
    set({ tab: "Toolboxes", ask: ask ?? null });
    useApp.getState().setView("toolbox");
  },

  act: async (runId, label, work) => {
    if (get().busy[runId]) return false;
    set((s) => ({ busy: { ...s.busy, [runId]: label }, errors: { ...s.errors, [runId]: undefined } }));
    try {
      const result = await work();
      if (result && typeof result === "object" && "updatedAt" in result) receive(result as ToolboxRun);
      return true;
    } catch (e) {
      set((s) => ({ errors: { ...s.errors, [runId]: errorDetail(e) } }));
      return false;
    } finally {
      set((s) => ({ busy: { ...s.busy, [runId]: undefined } }));
    }
  },

  dismiss: async (run) => {
    if (get().busy[run.id]) return;
    const ok = await confirmAction("Dismiss this run? It leaves the list. Its workspace and any changes in it are kept.", "Dismiss");
    if (!ok) return;
    await get().act(run.id, "dismiss", async () => {
      await toolboxApi.dismiss(run.id);
      dismissed.add(run.id);
      set((s) => {
        const { [run.id]: _run, ...runs } = s.runs;
        const { [run.id]: _out, ...output } = s.output;
        const { [run.id]: _plan, ...planEdits } = s.planEdits;
        return { runs, output, planEdits, selectedRun: s.selectedRun === run.id ? null : s.selectedRun };
      });
      // The button that was used went with the run: put the keyboard back on the list.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-label="Runs"] button')?.focus());
    });
  },

  edit: async (toolbox) => {
    const open = get().editor;
    if (open && toolbox && open.base.id && open.base.id === toolbox.id) return true;
    if (open && isDirty(open) && !(await confirmAction(`Discard your unsaved changes to "${open.name || "this toolbox"}"?`, "Discard"))) return false;
    set({ editor: toolbox ? toDraft(toolbox) : null });
    return true;
  },
}));

export const workingIn = (workspaceId: string) => {
  const { runs, busy } = useToolbox.getState();
  return Object.values(runs).some((r) => r.workspaceId === workspaceId && (isWorking(r.state) || busy[r.id] === "draftPr"));
};

/** Asks before a message goes into a working run's chat, which takes the run over and stops it. */
export async function confirmTakeover(workspaceId: string) {
  if (!workingIn(workspaceId)) return true;
  if (!(await confirmAction(TAKEOVER_QUESTION, "Take over"))) return false;
  // Taken over now, so what follows is not asked about a second time.
  await toolboxApi.takeOver(workspaceId);
  return true;
}

/** The run in this workspace that waits for the user, if one does. */
export const waitingRun = (runs: Record<string, ToolboxRun>, workspaceId: string) =>
  Object.values(runs).find((r) => r.workspaceId === workspaceId && needsUser(r.state));

/** Newest first. */
export const sortedRuns = (runs: Record<string, ToolboxRun>) => Object.values(runs).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));

export function planDraft(plan: ToolboxPlan): PlanDraft {
  return { summary: plan.summary, filesToModify: plan.filesToModify.join("\n"), steps: plan.steps.join("\n"), risks: plan.risks.join("\n") };
}

/** The markdown is sent back unchanged, so the engine writes it again from the edited fields. */
export function planFrom(draft: PlanDraft, old: ToolboxPlan): ToolboxPlan {
  const list = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
  return { summary: draft.summary.trim(), filesToModify: list(draft.filesToModify), steps: list(draft.steps), risks: list(draft.risks), markdown: old.markdown };
}

export const reportFailure = (what: string, e: unknown, next: string) => useApp.getState().setError(actionFailure(what, e, next));

