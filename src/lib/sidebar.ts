// The sidebar's three groups: what waits on you, what is working, and everything else.
import { asksQuestion, isSnoozed, type Reason } from "./attention";
import type { Summary, Workspace } from "./ipc";
import { recents } from "./recents";

/** Reasons that wait on the user. A finished chat, an old branch or a full context do not. */
const NEEDS = new Set<Reason>(["approval", "orchPaused", "orchPartFailed", "orchConflict", "goalStuck", "goalBudget", "goalBlocked", "error", "question", "checksFailed", "needsSync", "stackRebase", "conflictSoon", "checks", "changes", "comments", "review", "toolbox"]);

/** A failure or a question stays here after you have looked at it, until it is answered or dismissed. */
export function needsYou(ws: Workspace, summary: Summary | undefined, reason: Reason | null): boolean {
  if (reason && NEEDS.has(reason)) return true;
  if (ws.status === "running" || isSnoozed(ws) || (summary && ws.dismissedSeq >= summary.lastSeq)) return false;
  return ws.status === "error" || asksQuestion(summary?.lastAssistantText ?? null);
}

/** Red for something that broke; white for anything else that waits. */
export const broke = (ws: Workspace, reason: Reason | null) =>
  ws.status === "error" || ws.checksFailed === true || reason === "error" || reason === "checks" || reason === "checksFailed" || reason === "orchPartFailed" || reason === "goalStuck" || reason === "review";

/** Each chat in exactly one group; pins lead their group, and only the Recent ones are capped. */
export function sidebarGroups<T extends { id: string; pinned?: boolean; updatedAt: number }>(items: T[], needs: (w: T) => boolean, working: (w: T) => boolean) {
  const pinsFirst = (rows: T[]) => [...rows.filter((w) => w.pinned), ...rows.filter((w) => !w.pinned)];
  const waiting = items.filter(needs);
  const busy = items.filter((w) => !waiting.includes(w) && working(w));
  const rest = items.filter((w) => !waiting.includes(w) && !busy.includes(w));
  return { needs: pinsFirst(waiting), working: pinsFirst(busy), recent: [...rest.filter((w) => w.pinned), ...recents(rest)] };
}
