// Pure rules for the fleet board: which column a workspace sits in, which drags are allowed,
// and which workspaces a bulk action applies to.
import { waitsOnYou, type Reason } from "./attention";
import type { Goal, PrStatus, Summary, Workspace } from "./ipc";

export type Column = "backlog" | "running" | "needs" | "review" | "done";
export const COLUMNS: { id: Column; label: string }[] = [
  { id: "backlog", label: "Backlog" },
  { id: "running", label: "Running" },
  { id: "needs", label: "Needs you" },
  { id: "review", label: "Review" },
  { id: "done", label: "Done" },
];

export const DONE_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * The column of a live workspace, or null when it has nothing going on (idle, no PR, nothing to do).
 * `reason` is `attentionReason(...)` for the workspace; one that waits on the user puts it under "Needs you", any other under "Review".
 */
export function columnFor(
  ws: Pick<Workspace, "status">,
  summary: Pick<Summary, "workspaceId"> | undefined,
  pr: Pick<PrStatus, "state"> | null | undefined,
  goal: Pick<Goal, "status"> | undefined,
  reason: Reason | null = null,
  /** A toolbox run is at work here: it plans and reviews outside the chat, so the status may read idle. */
  toolboxWorking = false,
): Column | null {
  if (pr?.state === "MERGED") return "done";
  if (ws.status === "running" || goal?.status === "running" || toolboxWorking) return "running";
  // Before the summary: a planned run waits for the user before its chat has anything in it.
  if (waitsOnYou(reason)) return "needs";
  if (reason) return "review";
  if (!summary) return pr?.state === "OPEN" ? "review" : null;
  if (pr?.state === "OPEN") return "review";
  return null;
}

/** An archived workspace stays on the board for a week. */
export function recentlyArchived(ws: Pick<Workspace, "updatedAt">, now = Date.now()) {
  return now - ws.updatedAt <= DONE_DAYS * DAY_MS;
}

/** The only drags the board accepts: start a backlog item, or dismiss a chat the inbox lists (`reason`). */
export function moveAllowed(from: Column, to: Column, reason?: Reason | null): boolean {
  return (from === "backlog" && to === "running") || (to === "done" && (from === "needs" || (from === "review" && !!reason)));
}

export type BulkAction = "message" | "sync" | "ship" | "archive" | "dismiss";
export const BULK_LABEL: Record<BulkAction, string> = {
  message: "Message all",
  sync: "Sync onto base",
  ship: "Ship",
  archive: "Archive",
  dismiss: "Dismiss",
};

export interface BulkContext {
  /** Number of changed files in the workspace. */
  changedFiles: number;
  pr: Pick<PrStatus, "state"> | null | undefined;
  /** `attentionReason` for the workspace. */
  reason: Reason | null;
}

/** Whether `action` applies to a workspace; `reason` says why not, for the skipped list. */
export function bulkEligible(
  action: BulkAction,
  ws: Pick<Workspace, "status" | "behind" | "ahead" | "syncConflicts">,
  ctx: BulkContext,
): { ok: true } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  switch (action) {
    case "message":
      return { ok: true };
    case "sync":
      if (ws.status === "running") return no("Running");
      return ws.behind > 0 || ws.syncConflicts.length > 0 ? { ok: true } : no("Already up to date");
    case "ship":
      if (ws.status === "running") return no("Running");
      if (ctx.pr?.state === "OPEN") return no("Already has an open PR");
      return ctx.changedFiles > 0 || ws.ahead > 0 ? { ok: true } : no("No changes");
    case "archive":
      return ws.status === "running" ? no("Running") : { ok: true };
    case "dismiss":
      return ctx.reason ? { ok: true } : no("Not in the inbox");
  }
}

/** Splits ids into the ones an action applies to and the ones it skips (with why). */
export function bulkPartition<T extends { id: string }>(
  items: T[],
  check: (item: T) => ReturnType<typeof bulkEligible>,
): { eligible: T[]; skipped: { item: T; reason: string }[] } {
  const eligible: T[] = [];
  const skipped: { item: T; reason: string }[] = [];
  for (const item of items) {
    const r = check(item);
    if (r.ok) eligible.push(item);
    else skipped.push({ item, reason: r.reason });
  }
  return { eligible, skipped };
}

/** Ids between `anchor` and `to` (inclusive) in `order`; just `to` when the anchor is not in the list. */
export function rangeBetween(order: string[], anchor: string | null, to: string): string[] {
  const a = anchor ? order.indexOf(anchor) : -1;
  const b = order.indexOf(to);
  if (b < 0) return [];
  if (a < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}
