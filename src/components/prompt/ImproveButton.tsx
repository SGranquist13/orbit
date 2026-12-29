// The wand: one utility-model rewrite of the draft, with Undo. It never sends anything.
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Undo2, WandSparkles } from "lucide-react";
import { api } from "../../lib/ipc";
import { errorDetail } from "../../lib/actionErrors";
import { isAuthFailure } from "../../lib/signin";
import { useApp } from "../../stores/app";
import { RoundIcon } from "./HeaderChip";

export function useImprove(repoId: string, draftKey: string, text: string, setText: (text: string) => void) {
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState("");
  // What the box holds now, so a late answer never lands on other words or another chat.
  const now = useRef({ draftKey, text });
  now.current = { draftKey, text };
  const request = useRef(0);
  useEffect(() => { request.current++; setPending(false); setDone(null); setError(""); }, [draftKey]);
  useEffect(() => setError(""), [text]);

  // Commands are Orbit's to read, not prose to rewrite.
  const usable = !!text.trim() && !/^[/#]/.test(text) && !!repoId;
  const run = async () => {
    if (!usable || pending) return;
    const sent = { draftKey, text };
    const mine = ++request.current;
    setPending(true);
    setDone(null);
    setError("");
    try {
      const better = await api.improvePrompt(repoId, text);
      if (mine === request.current && now.current.draftKey === sent.draftKey && now.current.text === sent.text) {
        setText(better);
        setDone({ before: sent.text, after: better });
      }
    } catch (e) {
      if (mine === request.current) setError(errorDetail(e));
    } finally {
      if (mine === request.current) setPending(false);
    }
  };
  const undo = done && done.after === text ? () => { setText(done.before); setDone(null); } : undefined;
  return { pending, error, usable, run, undo };
}

export function ImproveButton({ improve }: { improve: ReturnType<typeof useImprove> }) {
  return (
    <>
      {improve.undo && (
        <button type="button" onClick={improve.undo} className="flex h-7 items-center gap-1 rounded-full border border-line-strong bg-raised px-2 text-[12px] font-medium text-fg hover:bg-hover">
          <Undo2 className="size-3" /> Undo
        </button>
      )}
      <RoundIcon data-improve label="Improve this draft (uses a small model call)" disabled={!improve.usable || improve.pending} aria-busy={improve.pending} onClick={() => void improve.run()}>
        {improve.pending ? <LoaderCircle className="size-4 animate-spin" /> : <WandSparkles className="size-4" />}
      </RoundIcon>
    </>
  );
}

export function ImproveError({ error }: { error: string }) {
  if (!error) return null;
  return (
    <p role="alert" className="selectable flex flex-wrap items-center gap-2 px-4 pt-2 text-[12px] font-medium text-bad">
      <span className="min-w-0 [overflow-wrap:anywhere]">Couldn’t improve the draft. {error}</span>
      {isAuthFailure(error) && <button type="button" className="underline" onClick={() => useApp.getState().openSettingsAt("agents")}>Sign in</button>}
    </p>
  );
}
