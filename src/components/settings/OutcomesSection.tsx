import { useEffect, useState } from "react";
import { insightsApi, type OutcomesReport, type OutcomeMetrics } from "../../lib/insights/api";
import { templateApi, type AgentKind } from "../../lib/ipc";
import { formatCost, formatTokens } from "../../lib/transcript";
import { useApp } from "../../stores/app";
import { Button } from "../ui";
import { openPostmortem } from "../Postmortem";
import { byAxis, plainLabel } from "../../lib/plainLabel";
import { Segmented } from "./controls";
const pct = (n: number) => `${Math.round(n * 100)}%`;
function Cells({ m }: { m: OutcomeMetrics }) {
  return <><td>{m.runs}</td><td>{m.merged}</td><td>{pct(m.mergeRate)}</td><td>{m.merged ? m.medianTurns : "-"}</td><td>{m.merged ? formatTokens(Math.round(m.tokensPerMerge)) : "-"}</td><td>{m.merged ? formatCost(m.costPerMerge) : "-"}</td></>;
}
export function OutcomesSection() {
  const [days, setDays] = useState(7), [report, setReport] = useState<OutcomesReport | null>(null), [error, setError] = useState("");
  const [saved, setSaved] = useState<string[]>([]), [saving, setSaving] = useState<string | null>(null);
  const turns = useApp(s => Object.values(s.usage).reduce((n, u) => n + u.total.turns, 0));
  const prs = useApp(s => s.prs);
  const workspaces = useApp(s => s.workspaces);
  useEffect(() => { let live = true; setReport(null); setError(""); insightsApi.report(days).then(r => { if (live) setReport(r); }).catch(e => { if (live) setError(String(e)); }); return () => { live = false; }; }, [days, turns, prs, workspaces]);
  const agents = report?.groups.filter(g => g.label.startsWith("agent:")).map(g => ({ ...g, name: plainLabel(g.label).name })) ?? [];
  const max = Math.max(1, ...agents.map(g => g.metrics.merged));
  return <section data-outcomes className="space-y-5 text-[12px]">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <p className="max-w-[520px] text-mute">Turns, tokens and cost count up to the first merge. Open and abandoned runs count in the merge rate.</p>
      <Segmented label="Outcome period" value={String(days)} options={[7, 30, 90].map(n => ({ value: String(n), label: `${n} days` }))} onChange={v => setDays(Number(v))} />
    </header>
    {error && <p role="alert" className="text-bad">{error}</p>}
    {!report && !error && <p role="status" className="text-mute">Loading outcomes...</p>}
    {report && <>
      <div className="overflow-x-auto"><table className="w-full text-left tabular-nums [&_th]:pb-2 [&_th]:font-medium [&_td]:border-t [&_td]:border-line [&_td]:py-2 [&_td]:pr-4"><caption className="sr-only">Merge outcomes by agent, model, role and run mode</caption><thead><tr>{["", "Runs", "Merged", "Merge rate", "Median turns", "Tokens / merge", "Cost / merge"].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody><tr><td>All runs</td><Cells m={report.totals} /></tr></tbody>{byAxis(report.groups).map(({ group, rows }) => <tbody key={group}><tr><th colSpan={7} scope="rowgroup" className="pt-4 text-mute">{group}</th></tr>{rows.map(g => <tr key={g.label}><td>{g.name}</td><Cells m={g.metrics} /></tr>)}</tbody>)}</table></div>
      {agents.length > 0 && <figure><figcaption className="mb-2 font-medium text-dim">Merged PRs by agent</figcaption><div role="img" aria-label={agents.map(g => `${g.name}: ${g.metrics.merged} merged`).join(", ")} className="flex h-24 items-end gap-3 border-b-[1.5px] border-line-strong">{agents.map(g => <div key={g.label} className="flex h-full flex-1 flex-col justify-end" title={`${g.name}: ${g.metrics.merged}`}><div className="w-full rounded-t-[2px] bg-mute/60" style={{ height: `${g.metrics.merged / max * 100}%`, minHeight: g.metrics.merged ? 2 : 0 }} /></div>)}</div><div className="mt-1 flex gap-3 text-mute">{agents.map(g => <span className="flex-1" key={g.label}>{g.name} ({g.metrics.merged})</span>)}</div></figure>}
      <div className="space-y-2"><h3 className="font-medium">Run outcomes</h3>{report.runs.length === 0 && <p className="text-mute">No runs in this period.</p>}{report.runs.map(r => <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-2"><span>{r.name} <span className="text-mute">{r.repo} / {r.outcome === "prOpen" ? "PR open" : r.outcome}{r.attention ? ` / ${r.attention}` : ""}</span></span><Button variant="outline" onClick={() => openPostmortem(r.id)}>Postmortem</Button></div>)}</div>
      <div className="space-y-2"><h3 className="font-medium">Prompts that led to merges</h3>{report.prompts.length === 0 && <p className="text-mute">No observed merges in this period. PR history starts when Orbit observes a PR or merges it.</p>}{report.prompts.map(r => <article key={r.id} className="space-y-2 border-t border-line py-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{r.name} <span className="text-mute">{r.repo}</span></span><span className="tabular-nums text-mute">{r.turns} turns / {formatTokens(r.tokens)} tokens</span></div><p className="whitespace-pre-wrap break-words text-dim">{r.prompt}</p><div className="flex gap-2"><Button variant="outline" disabled={saving === r.id || saved.includes(r.id)} onClick={async () => { setSaving(r.id); try { await templateApi.save({ name: r.name, body: r.prompt, agent: r.agent as AgentKind, model: r.model === "default" ? null : r.model, profile: r.profile === "builder" ? null : r.profile, runAsGoal: r.goal }); await useApp.getState().refreshTemplates(); setSaved(v => [...v, r.id]); } catch (e) { setError(String(e)); } finally { setSaving(null); } }}>{saved.includes(r.id) ? "Template saved" : saving === r.id ? "Saving..." : "Copy as template"}</Button><Button variant="outline" onClick={() => openPostmortem(r.id)}>Postmortem</Button></div></article>)}</div>
    </>}
  </section>;
}
