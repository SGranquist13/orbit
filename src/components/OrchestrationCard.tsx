import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { orchestratorApi, type OrchestrationPart, type OrchestrationView } from "../lib/ipc";
import { defaultModelFor, modelLabelFor, modelsFor } from "../lib/settings";
import { timeAgo } from "../lib/attention";
import { useApp } from "../stores/app";
import { AgentIcon, Button, WorkingMark, agentLabel, cn } from "./ui";

const foldedKey = (id: string) => `orbit.splitFolded.${id}`;
const readFolded = (id: string) => { try { return localStorage.getItem(foldedKey(id)) === "1"; } catch { return false; } };

const partWords: Record<OrchestrationPart["status"], string> = { waiting: "Waiting", running: "Working", review: "Ready to review", reviewing: "Being reviewed", merging: "Merging", merged: "Done", failed: "Failed", cancelled: "Cancelled" };
const splitWords: Record<OrchestrationView["status"], string> = { planning: "Planning the parts", proposed: "Ready to start", paused: "Paused", running: "Working", merging: "Merging", done: "Done", failed: "Failed", cancelled: "Cancelled" };

export function OrchestrationCard({ wsId }: { wsId: string }) {
  const o = useApp(s => Object.values(s.orchestrations).find(x => x.leadWorkspaceId === wsId));
  return o ? <SplitCard key={o.id} o={o} /> : null;
}

