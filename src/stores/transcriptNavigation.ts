import { create } from "zustand";
import { useApp } from "./app";
export const useTranscriptNavigation = create<{ target: { workspaceId: string; seq: number } | null; searchRequested: boolean;
  /** The message at the top of a chat the user is coming back to. */
  reading: { workspaceId: string; seq: number; top: number } | null }>(() => ({ target: null, searchRequested: false, reading: null }));
export function openTranscriptSearch() {
  useTranscriptNavigation.setState({ searchRequested: true });
  useApp.getState().setPaletteOpen(true);
}
