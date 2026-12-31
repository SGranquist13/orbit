import { create } from "zustand";
import type { SavedTurn } from "../lib/transcript";
export const useTimeTravel = create<{ root: string | null; turn: SavedTurn | null; files: string[]; open: boolean; saves: boolean }>(() => ({ root: null, turn: null, files: [], open: false, saves: false }));
