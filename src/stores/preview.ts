import { create } from "zustand";

export interface PreviewTarget { path: string; width: number }
export const defaultPreviewTarget: PreviewTarget = { path: "/", width: 1280 };
interface PreviewState {
  tabs: Record<string, boolean>;
  targets: Record<string, PreviewTarget>;
  setTab: (id: string, preview: boolean) => void;
  setTarget: (id: string, target: PreviewTarget) => void;
}
export const usePreview = create<PreviewState>((set) => ({
  tabs: {}, targets: {},
  setTab: (id, preview) => set(s => ({ tabs: { ...s.tabs, [id]: preview } })),
  setTarget: (id, target) => set(s => ({ targets: { ...s.targets, [id]: target } })),
}));
