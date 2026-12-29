import { useEffect, useState } from "react";
import { Target } from "lucide-react";
import { api, goalApi, type Goal } from "../lib/ipc";
import { formatMinutes, goalSentence } from "../lib/goalText";
import { useApp } from "../stores/app";
import { Button, Popover, cn } from "./ui";

/** The repo's own check command, said when a goal names none. */
function useRepoCheck(repoId: string) {
  const [check, setCheck] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setCheck(null);
    if (!repoId) return;
    api.getCheckCommand(repoId).then(info => {
      if (live) setCheck(info.override ?? info.detected);
    }, e => {
      if (live) useApp.getState().setError("Couldn’t detect repository checks. Enter the check commands manually. " + String(e));
    });
    return () => { live = false; };
  }, [repoId]);
  return check;
}

interface FieldProps { checks: string; setChecks: (v: string) => void; turns: number; setTurns: (v: number) => void; minutes: number; setMinutes: (v: number) => void; repoId: string; testFirst: boolean; setTestFirst: (v: boolean) => void; className?: string }

export function GoalFields({ checks, setChecks, turns, setTurns, minutes, setMinutes, repoId, testFirst, setTestFirst, className = "border-t border-line px-4 py-3" }: FieldProps) {
  const placeholder = useRepoCheck(repoId);
  const input = "rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[13px] text-fg focus:border-line-strong focus:outline-none";
  return <div className={cn("grid grid-cols-2 gap-3 text-[13px] text-mute", className)}>
    <label className="col-span-2">Acceptance checks (one per line)<textarea value={checks} onChange={e => setChecks(e.target.value)} placeholder={`${placeholder || "Repo checks"} (empty = repo checks)`} rows={2} className={`${input} mt-1 block w-full resize-y font-mono text-[12px]`} /></label>
    <label>Max turns<input type="number" min={1} value={turns} onChange={e => setTurns(Number(e.target.value))} className={`${input} mt-1 block w-full tabular-nums`} /></label>
    <label>Time limit (minutes)<input type="number" min={1} value={minutes} onChange={e => setMinutes(Number(e.target.value))} className={`${input} mt-1 block w-full tabular-nums`} /></label>
    <label className="col-span-2 flex items-center gap-2 text-dim"><input type="checkbox" checked={testFirst} onChange={e => setTestFirst(e.target.checked)} />Test first: write a failing test before the change</label>
  </div>;
}
export const goalChecks = (text: string) => text.split("\n").map(x => x.trim()).filter(Boolean);

const strip = "rounded-[14px] bg-panel px-4 py-2.5 text-[13px]";

/** A goal about to start, as one sentence above the prompt box. "Change" opens the fields. */
export function GoalDraft(props: FieldProps) {
  const [open, setOpen] = useState(false);
  const repoCheck = useRepoCheck(props.repoId);
  const named = goalChecks(props.checks);
  const s = goalSentence(named.length ? named : repoCheck ? [repoCheck] : [], props.turns, props.minutes);
  return <div data-goal-draft className={cn(strip, "relative mb-3 flex items-center gap-2.5")}>
    <Target className="size-4 shrink-0 text-dim" />
    <span className="min-w-0 flex-1">{s.before}{s.check && <b className="font-medium [overflow-wrap:anywhere]">{s.check}</b>}{s.after}{props.testFirst && ", writing a failing test first"}</span>
    <Button aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>Change</Button>
    {open && <>
      <div className="fixed inset-0 z-20" onMouseDown={() => setOpen(false)} />
      <Popover role="dialog" aria-label="Goal settings" onDismiss={() => setOpen(false)} className="absolute bottom-full right-0 z-30 mb-2 max-h-[55vh] w-[380px] max-w-full overflow-y-auto rounded-[14px] bg-raised p-4 shadow-pop">
        <GoalFields {...props} className="" />
      </Popover>
    </>}
  </div>;
}

