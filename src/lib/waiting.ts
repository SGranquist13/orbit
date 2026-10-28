import { api } from "./ipc";

/** Stops a workspace waiting on another and puts its held prompt back in the composer. */
export async function cancelWaiting(id: string) {
  const prompt = await api.cancelWait(id);
  if (!prompt) return;
  try {
    sessionStorage.setItem(`draft:${id}`, prompt);
  } catch { /* storage unavailable; the event below still fills an open composer */ }
  window.dispatchEvent(new CustomEvent("orbit-set-draft", { detail: { workspaceId: id, text: prompt } }));
}
