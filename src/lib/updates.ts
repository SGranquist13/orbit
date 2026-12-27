// Pure helpers for Settings > About > updates.

/** Paths of editor buffers with unsaved changes; restarting to update would lose them. */
export function unsavedFiles(buffers: Record<string, { dirty: boolean }>): string[] {
  return Object.entries(buffers)
    .filter(([, buffer]) => buffer.dirty)
    .map(([key]) => key.slice(key.indexOf("|") + 1));
}

export function unsavedMessage(files: string[]): string {
  const more = files.length > 3 ? ` and ${files.length - 3} more` : "";
  return `Save or discard your unsaved changes first: ${files.slice(0, 3).join(", ")}${more}.`;
}
