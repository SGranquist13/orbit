import { Dialog } from "./ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Command } from "cmdk";
import { searchScore } from "../lib/searchScore";
import { api, historyApi, type StoredEvent, type TranscriptFilters, type TranscriptHit } from "../lib/ipc";
import { useApp } from "../stores/app";
import { useTranscriptNavigation } from "../stores/transcriptNavigation";
import { Button } from "./ui";
import { shareRun } from "./ShareRun";

export function HighlightedSnippet({ text }: { text: string }) {
  return <>{text.split(/(\[\[.*?\]\])/gs).map((part, i) => part.startsWith("[[") && part.endsWith("]]" ) ? <mark key={i} className="bg-hover text-fg underline decoration-info">{part.slice(2, -2)}</mark> : part)}</>;
}
/** Commands, workspaces and local history share one input and keyboard selection. */
export function TranscriptSearch({ search, setSearch, close, children }: {
  search: string; setSearch: (next: string) => void; close: () => void; children: React.ReactNode;
}) {
  const onlyHistory = search.startsWith("?");
  const query = onlyHistory ? search.slice(1).trimStart() : search;
  const input = useRef<HTMLInputElement>(null);
  const [since, setSince] = useState("");
  const repos = useApp(s => s.repos);
  const [filters, setFilters] = useState<TranscriptFilters>({});
  const [hits, setHits] = useState<TranscriptHit[]>([]), [loading, setLoading] = useState(false), [error, setError] = useState("");
  const [archived, setArchived] = useState<{ hit: TranscriptHit; events: StoredEvent[] } | null>(null);
  const groups = useMemo(() => hits.reduce((groups, hit) => { const rows = groups.get(hit.workspaceId) ?? []; rows.push(hit); groups.set(hit.workspaceId, rows); return groups; }, new Map<string, TranscriptHit[]>()), [hits]);
  useEffect(() => {
    let stale = false;
    setHits([]); setError(""); setLoading(!!query.trim());
    const timer = setTimeout(() => {
      if (!query.trim()) { setLoading(false); return; }
      void historyApi.search(query, onlyHistory ? filters : {}).then(h => { if (!stale) setHits(h); }).catch(e => { if (!stale) setError(String(e)); }).finally(() => { if (!stale) setLoading(false); });
    }, 180);
    return () => { stale = true; clearTimeout(timer); };
  }, [query, filters, onlyHistory]);
  useEffect(() => {
    if (archived) document.getElementById(`archive-event-${archived.hit.seq}`)?.scrollIntoView({ block: "center" });
  }, [archived]);
  const openHit = async (hit: TranscriptHit) => {
    try {
      if (hit.archived) { setArchived({ hit, events: await api.loadEvents(hit.workspaceId) }); return; }
      useTranscriptNavigation.setState({ target: { workspaceId: hit.workspaceId, seq: hit.seq } });
      useApp.getState().select(hit.workspaceId); close();
    } catch (e) { setError(String(e)); }
  };
  const control = "min-w-0 rounded-[3px] border border-line bg-panel px-2 py-1 text-[12px] text-dim";
  function changeScope() {
    setSearch(onlyHistory ? query : "?" + query);
    input.current?.focus();
  }
  return <Dialog aria-label="Search" className="fixed inset-0 z-50 grid place-items-center bg-overlay " onDismiss={close}>
    <Command filter={searchScore}
      loop label="Search workspaces, commands and conversations" onMouseDown={e => e.stopPropagation()} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); if (archived) setArchived(null); else close(); } }} className="flex max-h-[min(680px,88vh)] w-[680px] max-w-[95vw] flex-col overflow-hidden rounded-md border border-line bg-raised shadow-pop">
      {archived ? <>
        <div onKeyDown={e => { if (e.key === "Enter") e.stopPropagation(); }} className="flex shrink-0 items-center gap-3 border-b border-line p-3 text-[13px]"><Button autoFocus onClick={() => setArchived(null)}>Back</Button><span className="flex-1 truncate">{archived.hit.workspaceName} - Archived, read-only</span><Button onClick={() => { shareRun(archived.hit.workspaceId); close(); }}>Share</Button><Button onClick={() => void api.restoreWorkspace(archived.hit.workspaceId).then(ws => { useApp.setState(s => ({ workspaces: [...s.workspaces.filter(w => w.id !== ws.id), ws] })); useApp.getState().select(ws.id); close(); }).catch(e => setError(String(e)))}>Restore</Button></div>
        <div className="min-h-0 overflow-auto p-4">{archived.events.map(e => {
          const ev = e.event;
          const text = ev.type === "userMessage" || ev.type === "message" ? ev.text : ev.type === "toolCall" ? `${ev.name}\n${JSON.stringify(ev.input, null, 2)}` : ev.type === "toolResult" ? ev.output : ev.type === "error" ? ev.message : ev.type === "turnCompleted" ? ev.error ?? "" : ev.type === "exited" && ev.code !== 0 ? ev.stderr : "";
          const label = ev.type === "userMessage" ? "You" : ev.type === "message" ? "Assistant" : ev.type === "toolCall" ? "Tool" : ev.type === "toolResult" ? "Tool output" : "Error";
          return text ? <article id={`archive-event-${e.seq}`} key={e.seq} className="mb-4 border-b border-line pb-4"><p className="mb-1 text-[11px] text-mute">{label} - {new Date(e.ts).toLocaleString()}</p><p className="selectable whitespace-pre-wrap break-words text-[13px]">{text}</p></article> : null;
        })}</div>
      </> : <>
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4">
          <Command.Input autoFocus ref={input} aria-label="Search" value={query}
            onValueChange={value => setSearch((onlyHistory ? "?" : "") + value)}
            placeholder={onlyHistory ? "Search conversations or type who touched src/file.ts" : "Search workspaces, commands and conversations"}
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-mute" />
          <Button onKeyDown={e => { if (e.key === "Enter") e.stopPropagation(); }} aria-pressed={onlyHistory} onClick={changeScope} className={onlyHistory ? "bg-hover" : ""}>
            {onlyHistory ? "Show all" : "Conversations"}
          </Button>
        </div>
        {onlyHistory && <div className="flex flex-wrap gap-2 border-b border-line px-3 py-2"
          onKeyDown={event => { if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); }}>
          <select aria-label="Repository filter" className={control} value={filters.repo ?? ""} onChange={e => setFilters({ ...filters, repo: e.target.value || undefined })}><option value="">All repositories</option>{repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
          <select aria-label="Agent filter" className={control} value={filters.agent ?? ""} onChange={e => setFilters({ ...filters, agent: e.target.value || undefined })}><option value="">All agents</option><option value="claude">Claude</option><option value="codex">Codex</option></select>
          <select aria-label="Kind filter" className={control} value={filters.kind ?? ""} onChange={e => setFilters({ ...filters, kind: e.target.value || undefined })}><option value="">All event kinds</option><option value="userMessage">User messages</option><option value="message">Assistant messages</option><option value="toolCall">Tool calls</option><option value="error">Errors</option></select>
          <input type="date" aria-label="Since date" value={since} className={control} onChange={e => { setSince(e.target.value); setFilters({ ...filters, since: e.target.value ? new Date(e.target.value + "T00:00:00").getTime() : undefined }); }} />
        </div>}
        {(onlyHistory || loading || hits.length > 0) && <p role="status" className="px-4 py-2 text-[12px] text-mute">
          {loading ? "Searching conversations…" : query.trim() ? hits.length + " conversation matches" +
            (hits.length === 200 ? " (limit reached, narrow your search)" : "") : "Search active and archived runs."}
        </p>}
        <Command.List className="min-h-0 overflow-auto p-2">
          {!loading && !error && query.trim() && !hits.length && <Command.Empty className="p-5 text-center text-[13px] text-mute">No matches.</Command.Empty>}
          {!onlyHistory && children}
          {[...groups].map(([id, rows]) => <Command.Group key={id} heading={`${rows[0].workspaceName}${rows[0].archived ? " (Archived)" : ""}`} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-mute">
            {rows.map(hit => <Command.Item key={hit.seq} value={"history-result:" + id + ":" + hit.seq} onSelect={() => void openHit(hit)} data-transcript-hit className="cursor-default rounded-[3px] px-3 py-2 data-[selected=true]:bg-hover"><div className="mb-1 flex gap-2 text-[12px] text-mute"><span>{({ userMessage: "You", message: "Assistant", toolCall: "Tool", error: "Error" } as Record<string, string>)[hit.kind] ?? hit.kind}</span><time>{new Date(hit.ts).toLocaleString()}</time></div><p className="line-clamp-3 whitespace-pre-wrap break-words text-[13px] text-dim"><HighlightedSnippet text={hit.snippet} /></p></Command.Item>)}
          </Command.Group>)}
        </Command.List>
      </>}
      {error && <p role="alert" className="p-3 text-[12px] text-bad">{error}</p>}
    </Command>
  </Dialog>;
}
