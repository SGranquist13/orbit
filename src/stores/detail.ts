// How much of an agent's work a chat shows. One choice for every chat, kept on this PC.
import { create } from "zustand";

export const detailLevels = [
  { id: "answers", label: "Just the answers", hint: "What was done, in plain words" },
  { id: "steps", label: "Steps", hint: "Each file and command, folded" },
  { id: "all", label: "Everything", hint: "Thinking, commands and their output" },
] as const;
export type Detail = (typeof detailLevels)[number]["id"];

const KEY = "orbit.chatDetail";
const stored = (): Detail => {
  try {
    const v = localStorage.getItem(KEY);
    return detailLevels.some((l) => l.id === v) ? (v as Detail) : "steps";
  } catch { return "steps"; }
};

export const nextDetail = (level: Detail): Detail =>
  detailLevels[(detailLevels.findIndex((l) => l.id === level) + 1) % detailLevels.length].id;

export const useDetail = create<{ level: Detail; changed: number; set: (level: Detail) => void; cycle: () => void }>((set, get) => ({
  level: stored(),
  /** Bumped on every change, so the chat can say which level is now on. */
  changed: 0,
  set: (level) => {
    try { localStorage.setItem(KEY, level); } catch { /* the choice still holds until Orbit closes */ }
    set({ level, changed: get().changed + 1 });
  },
  cycle: () => get().set(nextDetail(get().level)),
}));
