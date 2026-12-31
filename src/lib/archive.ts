import { confirmAction } from "./confirm";
import { api } from "./ipc";

/** The backend's refusals to delete a worktree: it has unsaved work, or git could not say. */
export const DIRTY = "Uncommitted changes:";
export const UNCHECKED = "Couldn't check for unsaved work:";

/** The question to ask before forcing past a refusal; null for any other error. */
export function refusalPrompt(error: string, name: string): { message: string; confirm: string } | null {
  const dirty = error.indexOf(DIRTY);
  if (dirty >= 0) return { message: `Discard uncommitted changes in ${name}?\n\n${error.slice(dirty)}`, confirm: "Discard" };
  const unchecked = error.indexOf(UNCHECKED);
  if (unchecked < 0) return null;
  const why = error.slice(unchecked + UNCHECKED.length).trim();
  return { message: `Orbit couldn't check ${name} for unsaved work. Deleting its worktree may lose changes.\n\nWhy: ${why}`, confirm: "Delete anyway" };
}

/** Archives a workspace and removes its worktree. When the backend refuses (see above), the user is
 *  asked once before the worktree is discarded with `force`.
 *  Returns false when the user keeps the changes (a cancel is not an error). */
export async function archiveWithWorktree(id: string, name: string): Promise<boolean> {
  try {
    await api.archiveWorkspace(id, true);
    return true;
  } catch (e) {
    const prompt = refusalPrompt(String(e), name);
    if (!prompt) throw e;
    const ok = await confirmAction(prompt.message, prompt.confirm);
    if (!ok) return false;
    await api.archiveWorkspace(id, true, true);
    return true;
  }
}
