import { create } from "zustand";
import { confirmAction } from "../lib/confirm";
import type { ReleaseInfo, ReleaseOptions, ReleaseResult } from "../lib/ipc";
import { api, events } from "../lib/ipc";
import { confirmMessage } from "../lib/release";
import { useApp } from "./app";

interface ReleaseState {
  /** Repo the panel is open for. */
  repoId: string | null;
  info: ReleaseInfo | null;
  loading: boolean;
  /** The step the backend is on while a release runs. */
  step: string | null;
  busy: boolean;
  result: ReleaseResult | null;
  open: (repoId: string) => Promise<void>;
  close: () => void;
  apply: (version: string, notes: string, options: ReleaseOptions) => Promise<void>;
}

export const useRelease = create<ReleaseState>((set, get) => ({
  repoId: null,
  info: null,
  loading: false,
  step: null,
  busy: false,
  result: null,
  open: async (repoId) => {
    set({ repoId, info: null, loading: true, step: null, busy: false, result: null });
    useApp.getState().setPaletteOpen(false);
    try {
      const info = await api.releasePlan(repoId);
      if (get().repoId === repoId) set({ info, loading: false });
    } catch (e) {
      useApp.getState().setError(String(e));
      set({ repoId: null, loading: false });
    }
  },
  close: () => {
    if (!get().busy) set({ repoId: null, info: null, result: null, step: null });
  },
  apply: async (version, notes, options) => {
    const { repoId, info, busy } = get();
    if (!repoId || !info || busy) return;
    if (!(await confirmAction(confirmMessage(info, version, options), "Release"))) return;
    set({ busy: true, step: "Starting", result: null });
    const off = await events.onReleaseProgress((e) => e.repoId === repoId && set({ step: e.step }));
    try {
      set({ result: await api.releaseApply(repoId, version, notes, options) });
    } catch (e) {
      useApp.getState().setError(String(e));
    } finally {
      off();
      set({ busy: false, step: null });
    }
  },
}));
