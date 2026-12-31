import { useApp } from "./app";
import { create } from "zustand";
import { api, type Target } from "../lib/ipc";

interface TargetsState {
  targets: Target[];
  loaded: boolean;
  load: () => Promise<void>;
  set: (targets: Target[]) => void;
}

/** Remote targets (ssh hosts, Docker sandboxes), loaded once and refreshed by Settings > Remote. */
export const useTargets = create<TargetsState>((set, get) => ({
  targets: [],
  loaded: false,
  load: async () => {
    if (get().loaded) return;
    set({ loaded: true });
    try {
      set({ targets: await api.listTargets() });
    } catch (e) {
      set({ loaded: false });
      useApp.getState().setError("Couldn’t load remote targets. Reopen Settings > Remote to retry. " + String(e));
    }
  },
  set: (targets) => set({ targets, loaded: true }),
}));
