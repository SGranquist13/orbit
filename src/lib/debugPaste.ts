// "Debug from clipboard": a pasted stack trace or screenshot opens the New workspace dialog on the Debugger
// role, with the repo guessed from the file paths in the trace (Rust: debug_paste.rs).
import { api } from "./ipc";
import { IMAGE_TYPES, prepareImage } from "./images";
import { useApp } from "../stores/app";
import { DEBUGGER_PROFILE, IMAGE_INTRO, debugPrompt, isEditableTarget } from "./debugPrompt";

export interface Clip {
  text?: string;
  image?: { data: string; mediaType: string };
}

/** What a paste event carries: an image (first one wins) or text. */
export async function clipFromEvent(e: ClipboardEvent): Promise<Clip> {
  const data = e.clipboardData;
  if (!data) return {};
  const file = [...data.items].find((i) => i.kind === "file" && IMAGE_TYPES.includes(i.type))?.getAsFile();
  if (file) return { image: await prepareImage(file) };
  return { text: data.getData("text/plain") || undefined };
}

declare global {
  interface Window {
    /** Test hook (e2e): stands in for the system clipboard, which a CDP-driven page cannot be given. */
    __ORBIT_CLIPBOARD__?: Clip;
  }
}

/** The system clipboard for the palette entry. */
export async function clipFromSystem(): Promise<Clip> {
  if (window.__ORBIT_CLIPBOARD__) return window.__ORBIT_CLIPBOARD__;
  const clip: Clip = {};
  if (!navigator.clipboard) throw new Error("Clipboard unavailable. Paste the trace directly into New chat.");
  const items = await navigator.clipboard.read?.().catch(() => []) ?? [];
  for (const item of items) {
    const type = item.types.find(t => IMAGE_TYPES.includes(t));
    if (type) {
      const blob = await item.getType(type);
      clip.image = await prepareImage(new File([blob], "clipboard", { type }));
      return clip;
    }
  }
  // Some webviews only expose text. Let a denied text read reach the action's error handler.
  clip.text = await navigator.clipboard.readText();
  return clip;
}

/** Opens the dialog for the clip; false (and nothing opened) when it holds no trace and no image. */
export async function debugFromClip(clip: Clip): Promise<boolean> {
  const s = useApp.getState();
  const fallbackRepo = s.workspaces.find((w) => w.id === s.selectedId)?.repoId ?? localStorage.getItem("lastRepo") ?? undefined;
  if (clip.image) {
    useApp.setState({ newWorkspaceOpen: true, newWorkspacePrefill: { prompt: IMAGE_INTRO, repoId: fallbackRepo, profile: DEBUGGER_PROFILE, image: clip.image } });
    return true;
  }
  const text = clip.text?.trim();
  if (!text) return false;
  const guess = await api.debugTextGuess(text);
  if (!guess.isTrace) return false;
  useApp.setState({ newWorkspaceOpen: true, newWorkspacePrefill: { prompt: debugPrompt(text), repoId: guess.repoId ?? fallbackRepo, profile: DEBUGGER_PROFILE } });
  return true;
}

/** The palette entry: reads the clipboard and says so when there is nothing to debug. */
export async function debugFromClipboard(): Promise<void> {
  try {
    if (!(await debugFromClip(await clipFromSystem()))) useApp.getState().setError("The clipboard holds no stack trace or screenshot.");
  } catch (e) {
    useApp.getState().setError("Couldn’t read the clipboard. Paste the trace or image into New chat instead. " + String(e));
  }
}

/** Paste anywhere outside a text field: a stack trace or an image opens the dialog, anything else is left alone. */
export function installDebugPaste(): () => void {
  const onPaste = (e: ClipboardEvent) => {
    const s = useApp.getState();
    if (isEditableTarget(e.target) || s.newWorkspaceOpen || s.paletteOpen || s.view === "settings") return;
    void clipFromEvent(e).then((clip) => (clip.image || clip.text ? debugFromClip(clip) : false)).catch(error => {
      useApp.getState().setError("Couldn’t process the paste. Try pasting into New chat. " + String(error));
    });
  };
  window.addEventListener("paste", onPaste);
  return () => window.removeEventListener("paste", onPaste);
}
