// Pure helpers for Settings > About > updates.
import type { UpdateStatus } from "./ipc";

/** Paths of editor buffers with unsaved changes; restarting to update would lose them. */
export function unsavedFiles(buffers: Record<string, { dirty: boolean }>): string[] {
  return Object.entries(buffers)
    .filter(([, buffer]) => buffer.dirty)
    .map(([key]) => key.slice(key.indexOf("|") + 1));
}

/** Everything a restart would lose: edited files, then a toolbox edited but not saved. */
export function unsavedWork(buffers: Record<string, { dirty: boolean }>, toolbox: string | null): string[] {
  return [...unsavedFiles(buffers), ...(toolbox === null ? [] : [`the toolbox "${toolbox || "untitled"}"`])];
}

export function unsavedMessage(files: string[]): string {
  const more = files.length > 3 ? ` and ${files.length - 3} more` : "";
  return `Save or discard your unsaved changes first: ${files.slice(0, 3).join(", ")}${more}.`;
}

/** Whether the sidebar marks its Settings button: checks are on and one found a newer version. */
export function updateWaiting(status: UpdateStatus | null, checksOn: boolean): boolean {
  return checksOn && !!status?.available && !!status.found;
}