/** A goal that exists, in the same strip. */
export function GoalCard({ wsId }: { wsId: string }) {
  const goal = useApp(s => s.goals[wsId]);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const [replying, setReplying] = useState(false);
  if (!goal) return null;
  const expanded = open || goal.status === "blocked";
  const act = (fn: () => Promise<Goal>) => void fn().catch(e => useApp.getState().setError(String(e)));
  const more = goal.reason?.includes("minutes") ? "+30 minutes" : "+5 turns";
  const reply = async () => { if (!answer.trim() || replying) return; setReplying(true); try { await api.sendMessage(wsId, answer.trim()); setAnswer(""); await goalApi.resume(goal.id); } catch (e) { useApp.getState().setError(String(e)); } finally { setReplying(false); } };
  const s = goalSentence(goal.checks, goal.maxTurns, goal.maxMinutes);
  const minutes = Math.max(0, Math.floor(((goal.status === "running" ? Date.now() : goal.updatedAt) - goal.startedAt) / 60000));
  const quiet = "bg-hover text-fg hover:bg-line";
  const tone = goal.status === "running" ? "text-run" : goal.status === "done" ? "text-ok" : ["stuck", "failed"].includes(goal.status) ? "text-bad" : "text-fg";
  return <div data-goal-strip={goal.status} className={cn(strip, "mb-3 max-h-[40vh] overflow-y-auto")}>
    <div className="flex flex-wrap items-center gap-2.5">
      <Target className={cn("size-4 shrink-0", tone)} />
      <span className={cn("shrink-0 font-medium capitalize", tone)}>{goal.status}</span>
      <button title={goal.objective} className="min-w-24 flex-1 truncate text-left" aria-expanded={expanded} onClick={() => setOpen(!open)}>{goal.objective}</button>
      <span className="shrink-0 tabular-nums text-mute">Turn {goal.turnsUsed} of {goal.maxTurns}</span>
      {goal.status === "running" && <Button onClick={() => act(() => goalApi.pause(goal.id))}>Pause</Button>}
      {["paused", "stuck"].includes(goal.status) && <Button className={quiet} onClick={() => act(() => goalApi.resume(goal.id))}>Resume</Button>}
      {goal.status === "budget" && <Button className={quiet} onClick={() => act(() => goalApi.resume(goal.id, 5))}>{more}</Button>}
      {goal.status !== "blocked" && <Button aria-expanded={expanded} onClick={() => setOpen(!open)}>{expanded ? "Hide" : "Details"}</Button>}
    </div>
    {expanded && <div className="mt-2 space-y-2 pl-[26px] text-dim">
      <p>{s.before}{s.check && <b className="font-medium">{s.check}</b>}{s.after}{goal.testFirst && ", writing a failing test first"}.</p>
      <p className="tabular-nums text-mute">{goal.phase === "test" ? "Writing a failing test" : "Making the change"} {"\u00b7"} {formatMinutes(minutes)} {"\u00b7"} {Math.round(goal.tokensUsed / 1000)}k tokens{goal.redSha && <span className="text-ok"> {"\u00b7"} Test failed first</span>}</p>
      {goal.lastCheck?.map((check, i) => <div key={i}><span className={cn("mr-2 inline-block size-1.5 rounded-full", check.ok ? "bg-ok" : "bg-bad")} /><code className="font-mono text-[12px]">{check.command}</code>{!check.ok && check.tail && <details className="ml-4"><summary className="cursor-pointer text-mute">Output</summary><pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[12px]">{check.tail}</pre></details>}</div>)}
      {goal.status === "blocked" ? <div><p>{goal.reason}</p><div className="mt-2 flex gap-2"><input value={answer} onChange={e => setAnswer(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void reply(); }} placeholder="Reply to the agent" className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-bg px-2.5 focus:border-line-strong focus:outline-none" /><Button variant="primary" disabled={replying || !answer.trim()} onClick={() => void reply()}>Reply and resume</Button></div></div> : goal.reason && goal.status !== "running" && <p className="text-mute">{goal.reason}</p>}
      {!["done", "failed", "stopped"].includes(goal.status) && <Button className={quiet} onClick={() => act(() => goalApi.stop(goal.id))}>Stop</Button>}
    </div>}
  </div>;
}
