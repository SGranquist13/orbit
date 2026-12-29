import { confirmAction } from "../lib/confirm";
import { useEffect, useRef, useState } from "react";
import { memoryApi, type MemoryProposal } from "../lib/ipc";
import { useApp } from "../stores/app";
import { useMemory } from "../stores/memory";
import { Button, ErrorState, ListRow, Skeleton, cn, PageTitle } from "./ui";

type Draft = { text: string; saved: string; changed: boolean };

export function Memory() {
  const repos = useApp((s) => s.repos);
  const proposals = useMemory((s) => s.proposals);
  const scope = useMemory((s) => s.scope);
  const tick = useMemory((s) => s.tick);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const request = useRef(0);
  const key = scope ?? "user";
  const draft = drafts[key];
  const dirty = !!draft && draft.text !== draft.saved;
  const load = async (force = false) => {
    if (force && dirty && !await confirmAction("Discard your edits and reload these notes from disk?", "Reload")) return;
    const sequence = ++request.current;
    setLoadError("");
    try {
      const text = await memoryApi.get(scope ? "repo" : "user", scope ?? undefined);
      if (sequence !== request.current) return;
      setDrafts((all) => {
        const current = all[key];
        if (!force && current && current.text !== current.saved) return { ...all, [key]: { ...current, changed: text !== current.saved } };
        return { ...all, [key]: { text, saved: text, changed: false } };
      });
    } catch (e) { if (request.current === sequence) setLoadError("Could not read notes. " + String(e)); }
  };
  useEffect(() => { void load(); }, [key, tick]);
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(null), 2000); return () => clearTimeout(timer); }, [saved]);
  const save = async () => {
    if (!draft || !dirty || saving) return;
    if (draft.changed && !await confirmAction("These notes changed on disk. Replace the newer version with your edits?", "Replace")) return;
    setSaving(true);
    try {
      await memoryApi.set(scope ? "repo" : "user", scope ?? undefined, draft.text);
      setDrafts((all) => ({ ...all, [key]: { ...all[key], saved: draft.text, changed: false } }));
      setSaved(key);
    } catch (e) {
      useApp.getState().setError("Could not save notes. Your edits are still here. " + String(e));
    } finally { setSaving(false); }
  };
  const visible = proposals.filter((p) => scope === null ? p.scope === "user" : p.scope === "repo" && p.repoId === scope);
  const rows = [{ id: null, name: "You" }, ...repos.map((r) => ({ id: r.id, name: r.name }))];
  const lines = draft?.text.split("\n").filter((line) => query && line.toLowerCase().includes(query.toLowerCase())) ?? [];
  return <div data-memory className="@container flex min-w-0 flex-1 flex-col">
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 px-6 py-2.5">
      <h1 className="text-[15px] font-semibold">Memory</h1>
      <span className="text-[13px] text-mute"><span data-memory-count>{proposals.length}</span> to review</span>
      <input aria-label="Search notes" value={query} onChange={e => setQuery(e.target.value)}
        type="search" placeholder="Search notes" className="ml-auto h-8 w-56 rounded-lg bg-panel px-3 text-[13px]" />
    </header>
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Note scope" className="w-48 shrink-0 overflow-y-auto p-2 @min-[980px]:w-64">
        {rows.map(row => {
          const count = proposals.filter(p => row.id === null ? p.scope === "user" : p.scope === "repo" && p.repoId === row.id).length;
          const id = row.id ?? "user";
          return <ListRow key={id} data-memory-scope={id} aria-pressed={scope === row.id}
            onClick={() => useMemory.getState().selectScope(row.id)}
            className={cn("w-full py-2 text-dim", scope === row.id && "bg-hover font-medium text-fg")}>
            <span className="min-w-0 flex-1 break-words">{row.name}</span>
            {drafts[id] && drafts[id].text !== drafts[id].saved && <span aria-label="Unsaved" className="size-1.5 rounded-full bg-fg" />}
            {count > 0 && <span className="tabular-nums text-mute">{count}</span>}
          </ListRow>;
        })}
      </nav>
      <main className="min-w-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-[808px] space-y-4 px-6 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[240px] flex-1 break-words">
              <PageTitle sub="Agents read these notes when they start a chat.">
                {visible.length ? (visible.length === 1 ? "1 suggestion to review" : `${visible.length} suggestions to review`)
                  : `What agents know about ${scope ? repos.find(r => r.id === scope)?.name ?? "this project" : "you"}`}
              </PageTitle>
            </div>
            {saved === key && !dirty && <span role="status" className="text-[12px] text-dim">Saved</span>}
            {dirty && <Button disabled={saving} onClick={() => void load(true)}>Revert</Button>}
            <Button variant="primary" title="Save (Ctrl+S)" disabled={!dirty || saving} onClick={() => void save()}>Save</Button>
          </div>
          {loadError ? <ErrorState>{loadError} <Button onClick={() => void load()}>Retry</Button></ErrorState> :
            !draft && <Skeleton label="Loading notes" />}
          {draft?.changed && <p role="status" className="text-[13px] text-fg">Notes changed on disk. <Button onClick={() => void load(true)}>Reload</Button></p>}
          {query && draft && <div className="space-y-2 break-words text-[13px] text-dim">
            {lines.length ? lines.map((line,i) => <div key={i}><Highlight text={line} query={query} /></div>) : <p>No matching notes.</p>}
          </div>}
          {!query && visible.map(p => <Proposal key={p.id} proposal={p} />)}
          {draft && !query && <textarea aria-label="Memory notes" value={draft.text}
            placeholder={scope ? "Project commands, conventions and known pitfalls" : "Preferences to share with your agents"}
            onChange={e => setDrafts(all => ({ ...all, [key]: { ...all[key], text: e.target.value } }))}
            onKeyDown={e => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                e.stopPropagation();
                void save();
              }
            }}
            className="min-h-[min(46vh,460px)] w-full resize-y rounded-2xl bg-raised p-4 text-[14px] leading-relaxed" />}
        </div>
      </main>
    </div>
  </div>;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const parts: React.ReactNode[] = []; let pos = 0; const lower = text.toLowerCase(); const needle = query.toLowerCase();
  for (let at = lower.indexOf(needle, pos); at >= 0; at = lower.indexOf(needle, pos)) { parts.push(text.slice(pos, at), <mark key={at} className="bg-hover font-semibold text-fg underline">{text.slice(at, at + query.length)}</mark>); pos = at + query.length; }
  parts.push(text.slice(pos)); return <>{parts}</>;
}

