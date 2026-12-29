// The lower edge of the box while the agent works: its current step and how long this turn has run.
import { useEffect, useState } from "react";
import { BrainCircuit, LoaderCircle } from "lucide-react";
import { fold, formatDuration } from "../../lib/transcript";
import { useApp } from "../../stores/app";

export function WorkingTray({ wsId }: { wsId: string }) {
  const live = useApp((s) => !!s.live[wsId]);
  const events = useApp((s) => s.transcripts[wsId]);
  const started = events?.findLast((e) => e.event.type === "userMessage")?.ts;
  const latest = fold(events?.slice(-40) ?? []).at(-1);
  const step = live ? "Writing a reply" : latest?.kind === "tools" ? latest.calls.at(-1)?.name ?? "Working" : "Thinking";
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return (
    <div data-working className="flex items-center gap-2 px-3 pb-1 pt-2 text-[12.5px] text-dim">
      <BrainCircuit className="size-3.5 shrink-0" />
      <span role="status" className="min-w-0 truncate">{step}</span>
      {started && <span className="shrink-0 tabular-nums text-mute">{formatDuration(Math.max(0, now - started))}</span>}
      <LoaderCircle aria-hidden className="ml-auto size-4 shrink-0 animate-spin" />
    </div>
  );
}
