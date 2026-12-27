import { useApp } from "../stores/app";
import { api } from "./ipc";

/** Stops a workspace waiting on another and puts its held prompt back in the composer. */
export async function cancelWaiting(id: string) {
  const prompt = await api.cancelWait(id);
  if (!prompt) return;
  try {
    sessionStorage.setItem(`draft:${id}`, prompt);
  } catch {
    useApp.getState().setError("The task stopped waiting, but the draft couldn’t be saved. Copy the text before leaving this conversation.");
  }
  window.dispatchEvent(new CustomEvent("orbit-set-draft", { detail: { workspaceId: id, text: prompt } }));
}
