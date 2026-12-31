import { appendDraft } from "./drafts";
import { api } from "./ipc";

/** Sends a reply typed outside the chat. The box it came from is already empty, so a failed send keeps the text in the workspace's composer. */
export async function sendReply(workspaceId: string, text: string, send = api.sendMessage) {
  try {
    await send(workspaceId, text);
  } catch (e) {
    appendDraft(workspaceId, text);
    throw e;
  }
}
