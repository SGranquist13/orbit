import { useEffect, useState } from "react";
import { api, goalApi, type Goal } from "../lib/ipc";
import { useApp } from "../stores/app";

export function GoalFields({ checks, setChecks, turns, setTurns, minutes, setMinutes, repoId, testFirst, setTestFirst }: { checks: string; setChecks: (v: string) => void; turns: number; setTurns: (v: number) => void; minutes: number; setMinutes: (v: number) => void; repoId: string; testFirst: boolean; setTestFirst: (v: boolean) => void }) {
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setPlaceholder(null);
    if (!repoId) return;
    api.getCheckCommand(repoId).then(info => {
      if (live) setPlaceholder(info.override ?? info.detected);
    }, e => {
      if (live) useApp.getState().setError("Couldn’t detect repository checks. Enter the check commands manually. " + String(e));
    });
    return () => { live = false; };
  }, [repoId]);
  const input = "rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 py-1 text-[12px] text-fg focus:outline-none";
  return <div className="flex flex-wrap items-end gap-2 border-t border-line px-3 py-2 text-[12px] text-mute">
    <label className="min-w-[180px] flex-1">Acceptance checks (one per line)<textarea value={checks} onChange={e => setChecks(e.target.value)} placeholder={`${placeholder || "Repo checks"} (empty = repo checks)`} rows={2} className={`${input} block w-full resize-y`} /></label>
    <label className="flex items-center gap-1.5 self-center text-dim"><input type="checkbox" checked={testFirst} onChange={e => setTestFirst(e.target.checked)} />Test first</label>
    <label>Max turns<input type="number" min={1} value={turns} onChange={e => setTurns(Number(e.target.value))} className={`${input} block w-20 tabular-nums`} /></label>
    <label>Time limit (minutes)<input type="number" min={1} value={minutes} onChange={e => setMinutes(Number(e.target.value))} className={`${input} block w-24 tabular-nums`} /></label>
  </div>;
}
export const goalChecks = (text: string) => text.split("\n").map(x => x.trim()).filter(Boolean);

const collapsedGoals: Record<string, boolean> = {};

export function GoalCard({ wsId }: { wsId: string }) {
  const goal = useApp(s => s.goals[wsId]);
  const [compact, setCollapsed] = useState(() => collapsedGoals[wsId] ?? true);
  const collapsed = compact && goal?.status !== "blocked";
  const toggleCollapsed = () => setCollapsed(value => (collapsedGoals[wsId] = !value));
  const [expanded, setExpanded] = useState(false);
  const [answer, setAnswer] = useState("");
  const [replying, setReplying] = useState(false);
  if (!goal) return null;
  const tone = goal.status === "running" ? "bg-run" : goal.status === "done" ? "bg-ok" : ["stuck", "failed"].includes(goal.status) ? "bg-bad" : "bg-warn";
  const act = (fn: () => Promise<Goal>) => void fn().catch(e => useApp.getState().setError(String(e)));
  const more = goal.reason?.includes("minutes") ? "+30 minutes" : "+5 turns";
  const reply = async () => { if (!answer.trim() || replying) return; setReplying(true); try { await api.sendMessage(wsId, answer.trim()); setAnswer(""); await goalApi.resume(goal.id); } catch (e) { useApp.getState().setError(String(e)); } finally { setReplying(false); } };
  const button = "rounded-[3px] border-[1.5px] border-line-strong px-2 py-1 text-[12px] text-dim hover:bg-hover";
  return <div className="relative overflow-hidden border-b-[1.5px] border-line px-4 py-2 text-[12px]">
    {goal.status === "running" && <span className="dither-sweep bg-run opacity-20" />}
    <div className="relative flex items-center gap-2">
      <span className={`size-2 shrink-0 rounded-full ${tone}`} />
      <span className="capitalize text-dim">{goal.status}</span>
      <button title={goal.objective} className="min-w-0 flex-1 truncate text-left" disabled={goal.status === "blocked"} aria-expanded={!collapsed} onClick={toggleCollapsed}>{collapsed ? goal.objective : "Goal"}</button>
      {collapsed && goal.status === "running" && <button className={button} onClick={() => act(() => goalApi.pause(goal.id))}>Pause</button>}
      {collapsed && ["paused", "stuck"].includes(goal.status) && <button className={button} onClick={() => act(() => goalApi.resume(goal.id))}>Resume</button>}
      {collapsed && goal.status === "budget" && <button className={button} onClick={() => act(() => goalApi.resume(goal.id, 5))}>{more}</button>}
      {goal.status !== "blocked" && <button className="text-mute hover:text-fg" aria-expanded={!collapsed} onClick={toggleCollapsed}>{collapsed ? "Details" : "Collapse"}</button>}
    </div>
    {!collapsed && <div className="relative mt-2 space-y-2"><button className={`block text-left text-fg ${expanded ? "" : "line-clamp-2"}`} onClick={() => setExpanded(!expanded)}>{goal.objective}</button><div className="tabular-nums text-mute">Turn {goal.turnsUsed} of {goal.maxTurns} {"\u00b7"} {Math.round(goal.tokensUsed / 1000)}k tokens {"\u00b7"} {Math.max(0, Math.floor(((goal.status === "running" ? Date.now() : goal.updatedAt) - goal.startedAt) / 60000))} min</div>
      <div className="flex flex-wrap gap-3 text-dim"><span>{goal.phase === "test" ? "Writing a failing test" : "Implementing"}</span>{goal.redSha && <span className="text-ok"><span aria-hidden="true">{"\u2713"}</span> Test failed first</span>}</div>
      {goal.lastCheck?.map((check, i) => <div key={i} className="text-dim"><span className={`mr-2 inline-block size-1.5 rounded-full ${check.ok ? "bg-ok" : "bg-bad"}`} />{check.command}{!check.ok && check.tail && <details className="ml-4"><summary className="cursor-pointer text-mute">Output</summary><pre className="whitespace-pre-wrap font-mono text-[11px]">{check.tail}</pre></details>}</div>)}
      {goal.status === "blocked" && <div><p className="text-dim">{goal.reason}</p><div className="mt-1 flex gap-2"><input value={answer} onChange={e => setAnswer(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void reply(); }} placeholder="Reply to the agent" className="min-w-0 flex-1 rounded-[3px] border-[1.5px] border-line-strong bg-bg px-2 py-1" /><button className={button} disabled={replying || !answer.trim()} onClick={() => void reply()}>Reply and resume</button></div></div>}
      <div className="flex gap-2">{goal.status === "running" && <button className={button} onClick={() => act(() => goalApi.pause(goal.id))}>Pause</button>}{["paused", "stuck"].includes(goal.status) && <button className={button} onClick={() => act(() => goalApi.resume(goal.id))}>Resume</button>}{goal.status === "budget" && <button className={button} onClick={() => act(() => goalApi.resume(goal.id, 5))}>{more}</button>}{!["done", "failed", "stopped"].includes(goal.status) && <button className={button} onClick={() => act(() => goalApi.stop(goal.id))}>Stop</button>}</div>
    </div>}
  </div>;
}
