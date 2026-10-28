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
    } catch {
      set({ loaded: false });
    }
  },
  set: (targets) => set({ targets, loaded: true }),
}));
