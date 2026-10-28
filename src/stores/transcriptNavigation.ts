import { create } from "zustand";
import { useApp } from "./app";
export const useTranscriptNavigation = create<{ target: { workspaceId: string; seq: number } | null; searchRequested: boolean }>(() => ({ target: null, searchRequested: false }));
export function openTranscriptSearch() {
  useTranscriptNavigation.setState({ searchRequested: true });
  useApp.getState().setPaletteOpen(true);
}
