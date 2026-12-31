import { create } from "zustand";
import { attentionReason, hasApproval, type Reason } from "../lib/attention";
import { bulkEligible, bulkPartition, type BulkAction } from "../lib/board";
import { confirmAction } from "../lib/confirm";
import { conflictsSoon } from "../lib/forecast";
import { api, type Workspace } from "../lib/ipc";
import { useApp } from "./app";
import { useToolbox, waitingRun } from "./toolbox";
import { DIRTY, UNCHECKED } from "../lib/archive";

type AppSnapshot = ReturnType<typeof useApp.getState>;

/** Why a workspace is in the inbox, with the same inputs the inbox and the sidebar badge use. */
export function reasonOf(s: AppSnapshot, ws: Workspace): Reason | null {
  const staleLimits = s.settings ? { days: s.settings.staleDays, behind: s.settings.staleBehind } : undefined;
  const group = ws.attemptGroup ? s.attemptGroups[ws.attemptGroup] : undefined;
  if (group?.status === "running") return null;
  return attentionReason(
    ws,
    s.summaries[ws.id],
    s.prs[ws.id],
    staleLimits,
    s.reviews[ws.id]?.review,
    { contextTokens: s.usage[ws.id]?.contextTokens ?? null, contextWindow: s.usage[ws.id]?.contextWindow ?? null, suggestAt: s.settings?.handoffSuggestAt ?? 80 },
    s.goals[ws.id],
    Object.values(s.orchestrations).find((o) => o.leadWorkspaceId === ws.id),
    conflictsSoon(ws, s.forecast, s.prs),
    hasApproval(s.approvals, ws.id),
    waitingRun(useToolbox.getState().runs, ws.id)?.updatedAt,
  );
}

export interface BulkProgress {
  action: BulkAction;
  total: number;
  done: number;
  running: boolean;
  failures: { name: string; error: string }[];
  skipped: { name: string; reason: string }[];
}

interface BulkRunState {
  progress: BulkProgress | null;
  close: () => void;
}
export const useBulkRun = create<BulkRunState>((set) => ({ progress: null, close: () => set({ progress: null }) }));

/** The backend refuses to delete a worktree with unsaved work, or one it can't check; bulk archive skips those. */
const skipReason = (e: unknown) =>
  String(e).includes(DIRTY) ? "Uncommitted changes" : String(e).includes(UNCHECKED) ? "Couldn't check for unsaved work" : null;

async function perform(action: BulkAction, ws: Workspace, text: string) {
  const app = useApp.getState();
  switch (action) {
    case "message":
      return void (await api.sendMessage(ws.id, text));
    case "sync":
      app.upsertWorkspace(await api.syncNow(ws.id));
      return void app.refreshChanges(ws.id);
    case "ship": {
      const res = await api.prepareShip(ws.id, false);
      if (!res.ok) throw new Error(`Checks failed (${res.checks?.command ?? "the check command"})`);
      return void (await api.runSkill(ws.id, "shipkit:ship", res.notes ?? ""));
    }
    case "archive":
      await api.archiveWorkspace(ws.id, true);
      return app.removeWorkspace(ws.id);
    case "dismiss":
      return void (await app.dismiss(ws.id));
  }
}

/** Runs `action` over the selected workspaces one after another, skipping the ones it does not apply to. */
export async function runBulk(action: BulkAction, text = "") {
  if (useBulkRun.getState().progress?.running) return;
  const s = useApp.getState();
  const picked = s.bulk.map((id) => s.workspaces.find((w) => w.id === id)).filter((w): w is Workspace => !!w);
  if (picked.length === 0) return;
  const { eligible, skipped } = bulkPartition(picked, (ws) =>
    bulkEligible(action, ws, { changedFiles: s.changes[ws.id]?.length ?? 0, pr: s.prs[ws.id], reason: reasonOf(s, ws) }),
  );
  const skippedRows = skipped.map((x) => ({ name: x.item.name, reason: x.reason }));
  if (action === "archive" && eligible.length > 0) {
    const list = eligible.map((w) => `  ${w.name}`).join("\n");
    const note = skippedRows.length ? `\n\nSkipped: ${skippedRows.map((x) => `${x.name} (${x.reason})`).join(", ")}` : "";
    const ok = await confirmAction(`Archive ${eligible.length} workspace${eligible.length === 1 ? "" : "s"} and delete their worktrees?\n\n${list}\n\nBranches are kept; workspaces with uncommitted changes, or that can't be checked, are skipped.${note}`, "Archive");
    if (!ok) return;
  }
  const progress = (p: Partial<BulkProgress>) =>
    useBulkRun.setState((st) => ({ progress: { ...(st.progress as BulkProgress), ...p } }));
  useBulkRun.setState({ progress: { action, total: eligible.length, done: 0, running: eligible.length > 0, failures: [], skipped: skippedRows } });
  const failures: BulkProgress["failures"] = [];
  const failedIds: string[] = [];
  let done = 0;
  for (const ws of eligible) {
    try {
      await perform(action, ws, text);
    } catch (e) {
      const reason = action === "archive" ? skipReason(e) : null;
      if (reason) skippedRows.push({ name: ws.name, reason });
      else failures.push({ name: ws.name, error: String(e instanceof Error ? e.message : e) });
      failedIds.push(ws.id);
    }
    done += 1;
    progress({ done, failures: [...failures], skipped: [...skippedRows] });
  }
  progress({ running: false });
  // Whatever did not go through stays selected so it can be retried or handled by hand.
  const keep = new Set([...failedIds, ...skipped.map((x) => x.item.id)]);
  useApp.getState().setBulk(useApp.getState().bulk.filter((id) => keep.has(id)));
  useApp.getState().setBulkComposer(false);
}
