import { create } from "zustand";
import { confirmAction } from "../lib/confirm";
import { api, type DiffSide } from "../lib/ipc";
import { useApp } from "./app";

export interface ReviewComment {
  id: string;
  path: string;
  /** Inclusive, 1-based document line numbers throughout the UI and dev hook. */
  startLine: number;
  endLine: number;
  /** "old" comments on removed/base lines (Review view only; the Code view comments on the new side). */
  side: DiffSide;
  text: string;
  /** The commented source lines, verbatim. */
  excerpt: string;
}

const STORAGE = "orbit.reviewComments";

function load(): Record<string, ReviewComment[]> {
  try {
    const raw = localStorage.getItem(STORAGE);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function save(drafts: Record<string, ReviewComment[]>) {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(drafts));
  } catch {
    useApp.getState().setError("Couldn’t save review comments to local storage. Copy the drafts before closing Orbit.");
  }
}

interface ReviewState {
  drafts: Record<string, ReviewComment[]>;
  add: (ws: string, c: Omit<ReviewComment, "id">) => string;
  update: (ws: string, id: string, text: string) => void;
  remove: (ws: string, id: string) => void;
  clear: (ws: string) => void;
}

export const useReview = create<ReviewState>((set, get) => {
  const commit = (drafts: Record<string, ReviewComment[]>) => {
    save(drafts);
    set({ drafts });
  };
  return {
    drafts: load(),
    add: (ws, c) => {
      if (!Number.isInteger(c.startLine) || !Number.isInteger(c.endLine) || c.startLine < 1 || c.endLine < c.startLine)
        throw new RangeError("Review lines must be an inclusive 1-based range");
      const id = `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      commit({ ...get().drafts, [ws]: [...(get().drafts[ws] ?? []), { ...c, id }] });
      return id;
    },
    update: (ws, id, text) =>
      commit({ ...get().drafts, [ws]: (get().drafts[ws] ?? []).map((c) => (c.id === id ? { ...c, text } : c)) }),
    remove: (ws, id) => {
      const list = (get().drafts[ws] ?? []).filter((c) => c.id !== id);
      const drafts = { ...get().drafts };
      if (list.length) drafts[ws] = list;
      else delete drafts[ws];
      commit(drafts);
    },
    clear: (ws) => {
      const drafts = { ...get().drafts };
      delete drafts[ws];
      commit(drafts);
    },
  };
});

const EMPTY: ReviewComment[] = [];
export const useReviewComments = (ws: string | undefined) => useReview((s) => (ws ? (s.drafts[ws] ?? EMPTY) : EMPTY));

/** Draft keys: a workspace id, or `gh:owner/name#12` for a GitHub PR reviewed in the Review view. */
export const ghDraftKey = (repo: string, number: number) => `gh:${repo}#${number}`;
const isWorkspaceKey = (key: string) => !key.startsWith("gh:");

/** One message for all drafts, in file and line order. */
export function reviewMessage(comments: ReviewComment[]): string {
  const fence = (text: string) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  const items = comments.map((c, i) => {
    const range = (c.startLine === c.endLine ? `${c.startLine}` : `${c.startLine}-${c.endLine}`) + (c.side === "old" ? " (removed, base side)" : "");
    const f = fence(c.excerpt);
    return `${i + 1}. \`${c.path}:${range}\`\n${f}\n${c.excerpt.replace(/\n+$/, "")}\n${f}\n${c.text.trim()}`;
  });
  return `${REVIEW_INTRO}${items.join("\n\n")}`;
}
const REVIEW_INTRO = "Review comments on your changes:\n\n";

/** The comments back out of a sent `reviewMessage`, so the chat can show them as code. Null for any other text. */
export function parseReviewMessage(message: string): { place: string; excerpt: string; text: string }[] | null {
  if (!message.startsWith(REVIEW_INTRO)) return null;
  const found: { place: string; excerpt: string; text: string }[] = [];
  let rest = message.slice(REVIEW_INTRO.length);
  while (rest) {
    const n = found.length + 1;
    // The next comment starts at its own number, so a list or code inside a comment stays part of it.
    const m = new RegExp(`^${n}\\. \`([^\`\\n]+)\`\\n(\`{3,})\\n([\\s\\S]*?)\\n\\2\\n([\\s\\S]*?)(?:\\n\\n(?=${n + 1}\\. \`[^\`\\n]+\`\\n\`{3,}\\n)|$)`).exec(rest);
    if (!m) return null;
    found.push({ place: m[1], excerpt: m[3], text: m[4] });
    rest = rest.slice(m[0].length);
  }
  return found.length ? found : null;
}

export async function sendReview(ws: string): Promise<boolean> {
  const comments = useReview.getState().drafts[ws] ?? [];
  if (!comments.length) return false;
  // Session startup can outlast the persisted userMessage event. Consume this
  // batch now so the bar clears immediately and a second click cannot resend it.
  useReview.getState().clear(ws);
  try {
    await api.sendMessage(ws, reviewMessage(comments));
  } catch (e) {
    // Preserve any new comments written while the send was pending.
    useReview.setState((s) => {
      const current = s.drafts[ws] ?? [];
      const ids = new Set(current.map((c) => c.id));
      const drafts = { ...s.drafts, [ws]: [...comments.filter((c) => !ids.has(c.id)), ...current] };
      save(drafts);
      return { drafts };
    });
    useApp.getState().setError(String(e));
    return false;
  }
  return true;
}

export async function discardReview(ws: string): Promise<boolean> {
  const n = useReview.getState().drafts[ws]?.length ?? 0;
  if (!n) return false;
  if (!(await confirmAction(`Discard ${n} review comment${n === 1 ? "" : "s"}?`, "Discard"))) return false;
  useReview.getState().clear(ws);
  return true;
}

// Dev-only hook: add accepts the same inclusive, 1-based range as the gutter/store.
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__ORBIT_REVIEW__ = {
    add: (ws: string, c: Omit<ReviewComment, "id" | "side">) => useReview.getState().add(ws, { ...c, side: "new" }),
    send: (ws: string) => sendReview(ws),
    list: (ws: string) => useReview.getState().drafts[ws] ?? [],
  };
}

/** The workspace review commands act on: the one with drafts that is selected, else the only one with drafts. */
export function reviewTarget(): string | null {
  const drafts = useReview.getState().drafts;
  const selected = useApp.getState().selectedId;
  if (selected && drafts[selected]?.length) return selected;
  const ids = Object.keys(drafts).filter((id) => isWorkspaceKey(id) && drafts[id].length);
  return ids.length === 1 ? ids[0] : null;
}
