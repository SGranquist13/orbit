import type { Reason } from "./attention";
import type { Goal, OrchestrationStatus, PrStatus, WorkspaceStatus } from "./ipc";

export const stations = {
  needs: "Needs you",
  running: "Running",
  ready: "Ready for review",
  backlog: "Backlog",
  done: "Done today",
} as const;

export type Station = keyof typeof stations;
export const doneWindow = 86_400_000;

type Signals = {
  status?: WorkspaceStatus;
  reason?: Reason | null;
  waiting?: boolean;
  split?: OrchestrationStatus;
  goal?: Goal["status"];
  changed?: boolean;
  pr?: PrStatus["state"];
  mergedAt?: number | null;
  archivedAt?: number;
};

export const finished = new Set<Reason>(["done", "goalDone", "orchDone", "commentsDone"]);

/** Assign one station per workspace. Only old or undated history is left out. */
export function stationFor(s: Signals, now: number): Station | null {
  if (s.reason && !finished.has(s.reason)) return "needs";
  if (s.archivedAt != null || s.pr === "MERGED") {
    const at = s.archivedAt ?? s.mergedAt;
    return at != null && at <= now && now - at < doneWindow ? "done" : null;
  }
  if (s.status === "error" || s.split === "failed" || s.split === "paused" || s.goal === "failed") return "needs";
  if (s.waiting || s.split === "proposed") return "backlog";
  if (s.status === "running" || s.goal === "running" || s.split === "running" ||
      s.split === "planning" || s.split === "merging") return "running";
  if (s.reason || s.pr === "OPEN" || s.changed || s.status === "done" ||
      s.goal === "done" || s.split === "done") return "ready";
  return "backlog";
}
