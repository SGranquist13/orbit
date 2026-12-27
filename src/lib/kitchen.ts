import type { Reason } from "./attention";
import type { Goal, OrchestrationStatus, PrStatus, WorkspaceStatus } from "./ipc";

export const stations = {
  needs: "Needs you",
  heat: "On the heat",
  ready: "Ready to serve",
  prep: "Prep",
  served: "Served today",
} as const;

export type Station = keyof typeof stations;
export const servedWindow = 86_400_000;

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

const finished = new Set<Reason>(["done", "goalDone", "orchDone", "commentsDone"]);

/** Assign one station per dish. Only old or undated history falls out of the kitchen. */
export function stationFor(s: Signals, now: number): Station | null {
  if (s.reason && !finished.has(s.reason)) return "needs";
  if (s.archivedAt != null || s.pr === "MERGED") {
    const at = s.archivedAt ?? s.mergedAt;
    return at != null && at <= now && now - at < servedWindow ? "served" : null;
  }
  if (s.status === "error" || s.split === "failed" || s.split === "paused" || s.goal === "failed") return "needs";
  if (s.waiting || s.split === "proposed") return "prep";
  if (s.status === "running" || s.goal === "running" || s.split === "running" ||
      s.split === "planning" || s.split === "merging") return "heat";
  if (s.reason || s.pr === "OPEN" || s.changed || s.status === "done" ||
      s.goal === "done" || s.split === "done") return "ready";
  return "prep";
}

const vessels = ["pan", "pot", "bowl", "cover"] as const;
export function dishShape(id: string) {
  let hash = 0;
  for (const c of id) hash = Math.imul(31, hash) + c.charCodeAt(0);
  return vessels[(hash >>> 0) % vessels.length];
}
