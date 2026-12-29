import { useEffect, useMemo, useRef, useState } from "react";
import { loadLanguage } from "../../lib/code/languages";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { api, historyApi } from "../../lib/ipc";
import { turns_with_commits } from "../../lib/transcript";
import { codeTheme } from "../../lib/code/theme";
import { samePath } from "../../lib/code/agentEdits";
import { useApp } from "../../stores/app";
import { useCode } from "../../stores/code";
import { useTimeTravel } from "../../stores/timeTravel";
import { Button } from "../ui";

export function TimeTravelBar() {
  const root = useCode(s => s.activeRoot);
  const rootId = useCode(s => s.roots.find(r => r.path === root)?.workspaceId);
  const ws = useApp(s => s.workspaces.find(w => w.id === rootId || (!!root && samePath(root, w.path))));
  const events = useApp(s => ws ? s.transcripts[ws.id] : undefined);
  const selected = useTimeTravel(s => s.root === root ? s.turn : null);
  const turns = useMemo(() => turns_with_commits(events ?? []), [events]);
  const available = turns.filter(t => t.sha);
  const index = selected ? available.findIndex(t => t.seq === selected.seq) : available.length;
  useEffect(() => {
    if (ws && !events) void useApp.getState().loadTranscript(ws.id);
  }, [ws?.id, events]);
  useEffect(() => { useTimeTravel.setState({ root, turn: null, files: [] }); }, [root]);
  useEffect(() => {
    if (!root || !selected?.sha) return;
    let cancelled = false;
    useTimeTravel.setState({ files: [] });
    void historyApi.changes(root, selected.sha, selected.previous ?? undefined).then(c => {
      if (!cancelled) useTimeTravel.setState({ files: c.files });
    }).catch(e => { if (!cancelled) useApp.getState().setError(String(e)); });
    return () => { cancelled = true; };
  }, [root, selected?.seq, selected?.sha]);
  // The live event payload omits commitSha; read the persisted checkpoint after completion.
  useEffect(() => {
    if (!ws || !events?.some(e => e.event.type === "turnCompleted" && !e.commitSha)) return;
    const timer = window.setTimeout(() => {
      void api.loadEvents(ws.id).then(next => {
        const commits = new Map(next.map(e => [e.seq, e.commitSha]));
        useApp.setState(s => {
          const current = s.transcripts[ws.id];
          if (!current || !current.some(e => commits.has(e.seq) && e.commitSha !== commits.get(e.seq))) return s;
          return { transcripts: { ...s.transcripts, [ws.id]: current.map(e => commits.has(e.seq) ? { ...e, commitSha: commits.get(e.seq) } : e) } };
        });
      }).catch(e => useApp.getState().setError("Couldn’t refresh saved turns. Reopen Code to retry. " + String(e)));
    }, 1500);
    return () => clearTimeout(timer);
  }, [ws?.id, events]);
  const open = useTimeTravel(s => s.open);
  const saves = !!ws && !ws.targetId && available.length > 0;
  // The History button lives beside the file tabs; it only exists once there is something to go back to.
  useEffect(() => { useTimeTravel.setState({ saves }); }, [saves]);
  if (!saves || (!open && !selected)) return null;
  return <div data-time-travel className="flex shrink-0 items-center gap-3 border-b border-line bg-panel px-3 py-2 text-[12px]">
    <label htmlFor="turn-scrubber" className="shrink-0 text-mute">History</label>
    <input id="turn-scrubber" aria-label="Workspace turn" aria-valuetext={selected ? `After turn ${selected.turn} of ${turns.length}: ${selected.message}` : "Now"} type="range" min={0} max={available.length} step={1} value={index < 0 ? available.length : index} onChange={e => useTimeTravel.setState({ root, turn: available[Number(e.target.value)] ?? null, files: [] })} className="min-w-16 flex-1 accent-current" />
    <span className="min-w-0 flex-1 truncate" title={selected?.message}>{selected ? `After turn ${selected.turn} of ${turns.length} - ${selected.message}` : "Now"}</span>
    {selected && <Button onClick={() => useTimeTravel.setState({ turn: null, files: [] })}>Back to now</Button>}
  </div>;
}

export function HistoricalFile() {
  const root = useCode(s => s.activeRoot);
  const rel = useCode(s => s.roots.find(r => r.path === root)?.activeRel);
  const turn = useTimeTravel(s => s.turn);
  const [diff, setDiff] = useState(false);
  const [content, setContent] = useState<{ text: string | null; diff: string; error?: string } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setContent(null);
    if (!root || !rel || !turn?.sha) return;
    let cancelled = false;
    void Promise.all([historyApi.fileAtCommit(root, rel, turn.sha), historyApi.changes(root, turn.sha, turn.previous ?? undefined, rel)]).then(([text, changes]) => {
      if (!cancelled) setContent({ text, diff: changes.diff });
    }).catch(e => { if (!cancelled) setContent({ text: null, diff: "", error: String(e) }); });
    return () => { cancelled = true; };
  }, [root, rel, turn?.seq, turn?.sha]);
  useEffect(() => {
    if (!host.current || !content || content.text === null || content.error || diff) return;
    const language = new Compartment();
    let cancelled = false;
    const view = new EditorView({ parent: host.current, state: EditorState.create({ doc: content.text, extensions: [codeTheme, lineNumbers(), language.of([]), EditorState.readOnly.of(true), EditorView.editable.of(false)] }) });
    void loadLanguage(rel ?? "").then(extension => { if (!cancelled) view.dispatch({ effects: language.reconfigure(extension) }); });
    return () => { cancelled = true; view.destroy(); };
  }, [content, diff, rel]);
  return <div data-historical-file className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-2 text-[12px] text-mute"><span className="flex-1">Read-only save point{turn?.saved === false ? " (no file changes this turn)" : ""}</span><Button aria-pressed={diff} onClick={() => setDiff(!diff)}>Diff</Button></div>
    {!rel ? <p className="p-4 text-mute">Select a file.</p> : !content ? <p role="status" className="p-4 text-mute">Loading save point...</p> : content.error ? <p role="alert" className="p-4 text-bad">{content.error}</p> : diff ? <pre className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[12px]">{content.diff ? content.diff.split("\n").map((line, i) => <div key={i} className={line.startsWith("+") ? "text-ok" : line.startsWith("-") ? "text-bad" : "text-dim"}>{line || " "}</div>) : "No changes to this file in this turn."}</pre> : content.text === null ? <p className="p-4 text-mute">This file did not exist at this save point.</p> : null}
    <div ref={host} className={diff || !content || content.text === null || content.error ? "hidden" : "min-h-0 flex-1 overflow-hidden [&>.cm-editor]:h-full"} />
  </div>;
}
