import type { PairNote, StoredEvent } from "../ipc";

/** Persistent notes survive reopening Code, until the workspace starts its next turn. */
export function notesForTurn(events: StoredEvent[]): PairNote[] {
  let notes: PairNote[] = [];
  for (const { event } of events) {
    if (event.type === "turnStarted" || event.type === "sessionReset") notes = [];
    if (event.type === "pairNotes") notes.push(...event.notes);
  }
  return notes;
}
