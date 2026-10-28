import { create } from "zustand";
import { useEffect, useRef, useState } from "react";
import { insightsApi, type PostmortemResult } from "../lib/insights/api";
import { Button } from "./ui";
const usePostmortem = create<{ id: string | null }>(() => ({ id: null }));
export const openPostmortem = (id: string) => usePostmortem.setState({ id });
export function Postmortem() {
  const id = usePostmortem(s => s.id);
  return id ? <PostmortemDialog key={id} id={id} /> : null;
}
function PostmortemDialog({ id }: { id: string }) {
  const [result, setResult] = useState<PostmortemResult | null>(null), [busy, setBusy] = useState(true), [error, setError] = useState("");
  const [saved, setSaved] = useState<number[]>([]), [saving, setSaving] = useState<number | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  const request = useRef<Promise<PostmortemResult | null> | null>(null);
  useEffect(() => { ref.current?.showModal(); let live = true; request.current ??= insightsApi.postmortem(id); request.current.then(r => { if (live) { setResult(r); if (!r) setError("Postmortems are off. Enable the Postmortem task in Settings > Models."); } }).catch(e => { if (live) setError(String(e)); }).finally(() => { if (live) setBusy(false); }); return () => { live = false; }; }, [id]);
  return <dialog ref={ref} aria-label="Run postmortem" onCancel={() => usePostmortem.setState({ id: null })} className="m-auto max-h-[85vh] w-[640px] max-w-[95vw] overflow-y-auto rounded-[6px] border-[1.5px] border-line-strong bg-panel p-5 text-fg shadow-hard backdrop:bg-overlay">
    <div className="space-y-4 text-[13px]"><h2 className="text-[16px] font-medium">Why did this run go wrong?</h2><p className="text-[12px] text-mute">Uses the first request, turn summaries and failure evidence. Lessons enter repo memory only when you save them.</p>
    {busy && <p role="status">Reviewing the run...</p>}{error && <p role="alert" className="text-bad">{error}</p>}
    {result && <><p className="whitespace-pre-wrap">{result.summary}</p><h3 className="font-medium">Likely causes</h3><ul className="list-disc space-y-2 pl-5">{result.causes.map((c, i) => <li key={i}>{c}</li>)}</ul><h3 className="font-medium">Next time</h3>{result.next_time.map((text, i) => <div key={i} className="space-y-2 border-t border-line pt-3"><p>{text}</p><Button variant="outline" disabled={saved.includes(i) || saving === i} onClick={async () => { setSaving(i); try { await insightsApi.saveLesson(id, i); setSaved(v => [...v, i]); } catch (e) { setError(String(e)); } finally { setSaving(null); } }}>{saved.includes(i) ? "Saved to repo memory" : saving === i ? "Saving..." : "Save to repo memory"}</Button></div>)}</>}
    <div className="flex justify-end"><Button autoFocus onClick={() => usePostmortem.setState({ id: null })}>Close</Button></div></div>
  </dialog>;
}
