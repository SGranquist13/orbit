import { createPortal } from "react-dom";
import { create } from "zustand";
import { useEffect, useRef, useState } from "react";
import { insightsApi, type PostmortemResult } from "../lib/insights/api";
import { Button, Dialog, ErrorState, Skeleton } from "./ui";

const usePostmortem = create<{ id: string | null }>(() => ({ id: null }));
export const openPostmortem = (id: string) => usePostmortem.setState({ id });
const close = () => usePostmortem.setState({ id: null });

export function Postmortem() {
  const id = usePostmortem((s) => s.id);
  return id ? <PostmortemDialog key={id} id={id} /> : null;
}

function PostmortemDialog({ id }: { id: string }) {
  const [result, setResult] = useState<PostmortemResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<number[]>([]);
  const [saving, setSaving] = useState<number | null>(null);
  // Strict Mode replays the effect. Reuse its pending request for this run.
  const request = useRef<Promise<PostmortemResult | null> | null>(null);
  useEffect(() => {
    let live = true;
    request.current ??= insightsApi.postmortem(id);
    request.current.then((report) => {
      if (!live) return;
      setResult(report);
      if (!report) setError("Postmortems are off. Enable Postmortem in Settings under Models.");
    }).catch((e) => {
      if (live) setError(`Couldn’t review this run. Check your model in Settings, then reopen the report. ${e}`);
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [id]);

  async function saveLesson(index: number) {
    if (saving !== null || saved.includes(index)) return;
    setError("");
    setSaving(index);
    try {
      await insightsApi.saveLesson(id, index);
      setSaved((previous) => [...previous, index]);
    } catch (e) {
      setError(`Couldn’t save to project memory. Check project access and try again. ${e}`);
    } finally {
      setSaving(null);
    }
  }

  return createPortal(
    <Dialog aria-label="Run postmortem" onDismiss={close} className="fixed inset-0 z-[70] grid place-items-center bg-overlay">
      <article className="flex max-h-[88vh] w-[min(620px,92vw)] flex-col rounded-md border border-line-strong bg-raised text-[13px] shadow-pop">
        <h2 className="border-b border-line px-5 py-3 text-[15px] font-semibold">Why did this run go wrong?</h2>
        <div className="min-h-0 space-y-3 overflow-y-auto p-5 [overflow-wrap:anywhere]">
          <p className="text-[12px] text-mute">Based on the request, turn summaries and failure details. Only lessons you save enter project memory.</p>
          {busy && <Skeleton label="Reviewing the run" />}
          {result && <>
            <p className="whitespace-pre-wrap">{result.summary}</p>
            {!!result.causes.length && <>
              <h3 className="font-medium">Likely causes</h3>
              <ul className="list-disc space-y-1 pl-5 text-dim">
                {result.causes.map((cause, i) => <li key={i}>{cause}</li>)}
              </ul>
            </>}
            {!!result.next_time.length && <h3 className="font-medium">Next time</h3>}
            {result.next_time.map((text, i) => (
              <div key={i} className="space-y-1 border-t border-line pt-3">
                <p>{text}</p>
                <Button disabled={saved.includes(i) || saving !== null} onClick={() => void saveLesson(i)}>
                  {saved.includes(i) ? "Saved to repo memory" : saving === i ? "Saving…" : "Save to repo memory"}
                </Button>
              </div>
            ))}
          </>}
        </div>
        {error && <ErrorState>{error}</ErrorState>}
        <div className="flex justify-end border-t border-line px-5 py-3">
          <Button autoFocus variant="primary" onClick={close}>Close</Button>
        </div>
      </article>
    </Dialog>, document.body,
  );
}
