import { useState } from "react";
import { orchestratorApi, type OrchestrationPart, type OrchestrationView } from "../lib/ipc";
import { defaultModelFor, modelLabelFor, modelsFor } from "../lib/settings";
import { useApp } from "../stores/app";
import { AgentIcon, Button } from "./ui";

export function OrchestrationCard({ wsId }: { wsId: string }) {
  const o = useApp(s => Object.values(s.orchestrations).find(x => x.leadWorkspaceId === wsId));
  const settings = useApp(s => s.settings);
  const lists = useApp(s => s.agentModels);
  const goals = useApp(s => s.goals);
  const workspaces = useApp(s => s.workspaces);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!o) return null;
  const act = async (fn: () => Promise<OrchestrationView>) => {
    if (busy) return;
    setBusy(true);
    try { useApp.getState().upsertOrchestration(await fn()); }
    catch (e) { useApp.getState().setError(String(e)); }
    finally { setBusy(false); }
  };
  const edit = (parts: OrchestrationPart[]) => act(() => orchestratorApi.edit(o.id, parts.map(p => ({ title: p.title, brief: p.brief, agent: p.agent, model: p.model, dependsOn: p.dependsOn, files: p.files, checks: p.checks, why: p.reason ?? undefined }))));
  const proposed = o.status === "proposed";
  const paused = o.status === "paused";
  const merged = o.parts.filter(p => p.status === "merged").length;
  const button = "rounded-[3px] border-[1.5px] border-line-strong px-2 py-1 text-[12px] text-dim hover:bg-hover disabled:opacity-50";
  const select = "rounded-[3px] border-[1.5px] border-line-strong bg-bg px-1 py-0.5 text-[12px] text-fg";
  return <div data-orchestration-card={o.status} className="flex max-h-[40vh] shrink-0 flex-col border-b border-line px-4 py-2 text-[12px] [overflow-wrap:anywhere]">
    <div className="flex items-center gap-2"><span className="font-medium">Split into parts</span><span className="text-mute capitalize">{o.status}</span><span className="min-w-0 flex-1 truncate text-dim">{collapsed ? o.summary : `${merged} of ${o.parts.length} merged`}</span><button onClick={() => setCollapsed(!collapsed)} className="text-mute hover:text-fg">{collapsed ? "Expand" : "Collapse"}</button></div>
    {!collapsed && <>
      <div className="mt-2 min-h-0 space-y-2 overflow-y-auto pr-1"><p className="text-dim">{o.summary}</p>{o.error && <p role="status" className={paused ? "text-warn" : "text-bad"}>{o.error}</p>}
      {o.parts.map(p => { const goal = p.workspaceId ? goals[p.workspaceId] : undefined; const reviewer = workspaces.find(w => w.id === p.reviewerWorkspaceId); const interrupted = paused && ["running", "reviewing", "merging"].includes(p.status); const tone = interrupted ? "bg-warn" : p.status === "running" ? "bg-run" : p.status === "merged" ? "bg-merged" : p.status === "failed" ? "bg-bad" : ["review", "reviewing"].includes(p.status) ? "bg-info" : "bg-line-strong"; return <div key={p.id} className="relative overflow-hidden rounded-[4px] border-[1.5px] border-line px-2 py-1.5" title={p.reason ?? undefined}>
        {!paused && p.status === "running" && <span className="dither-sweep bg-run opacity-20" />}
        <div className="relative flex flex-wrap items-center gap-2"><span className={`size-2 rounded-full ${tone}`} /><span className="tabular-nums text-mute">#{p.idx + 1}</span><span className="min-w-0 flex-1 text-fg">{p.title}</span><AgentIcon agent={p.agent} className="size-3" />
          {proposed ? <><select aria-label={`Agent for part ${p.idx + 1}`} className={select} value={p.agent} disabled={busy} onChange={e => { const agent = e.target.value as "claude" | "codex"; void edit(o.parts.map(x => x.id === p.id ? { ...x, agent, model: defaultModelFor(agent, settings) } : x)); }}><option value="claude">Claude</option><option value="codex">Codex</option></select><select aria-label={`Model for part ${p.idx + 1}`} className={select} value={p.model ?? ""} disabled={busy} onChange={e => void edit(o.parts.map(x => x.id === p.id ? { ...x, model: e.target.value || null } : x))}>{[...new Set([...modelsFor(p.agent, settings, lists), p.model ?? ""])].map(m => <option key={m} value={m}>{modelLabelFor(p.agent, m, lists) || "Default"}</option>)}</select><button disabled={busy || o.parts.length <= 1} onClick={() => void edit(o.parts.filter(x => x.id !== p.id).map(x => ({ ...x, dependsOn: x.dependsOn.filter(i => i !== p.idx).map(i => i > p.idx ? i - 1 : i) })))} className="text-mute hover:text-bad">Remove</button></> : <><span className="text-mute">{p.agent === "claude" ? "Claude" : "Codex"} {p.model}</span><span className="capitalize text-mute">{interrupted ? "Interrupted" : p.status}</span>{p.workspaceId && workspaces.some(w => w.id === p.workspaceId) && <button className={button} onClick={() => useApp.getState().select(p.workspaceId!)}>Open</button>}{p.status === "failed" && o.status === "running" && <button disabled={busy} className={button} onClick={() => void act(() => orchestratorApi.retryPart(o.id, p.idx))}>Retry</button>}</>}
        </div>
        {p.status === "failed" && p.reason && <p className="mt-1 text-bad">{p.reason}</p>}
        <div className="relative mt-1 flex flex-wrap gap-x-3 text-mute">{p.dependsOn.length > 0 && <span>after {p.dependsOn.map(i => `#${i + 1}`).join(", ")}</span>}{p.files.length > 0 && <span className="font-mono">{p.files.join(", ")}</span>}{goal && <span>Turn {goal.turnsUsed} of {goal.maxTurns}</span>}{p.reviewVerdict && <span>Reviewed by {reviewer ? (reviewer.agent === "claude" ? "Claude" : "Codex") : (settings?.orchestratorAgents === "both" ? (p.agent === "claude" ? "Codex" : "Claude") : (p.agent === "claude" ? "Claude" : "Codex"))}: {p.reviewVerdict === "ok" ? "approved" : p.reviewVerdict === "changes" ? `${p.reviewFindings.length} findings sent back` : "inconclusive"}</span>}</div>
      </div>; })}
      {o.overlaps.length > 0 && <div className="text-warn">Overlapping parts: {o.overlaps.map(([a,b,file]) => `#${a + 1} and #${b + 1}: ${file}`).join("; ")}</div>}
      </div>
      {(proposed || paused || o.status === "running") && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line pt-2">
          <Button disabled={busy} onClick={() => void act(() => orchestratorApi.cancel(o.id))}>
            {proposed ? "Cancel" : "Cancel split"}
          </Button>
          {(paused || proposed) && <Button variant="primary" disabled={busy} onClick={() => void act(() => orchestratorApi.start(o.id))}>
            {paused ? "Resume split" : "Start"}
          </Button>}
        </div>
      )}
    </>}
  </div>;
}
