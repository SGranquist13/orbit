import type { PrStatus, Summary, Workspace } from "./ipc";

export type LibraryItem = { ws: Workspace; kind: "Archived" | "Finished"; at: number; project: string };

export function libraryItems(
  workspaces: Workspace[], archives: Workspace[], summaries: Record<string, Summary>,
  prs: Record<string, PrStatus | null | undefined>, projects: Record<string, string>, query: string, active: ReadonlySet<string> = new Set(),
) {
  const live = new Set(workspaces.map(w => w.id));
  const rows: LibraryItem[] = [];
  const words = query.trim().toLowerCase().split(/\s+/);
  function add(ws: Workspace, kind: LibraryItem["kind"], at: number) {
    const project = projects[ws.repoId] ?? "Unknown project";
    const text = [ws.name, ws.branch, project, ws.agent, kind].join(" ").toLowerCase();
    if (words.every(word => text.includes(word))) rows.push({ ws, kind, at, project });
  }
  for (const ws of workspaces) {
    if (active.has(ws.id) || ws.status === "running" || ws.afterWorkspaceId) continue;
    const summary = summaries[ws.id];
    const pr = prs[ws.id];
    if (ws.status === "done" || pr?.state === "MERGED" ||
      (ws.status === "idle" && summary?.lastTurnSeq && !summary.lastTurnError && !summary.lastTurnInterrupted)) {
      add(ws, "Finished", pr?.mergedAt ?? summary?.lastActivityTs ?? ws.updatedAt);
    }
  }
  for (const ws of archives) if (!live.has(ws.id)) add(ws, "Archived", ws.updatedAt);
  return rows.sort((a,b) => b.at - a.at || a.ws.name.localeCompare(b.ws.name));
}
