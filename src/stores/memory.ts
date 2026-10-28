import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { memoryApi, type MemoryProposal } from "../lib/ipc";
import { useApp } from "./app";

interface MemoryState {
  proposals: MemoryProposal[];
  scope: string | null;
  tick: number;
  selectScope: (repoId: string | null) => void;
  refresh: () => Promise<void>;
  accept: (id: string, text?: string) => Promise<void>;
  reject: (id: string) => Promise<void>;
}

export const useMemory = create<MemoryState>((set, get) => ({
  proposals: [], scope: null, tick: 0,
  selectScope: (scope) => set({ scope }),
  refresh: async () => {
    try { set({ proposals: (await memoryApi.proposals()).filter((p) => p.status === "pending") }); }
    catch (e) { useApp.getState().setError(String(e)); }
  },
  accept: async (id, text) => {
    try { await memoryApi.accept(id, text); await get().refresh(); }
    catch (e) { useApp.getState().setError(String(e)); throw e; }
  },
  reject: async (id) => {
    try { await memoryApi.reject(id); await get().refresh(); }
    catch (e) { useApp.getState().setError(String(e)); throw e; }
  },
}));

let initialization: Promise<void> | undefined;
export function initMemory() {
  return initialization ??= (async () => {
    await listen("memory-changed", () => {
      useMemory.setState((s) => ({ tick: s.tick + 1 }));
      void useMemory.getState().refresh();
    });
    await useMemory.getState().refresh();
  })().catch((e) => { initialization = undefined; useApp.getState().setError(String(e)); });
}
