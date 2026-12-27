import { useEffect, useState } from "react";
import { memoryApi, type MemoryProposal } from "../lib/ipc";
import { useApp } from "../stores/app";
import { useMemory } from "../stores/memory";
import { Button, cn } from "./ui";

type Draft = { text: string; saved: string; changed: boolean };

export function Memory() {
  const repos = useApp((s) => s.repos);
  const proposals = useMemory((s) => s.proposals);
  const scope = useMemory((s) => s.scope);
  const tick = useMemory((s) => s.tick);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState(false);
  const key = scope ?? "user";
  const draft = drafts[key];
  const dirty = !!draft && draft.text !== draft.saved;
  const load = async (force = false) => {
    try {
      const text = await memoryApi.get(scope ? "repo" : "user", scope ?? undefined);
      setDrafts((all) => {
        const current = all[key];
        if (!force && current && current.text !== current.saved) return { ...all, [key]: { ...current, changed: text !== current.saved } };
        return { ...all, [key]: { text, saved: text, changed: false } };
      });
    } catch (e) { useApp.getState().setError(String(e)); }
  };
  useEffect(() => { void load(); }, [key, tick]);
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(false), 2000); return () => clearTimeout(timer); }, [saved]);
  const save = async () => {
    if (!draft || !dirty) return;
    try {
      await memoryApi.set(scope ? "repo" : "user", scope ?? undefined, draft.text);
      setDrafts((all) => ({ ...all, [key]: { ...all[key], saved: draft.text, changed: false } }));
      setSaved(true);
    } catch (e) { useApp.getState().setError(String(e)); }
  };
  const visible = proposals.filter((p) => scope === null ? p.scope === "user" : p.scope === "repo" && p.repoId === scope);
  const rows = [{ id: null, name: "You" }, ...repos.map((r) => ({ id: r.id, name: r.name }))];
  const lines = draft?.text.split("\n").filter((line) => query && line.toLowerCase().includes(query.toLowerCase())) ?? [];
  return <div data-memory className="flex min-w-0 flex-1 flex-col bg-bg">
    <header className="flex h-12 shrink-0 items-center px-6"><h1 className="text-[15px] font-semibold">Memory</h1><span className="ml-2 text-dim" data-memory-count>{proposals.length}</span></header>
    <div className="border-t-[1.5px] border-line" />
    <div className="flex min-h-0 flex-1">
      <div className="w-[300px] shrink-0 overflow-y-auto border-r-[1.5px] border-line p-2">
        {rows.map((row) => { const count = proposals.filter((p) => row.id === null ? p.scope === "user" : p.scope === "repo" && p.repoId === row.id).length; return <button data-memory-scope={row.id ?? "user"} key={row.id ?? "user"} onClick={() => useMemory.getState().selectScope(row.id)} className={cn("flex w-full items-center rounded-[4px] px-3 py-2 text-left text-[12.5px] text-dim hover:bg-hover", scope === row.id && "bg-raised text-fg")}><span className="min-w-0 flex-1 truncate">{row.name}</span>{count > 0 && <span className="tabular-nums text-mute">{count}</span>}</button>; })}
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="flex items-center gap-4"><h2 className="flex-1 text-[15px] font-semibold">{rows.find((r) => r.id === scope)?.name ?? "You"}</h2><input aria-label="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search notes" className="w-56 rounded-[4px] border-[1.5px] border-line bg-bg px-2 py-1.5 text-[12px] outline-none focus:border-line-strong" /></div>
        <div className="mt-5 space-y-2">{visible.map((p) => <Proposal key={p.id} proposal={p} />)}</div>
        <div className="mt-6 flex items-center gap-2"><h3 className="flex-1 text-[12px] font-semibold">Notes</h3>{draft?.changed && <span className="text-[12px] text-mute">Changed on disk: <button className="underline hover:text-fg" onClick={() => void load(true)}>Reload</button></span>}{saved && <span className="text-[12px] text-mute">Saved</span>}<Button disabled={!dirty} onClick={() => setDrafts((all) => ({ ...all, [key]: { ...all[key], text: all[key].saved } }))}>Revert</Button><Button disabled={!dirty} onClick={() => void save()}>Save</Button></div>
        {query && <div className="mt-3 space-y-1 text-[12px] text-dim">{lines.length ? lines.map((line, i) => <div key={i}><Highlight text={line} query={query} /></div>) : <p>No matching notes.</p>}</div>}
        {draft && !draft.text && <p className="mt-3 text-[12px] text-mute">Facts every agent should know about {scope ? "this repo" : "you"}: commands, conventions, traps.</p>}
        {draft && !query && <textarea aria-label="Memory notes" value={draft.text} onChange={(e) => setDrafts((all) => ({ ...all, [key]: { ...all[key], text: e.target.value } }))} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); e.stopPropagation(); void save(); } }} className="mt-3 min-h-[280px] w-full resize-y rounded-[4px] border-[1.5px] border-line bg-panel p-3 font-mono text-[12px] leading-relaxed text-fg outline-none focus:border-line-strong" />}
      </div>
    </div>
  </div>;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const parts: React.ReactNode[] = []; let pos = 0; const lower = text.toLowerCase(); const needle = query.toLowerCase();
  for (let at = lower.indexOf(needle, pos); at >= 0; at = lower.indexOf(needle, pos)) { parts.push(text.slice(pos, at), <mark key={at} className="bg-raised text-fg">{text.slice(at, at + query.length)}</mark>); pos = at + query.length; }
  parts.push(text.slice(pos)); return <>{parts}</>;
}

function Proposal({ proposal: p }: { proposal: MemoryProposal }) {
  const workspace = useApp((s) => s.workspaces.find((w) => w.id === p.workspaceId));
  const [editing, setEditing] = useState(false); const [text, setText] = useState(p.text); const [busy, setBusy] = useState(false);
  const decide = async (accept: boolean) => { setBusy(true); try { if (accept) await useMemory.getState().accept(p.id, editing ? text : undefined); else await useMemory.getState().reject(p.id); } catch { setBusy(false); } };
  return <div data-memory-proposal={p.id} className="rounded-[4px] border-[1.5px] border-line bg-panel p-3 text-[12.5px]">
    {editing ? <input autoFocus aria-label="Edit suggestion" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) void decide(true); if (e.key === "Escape") { setText(p.text); setEditing(false); } }} className="w-full rounded-[3px] border-[1.5px] border-line bg-bg px-2 py-1 outline-none" /> : <p>{p.text}</p>}
    <p className="mt-1 text-mute">{p.reason}</p>
    {workspace && <button className="mt-1 text-mute underline hover:text-fg" onClick={() => useApp.getState().select(workspace.id)}>{workspace.name}</button>}
    <div className="mt-2 flex gap-2"><Button disabled={busy || (editing && !text.trim())} onClick={() => void decide(true)}>{editing ? "Save" : "Approve"}</Button><Button disabled={busy} onClick={() => { if (editing) { setText(p.text); setEditing(false); } else setEditing(true); }}>{editing ? "Cancel" : "Edit"}</Button><Button disabled={busy} onClick={() => void decide(false)}>Reject</Button></div>
  </div>;
}
