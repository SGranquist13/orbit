// Unsent composer messages, one per workspace, kept in localStorage so they survive a restart.
// A memory copy holds the full text for this session, so a storage failure never breaks typing.
export const MAX_DRAFT_CHARS = 100_000;
export const MAX_DRAFTS = 30;

const PREFIX = "draft:";
/** Stored workspace ids, least recently written first. */
const INDEX = "orbit.drafts";
const session = new Map<string, string>();

function quietly<T>(fn: () => T): T | undefined {
  try { return fn(); } catch { return undefined; }
}

function order(): string[] {
  const ids = quietly(() => JSON.parse(localStorage.getItem(INDEX) ?? "[]"));
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}

function saveOrder(ids: string[]) {
  quietly(() => ids.length ? localStorage.setItem(INDEX, JSON.stringify(ids)) : localStorage.removeItem(INDEX));
}

/** Stores a draft. False when it could not be saved to disk (it is still kept for this session). */
export function writeDraft(id: string, text: string): boolean {
  if (!text) {
    removeDraft(id);
    return true;
  }
  session.set(id, text);
  const saved = quietly(() => (localStorage.setItem(PREFIX + id, text.slice(0, MAX_DRAFT_CHARS)), true)) ?? false;
  if (!saved) return false;
  const ids = order();
  if (ids[ids.length - 1] !== id) {
    const next = [...ids.filter((x) => x !== id), id];
    for (const old of next.splice(0, Math.max(0, next.length - MAX_DRAFTS))) {
      quietly(() => localStorage.removeItem(PREFIX + old));
    }
    saveOrder(next);
  }
  return true;
}

export function readDraft(id: string): string {
  const held = session.get(id);
  if (held !== undefined) return held;
  const stored = quietly(() => localStorage.getItem(PREFIX + id));
  if (stored) return stored;
  // Drafts used to live in sessionStorage: move one over the first time it is read.
  const old = quietly(() => sessionStorage.getItem(PREFIX + id));
  if (!old) return "";
  if (writeDraft(id, old)) quietly(() => sessionStorage.removeItem(PREFIX + id));
  return old;
}

export function removeDraft(id: string) {
  // An empty entry, not a delete: a failed removal must not bring the old text back.
  session.set(id, "");
  quietly(() => localStorage.removeItem(PREFIX + id));
  quietly(() => sessionStorage.removeItem(PREFIX + id));
  const ids = order();
  if (ids.includes(id)) saveOrder(ids.filter((x) => x !== id));
}

/** After a send: removes the draft unless it was edited in the meantime. */
export function clearSentDraft(id: string, sent: string) {
  if (readDraft(id) === sent) removeDraft(id);
}

/** Adds text to the end of a draft, as dictation does when no composer is open. */
export function appendDraft(id: string, text: string): boolean {
  const draft = readDraft(id);
  return writeDraft(id, draft && !/\s$/.test(draft) ? `${draft} ${text}` : draft + text);
}

/** Removes drafts of workspaces that no longer exist. An empty list removes nothing: it is what a
 *  fresh database, which replaces an unreadable one, reports. */
export function pruneDrafts(liveIds: Iterable<string>) {
  const live = new Set(liveIds);
  if (!live.size) return;
  const stored = quietly(() => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))) ?? [];
  for (const key of stored) {
    if (key?.startsWith(PREFIX) && !live.has(key.slice(PREFIX.length))) removeDraft(key.slice(PREFIX.length));
  }
}

/** For tests: forget the memory copy, as a restart would. */
export function forgetSession() {
  session.clear();
}
