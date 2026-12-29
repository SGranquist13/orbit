// The card at the end of the transcript while the agent works: what it is doing now, and for how long.
import { useEffect, useState } from "react";
import { activity } from "../lib/chatText";
import { fold, formatDuration } from "../lib/transcript";
import { useApp } from "../stores/app";
import { WorkingMark } from "./ui";

export function LiveCard({ wsId }: { wsId: string }) {
  const replying = useApp((s) => !!s.live[wsId]);
  const events = useApp((s) => s.transcripts[wsId]);
  const plan = useApp((s) => s.plans[wsId]);
  const turnStarted = useApp((s) => s.summaries[wsId]?.turnStartedAt);
  const started = turnStarted ?? events?.findLast((e) => e.event.type === "userMessage")?.ts;
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  // Only the agent's own plan gives a step; nothing is guessed.
  const step = plan?.items.findIndex((i) => i.status === "inProgress") ?? -1;
  return (
    <div data-working className="flex items-center gap-3.5 rounded-2xl bg-panel p-4">
      <WorkingMark size={34} />
      <div className="min-w-0 flex-1">
        <div role="status" className="truncate text-[14px] font-medium">{activity(fold(events?.slice(-40) ?? []), replying)}</div>
        {plan && step >= 0 && <div className="mt-0.5 truncate text-[13px] text-mute" title={plan.items[step].text}>Step {step + 1} of {plan.items.length}: {plan.items[step].text}</div>}
      </div>
      {started && <span className="shrink-0 text-[13px] tabular-nums text-mute">{formatDuration(Math.max(0, now - started))}</span>}
    </div>
  );
}
