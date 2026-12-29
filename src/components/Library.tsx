import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { timeAgo } from "../lib/attention";
import { api, type Workspace } from "../lib/ipc";
import { libraryItems } from "../lib/library";
import { useApp } from "../stores/app";
import { agentLabel, Button, EmptyState, ErrorState, PageTitle, Skeleton } from "./ui";

export function Library() {
  const workspaces = useApp(s => s.workspaces);
  const summaries = useApp(s => s.summaries);
  const prs = useApp(s => s.prs);
  const repos = useApp(s => s.repos);
  const splits = useApp(s => s.orchestrations);
  const goals = useApp(s => s.goals);
  const [archived, setArchived] = useState<Workspace[] | null>(null);
  const [query, setQuery] = useState("");
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    api.listArchivedWorkspaces().then(items => {
      if (active) setArchived(items);
    }, e => {
      if (active) setError("Could not load archived workspaces. " + String(e));
    });
    return () => { active = false; };
  }, [attempt, workspaces.length]);

  const rows = useMemo(() => {
    const active = new Set(Object.values(goals).filter(g => g.status === "running").map(g => g.workspaceId));
    for (const split of Object.values(splits)) {
      if (split.status === "done" || split.status === "cancelled") continue;
      active.add(split.leadWorkspaceId);
      for (const part of split.parts) {
        if (part.workspaceId && part.status !== "merged") active.add(part.workspaceId);
      }
    }
    return libraryItems(workspaces, archived ?? [], summaries, prs,
      Object.fromEntries(repos.map(r => [r.id, r.name])), query, active);
  }, [workspaces, archived, summaries, prs, repos, query, splits, goals]);

  async function restore(ws: Workspace) {
    if (restoring) return;
    setRestoring(ws.id);
    try {
      const live = await api.restoreWorkspace(ws.id);
      const app = useApp.getState();
      app.upsertWorkspace(live);
      // A restore can take time. Don't navigate away from a workspace opened in the meantime.
      if (app.view === "inbox" && !app.newWorkspaceOpen) app.select(live.id);
    } catch (e) {
      useApp.getState().setError("Could not restore " + ws.name + ". Check the project path and branch, then try again. " + String(e));
    } finally {
      setRestoring(null);
    }
  }

  return <section aria-label="Library" className="mx-auto flex min-h-0 w-full max-w-[808px] flex-1 flex-col px-6 pb-4 pt-6">
    <div className="mb-5"><PageTitle sub="Chats that are done or archived. Archived ones can be brought back.">Finished work</PageTitle></div>
    <label className="mb-3 flex shrink-0 items-center gap-2 rounded-[10px] bg-panel px-3">
      <Search className="size-4 text-mute" />
      <input autoFocus aria-label="Search Library" placeholder="Find finished or archived work" type="search" value={query}
        onChange={e => setQuery(e.target.value)} className="h-9 min-w-0 flex-1 bg-transparent text-[13px]" />
      <span role="status" className="text-[12px] tabular-nums text-dim">{rows.length}</span>
    </label>
    {error && <ErrorState>{error} <Button onClick={() => retry(i => i + 1)}>Retry</Button></ErrorState>}
    {!archived && !error && <Skeleton label="Loading archives" />}
    {!!archived && !rows.length && <EmptyState>{query ? "No matching workspaces." : "Finished and archived workspaces will appear here."}</EmptyState>}
    <ul className="min-h-0 flex-1 overflow-y-auto">
      {rows.map(({ ws, project, kind, at }) => <li key={ws.id} data-library-id={ws.id} className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-panel focus-within:bg-panel">
        <div className="min-w-0 flex-1">
          <div className="break-words text-[13px] font-medium">{ws.name}</div>
          <p className="mt-1 break-all text-[12px] text-dim">{project} / {ws.branch} · {agentLabel[ws.agent]}</p>
        </div>
        <span className="text-[12px] text-dim">{kind} <time title={new Date(at).toLocaleString()}>{timeAgo(at)}</time></span>
        {kind === "Archived" ? ws.targetId
          ? <span className="max-w-36 text-[12px] text-dim">Remote restore unavailable</span>
          : <Button className="bg-hover" aria-label={"Restore " + ws.name} disabled={!!restoring} onClick={() => void restore(ws)}>{restoring === ws.id ? "Restoring…" : "Restore"}</Button>
          : <Button aria-label={"Open " + ws.name} onClick={() => useApp.getState().select(ws.id)}>Open</Button>}
      </li>)}
    </ul>
  </section>;
}
