// Pure helpers for the conflict forecast: who conflicts with whom, and the order to merge in.
import type { PairForecast, PrStatus, Workspace } from "./ipc";

/** Pairs where merging both really conflicts (not just "touched the same file"). */
export function realConflicts(pairs: PairForecast[]) {
  return pairs.filter((p) => p.conflict && p.exact);
}

/** Workspaces in a real conflict with `id`, with the files that clash. */
export function conflictPeers(id: string, pairs: PairForecast[]): { peer: string; files: string[] }[] {
  return realConflicts(pairs)
    .filter((p) => p.a === id || p.b === id)
    .map((p) => ({ peer: p.a === id ? p.b : p.a, files: p.conflictFiles }));
}

/** Warn tone for the inbox: an open PR that really conflicts with another open PR. */
export function conflictsSoon(ws: Pick<Workspace, "id">, pairs: PairForecast[], prs: Record<string, PrStatus | null | undefined>) {
  return prs[ws.id]?.state === "OPEN" && conflictPeers(ws.id, pairs).some((c) => prs[c.peer]?.state === "OPEN");
}

export interface OrderInput {
  id: string;
  name: string;
  pr: PrStatus | null | undefined;
  /** Changed lines (added + deleted). */
  size: number;
}

export interface OrderEntry {
  workspaceId: string;
  reason: string;
}

/** 0 ready and green, 1 waiting on checks or review, 2 no PR yet or a draft, 3 broken. */
export function readiness(pr: PrStatus | null | undefined): number {
  if (!pr || pr.state !== "OPEN") return 2;
  if (pr.checks.failed > 0 || pr.reviewDecision === "CHANGES_REQUESTED") return 3;
  if (pr.isDraft) return 2;
  if (pr.checks.pending > 0 || pr.reviewDecision === "REVIEW_REQUIRED") return 1;
  return 0;
}

const TIER_REASON = ["Ready and green", "Waiting on checks or review", "Not ready for review yet", "Checks failing or changes requested"];

/**
 * Suggested merge order: ready and green first, smaller first, and of two that conflict the one
 * closer to done goes first (both follow from sorting by readiness, then size). Each entry says why,
 * and who it conflicts with.
 */
export function mergeOrder(items: OrderInput[], pairs: PairForecast[]): OrderEntry[] {
  const sorted = [...items].sort((a, b) => readiness(a.pr) - readiness(b.pr) || a.size - b.size || a.name.localeCompare(b.name));
  const index = new Map(sorted.map((w, i) => [w.id, i]));
  return sorted.map((w, i) => {
    const peers = conflictPeers(w.id, pairs).filter((c) => index.has(c.peer));
    const later = peers.filter((c) => index.get(c.peer)! > i).map((c) => sorted[index.get(c.peer)!].name);
    const earlier = peers.filter((c) => index.get(c.peer)! < i).map((c) => sorted[index.get(c.peer)!].name);
    let reason = TIER_REASON[readiness(w.pr)];
    if (later.length) reason += `; merge before ${later.join(", ")}, which conflicts`;
    if (earlier.length) reason += `; rebase after ${earlier.join(", ")} merges`;
    return { workspaceId: w.id, reason };
  });
}

/** "Conflicts with Refactor auth flow in 2 files". */
export function conflictLine(name: string, files: string[]) {
  return `Conflicts with ${name} in ${files.length} file${files.length === 1 ? "" : "s"}`;
}

/** "Waiting for X to merge" / "Waiting for X to finish". */
export function waitingLabel(ws: Pick<Workspace, "afterWorkspaceId" | "afterMode">, nameOf: (id: string) => string | undefined) {
  if (!ws.afterWorkspaceId) return null;
  const name = nameOf(ws.afterWorkspaceId) ?? "a workspace that is gone";
  return `Waiting for ${name} to ${ws.afterMode === "done" ? "finish" : "merge"}`;
}