function Proposal({ proposal: p }: { proposal: MemoryProposal }) {
  const workspace = useApp((s) => s.workspaces.find((w) => w.id === p.workspaceId));
  const [editing, setEditing] = useState(false); const [text, setText] = useState(p.text); const [busy, setBusy] = useState(false);
  const decide = async (accept: boolean) => { if (busy) return; setBusy(true); try { if (accept) await useMemory.getState().accept(p.id, editing ? text : undefined); else await useMemory.getState().reject(p.id); } catch { setBusy(false); } };
  return <div data-memory-proposal={p.id} className="break-words rounded-2xl bg-panel p-4 text-[14px]">
    {editing ? <input autoFocus aria-label="Edit suggestion" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) void decide(true); if (e.key === "Escape") { setText(p.text); setEditing(false); } }} className="w-full rounded-lg bg-bg px-2 py-1" /> : <p>{p.text}</p>}
    <p className="mt-1 text-mute">{p.reason}</p>
    {workspace && <button className="mt-1 text-mute underline hover:text-fg" onClick={() => useApp.getState().select(workspace.id)}>{workspace.name}</button>}
    <div className="mt-2 flex gap-2"><Button variant="primary" disabled={busy || (editing && !text.trim())} onClick={() => void decide(true)}>{editing ? "Save" : "Approve"}</Button><Button disabled={busy} onClick={() => { if (editing) { setText(p.text); setEditing(false); } else setEditing(true); }}>{editing ? "Cancel" : "Edit"}</Button><Button disabled={busy} onClick={() => void decide(false)}>Reject</Button></div>
  </div>;
}
