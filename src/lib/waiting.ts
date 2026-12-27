import { useApp } from "../stores/app";
import { api } from "./ipc";
import { writeDraft } from "./drafts";

/** Stops a workspace waiting on another and puts its held prompt back in the composer. */
export async function cancelWaiting(id: string) {
  const prompt = await api.cancelWait(id);
  if (!prompt) return;
  if (!writeDraft(id, prompt)) {
    useApp.getState().setError("The task stopped waiting, but the draft couldn’t be saved. Copy the text before closing Orbit.");
  }
  window.dispatchEvent(new CustomEvent("orbit-set-draft", { detail: { workspaceId: id, text: prompt } }));
}
