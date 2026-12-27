import { create } from "zustand";
import { confirmAction } from "../lib/confirm";
import type { Stack, StackFile, StackPlanLayer } from "../lib/ipc";
import { api } from "../lib/ipc";
import { useApp } from "./app";

/** A plan being edited before `stackCreate`. */
export interface StackDraft {
  files: StackFile[];
  layers: StackPlanLayer[];
  fallback: boolean;
  totalLines: number;
}

interface StacksState {
  /** undefined = not loaded yet, null = the workspace has no stack. */
  stacks: Record<string, Stack | null | undefined>;
  drafts: Record<string, StackDraft | undefined>;
  planning: Record<string, boolean>;
  busy: Record<string, string | undefined>;
  load: (id: string, manual?: boolean) => Promise<void>;
  plan: (id: string) => Promise<void>;
  setLayers: (id: string, layers: StackPlanLayer[]) => void;
  discard: (id: string) => void;
  create: (id: string) => Promise<void>;
  restack: (id: string) => Promise<void>;
  resolve: (id: string) => Promise<void>;
}

const fail = (e: unknown) => useApp.getState().setError(String(e));

export const useStacks = create<StacksState>((set, get) => {
  const run = async (id: string, label: string, fn: () => Promise<void>) => {
    set((s) => ({ busy: { ...s.busy, [id]: label } }));
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      set((s) => ({ busy: { ...s.busy, [id]: undefined } }));
    }
  };
  return {
    stacks: {},
    drafts: {},
    planning: {},
    busy: {},
    load: async (id, manual = false) => {
      try {
        const stack = await api.stackStatus(id);
        set((s) => ({ stacks: { ...s.stacks, [id]: stack } }));
      } catch (e) {
        // A failed refresh (offline, gh missing) keeps what was known.
        set((s) => ({ stacks: { ...s.stacks, [id]: s.stacks[id] ?? null } }));
        if (manual) fail("Couldn’t refresh the stack. Check GitHub CLI access and try again. " + String(e));
      }
    },
    plan: async (id) => {
      set((s) => ({ planning: { ...s.planning, [id]: true } }));
      try {
        const plan = await api.stackPlan(id);
        set((s) => ({ drafts: { ...s.drafts, [id]: { files: plan.files, layers: plan.layers, fallback: plan.fallback, totalLines: plan.totalLines } } }));
      } catch (e) {
        fail(e);
      } finally {
        set((s) => ({ planning: { ...s.planning, [id]: false } }));
      }
    },
    setLayers: (id, layers) => set((s) => (s.drafts[id] ? { drafts: { ...s.drafts, [id]: { ...s.drafts[id]!, layers } } } : s)),
    discard: (id) => set((s) => ({ drafts: { ...s.drafts, [id]: undefined } })),
    create: async (id) => {
      const draft = get().drafts[id];
      if (!draft) return;
      await run(id, "create", async () => {
        let stack: Stack;
        try {
          stack = await api.stackCreate(id, draft.layers, false);
        } catch (e) {
          if (!String(e).includes("dirty:")) throw e;
          if (!(await confirmAction("This workspace has uncommitted changes that are not in the plan.\n\nCommit them as a save point first?", "Commit and continue"))) return;
          stack = await api.stackCreate(id, draft.layers, true);
        }
        set((s) => ({ stacks: { ...s.stacks, [id]: stack }, drafts: { ...s.drafts, [id]: undefined } }));
      });
    },
    restack: async (id) => run(id, "restack", async () => {
      const stack = await api.stackRestack(id);
      set((s) => ({ stacks: { ...s.stacks, [id]: stack } }));
    }),
    resolve: async (id) => run(id, "resolve", () => api.stackResolve(id)),
  };
});
