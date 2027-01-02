// Pure rules for bulk actions: which chats an action applies to, and what a Shift-click picks.
import type { Reason } from "./attention";
import type { PrStatus, Workspace } from "./ipc";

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