function SplitCard({ o }: { o: OrchestrationView }) {
  const settings = useApp(s => s.settings);
  const lists = useApp(s => s.agentModels);
  const goals = useApp(s => s.goals);
  const workspaces = useApp(s => s.workspaces);
  const summaries = useApp(s => s.summaries);
  const [folded, setFolded] = useState(() => readFolded(o.id));
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const fold = () => {
    setFolded(!folded);
    try { localStorage.setItem(foldedKey(o.id), folded ? "0" : "1"); } catch { /* it just opens unfolded next time */ }
  };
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
  const working = !paused && (o.status === "running" || o.status === "merging" || o.status === "planning");
  const select = "h-8 min-w-0 rounded-lg border border-line bg-bg px-2 text-[13px] text-fg";
  const quiet = "bg-hover text-fg hover:bg-line";
  const name = (i: number) => o.parts.find(p => p.idx === i)?.title ?? `part ${i + 1}`;

  const state = (p: OrchestrationPart, interrupted: boolean) => {
    if (interrupted) return "Interrupted";
    if (p.status === "waiting" && p.dependsOn.length) {
      const left = p.dependsOn.filter(i => o.parts.find(x => x.idx === i)?.status !== "merged");
      if (left.length === 1) return `Waits for ${name(left[0])}`;
      if (left.length > 1) return `Waits for ${left.length} parts`;
    }
    if (p.status === "running") {
      const started = p.workspaceId ? summaries[p.workspaceId]?.turnStartedAt : null;
      return started && timeAgo(started) !== "now" ? timeAgo(started) : partWords.running;
    }
    return partWords[p.status];
  };

  return <div data-orchestration-card={o.status} className="rounded-2xl bg-panel p-2 text-[13px] [overflow-wrap:anywhere]">
    <button className="flex w-full items-center gap-2 rounded-[10px] px-2 py-2 text-left" aria-expanded={!folded} onClick={fold}>
      <span className="text-[14px] font-medium">{merged} of {o.parts.length} parts done</span>
      <span className="ml-auto text-mute">{o.status === "running" ? "" : splitWords[o.status]}</span>
      {folded && working && <WorkingMark size={15} />}
      <ChevronDown className={cn("size-4 shrink-0 text-mute transition-transform", !folded && "rotate-180")} />
    </button>
    {!folded && <>
      {o.summary && proposed && <p className="px-2 pb-2 text-dim">{o.summary}</p>}
      {o.error && <p role="status" className={cn("px-2 pb-2", paused ? "text-fg" : "text-bad")}>{o.error}</p>}
      {o.parts.map(p => {
        const goal = p.workspaceId ? goals[p.workspaceId] : undefined;
        const reviewer = workspaces.find(w => w.id === p.reviewerWorkspaceId);
        const interrupted = paused && ["running", "reviewing", "merging"].includes(p.status);
        // A proposed part is there to be adjusted, so it starts open.
        const open = opened[p.id] ?? proposed;
        const dot = interrupted ? "bg-fg" : p.status === "merged" || p.status === "review" ? "bg-ok" : p.status === "failed" ? "bg-bad" : "bg-line-strong";
        const mayOpen = p.workspaceId && workspaces.some(w => w.id === p.workspaceId);
        return <div key={p.id} title={p.reason ?? undefined}>
          <button className="flex min-h-11 w-full items-center gap-2.5 rounded-[10px] px-2 text-left text-[14px] hover:bg-hover" aria-expanded={open} onClick={() => setOpened({ ...opened, [p.id]: !open })}>
            {!paused && (p.status === "running" || p.status === "reviewing" || p.status === "merging") ? <WorkingMark /> : <span className={cn("mx-[3px] size-2 shrink-0 rounded-full", dot)} />}
            <span className="min-w-0 flex-1 truncate">{p.title}</span>
            <span className="max-w-[45%] shrink-0 truncate text-[13px] text-mute">{state(p, interrupted)}</span>
            <ChevronRight className={cn("size-4 shrink-0 text-mute transition-transform", open && "rotate-90")} />
          </button>
          {open && <div className="space-y-2 px-2 pb-3 pl-[30px] pt-1 text-mute">
            {p.status === "failed" && p.reason && <p className="text-bad">{p.reason}</p>}
            {!proposed && <p className="flex items-center gap-1.5"><AgentIcon agent={p.agent} className="size-3.5" />{agentLabel[p.agent]}{p.model && ` · ${modelLabelFor(p.agent, p.model, lists) || p.model}`}</p>}
            {p.dependsOn.length > 0 && <p>After {p.dependsOn.map(name).join(" and ")}</p>}
            {p.files.length > 0 && <p className="font-mono text-[12px]">{p.files.join(", ")}</p>}
            {goal && <p>Turn {goal.turnsUsed} of {goal.maxTurns}</p>}
            {p.reviewVerdict && <p>Reviewed by {reviewer ? agentLabel[reviewer.agent] : (settings?.orchestratorAgents === "both" ? (p.agent === "claude" ? "Codex" : "Claude") : agentLabel[p.agent])}: {p.reviewVerdict === "ok" ? "approved" : p.reviewVerdict === "changes" ? `${p.reviewFindings.length} findings sent back` : "inconclusive"}</p>}
            {proposed ? <div className="flex flex-wrap items-center gap-2">
              <select aria-label={`Agent for part ${p.idx + 1}`} className={select} value={p.agent} disabled={busy} onChange={e => { const agent = e.target.value as "claude" | "codex"; void edit(o.parts.map(x => x.id === p.id ? { ...x, agent, model: defaultModelFor(agent, settings) } : x)); }}><option value="claude">Claude</option><option value="codex">Codex</option></select>
              <select aria-label={`Model for part ${p.idx + 1}`} className={select} value={p.model ?? ""} disabled={busy} onChange={e => void edit(o.parts.map(x => x.id === p.id ? { ...x, model: e.target.value || null } : x))}>{[...new Set([...modelsFor(p.agent, settings, lists), p.model ?? ""])].map(m => <option key={m} value={m}>{modelLabelFor(p.agent, m, lists) || "Default"}</option>)}</select>
              <Button disabled={busy || o.parts.length <= 1} onClick={() => void edit(o.parts.filter(x => x.id !== p.id).map(x => ({ ...x, dependsOn: x.dependsOn.filter(i => i !== p.idx).map(i => i > p.idx ? i - 1 : i) })))}>Remove</Button>
            </div> : <div className="flex gap-2">
              {mayOpen && <Button className={quiet} onClick={() => useApp.getState().select(p.workspaceId!)}>Open</Button>}
              {p.status === "failed" && o.status === "running" && <Button className={quiet} disabled={busy} onClick={() => void act(() => orchestratorApi.retryPart(o.id, p.idx))}>Retry</Button>}
            </div>}
          </div>}
        </div>;
      })}
      {o.overlaps.length > 0 && <p className="px-2 py-1 text-fg">Parts that touch the same file: {o.overlaps.map(([a, b, file]) => `${name(a)} and ${name(b)} (${file})`).join("; ")}</p>}
      {(proposed || paused || o.status === "running") && (
        <div className="flex items-center justify-end gap-2 px-1 pt-1">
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
