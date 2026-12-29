import { Advanced } from "./controls";
import { OutcomesSection } from "./OutcomesSection";
import { useEffect, useMemo, useState } from "react";
import { api, type UsageReport, type UsageTotals } from "../../lib/ipc";
import { formatCost, formatTokens } from "../../lib/transcript";
import { contextLevel, contextPercent, totalTokens } from "../../lib/usage";
import { clampPct, limitLevel, resetText, windowLabel } from "../../lib/limits";
import { useApp } from "../../stores/app";
import { AgentIcon, agentLabel, cn } from "../ui";

const DAY = 86_400_000;
const PERIODS = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "all", label: "All" },
] as const;
type Period = (typeof PERIODS)[number]["id"];

function sinceFor(period: Period): number | null {
  if (period === "all") return null;
  if (period === "today") return new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  return Date.now() - (period === "7d" ? 7 : 30) * DAY;
}

const levelText = { ok: "text-dim", warn: "text-warn", bad: "text-bad" } as const;
const cost = (t: UsageTotals) => (t.costUsd > 0 ? formatCost(t.costUsd) : "—");

/** Tokens, cost and context fill across every workspace. Rendered inside Settings. */
export function UsageSection() {
  const [tab, setTab] = useState(() => { try { return sessionStorage.getItem("usage:tab") === "outcomes" ? "outcomes" : "usage"; } catch { return "usage"; } });
  useEffect(() => { const onTab = () => setTab("outcomes"); window.addEventListener("orbit-usage-outcomes", onTab); return () => window.removeEventListener("orbit-usage-outcomes", onTab); }, []);
  return <div className="space-y-5"><div role="tablist" aria-label="Usage view" className="flex gap-1">{[["usage", "Usage"], ["outcomes", "Outcomes"]].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={cn("h-8 rounded-lg px-3 text-[13px] font-medium", tab === id ? "bg-hover text-fg" : "text-mute hover:bg-hover")} onClick={() => setTab(id)}>{label}</button>)}</div>{tab === "usage" ? <UsageDetails /> : <OutcomesSection />}</div>;
}
function UsageDetails() {
  const [period, setPeriod] = useState<Period>("7d");
  const [report, setReport] = useState<UsageReport | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Live turns refresh the report without polling.
  const turns = useApp((s) => Object.values(s.usage).reduce((n, u) => n + u.total.turns, 0));

  useEffect(() => {
    let stale = false;
    api
      .usageReport(sinceFor(period))
      .then((r) => !stale && (setReport(r), setFailed(null)))
      .catch((e) => !stale && setFailed(String(e)));
    return () => {
      stale = true;
    };
  }, [period, turns]);

  const maxDay = useMemo(() => Math.max(1, ...(report?.byDay ?? []).map((d) => d.tokens)), [report]);

  return (
    <section data-usage-section className="flex flex-col gap-5">
      <PlanLimits />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Tokens used</h3>
        <div role="tablist" aria-label="Period" className="flex shrink-0 gap-0.5 rounded-[10px] bg-panel p-0.5">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              role="tab"
              aria-selected={period === p.id}
              onClick={() => setPeriod(p.id)}
              className={cn(
                "h-7 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium",
                period === p.id ? "bg-raised text-fg shadow-hard-sm" : "text-mute hover:text-fg",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {failed && <p className="text-[12px] text-bad">{failed}</p>}
      {!report ? (
        !failed && <p className="text-[12px] text-mute">Loading…</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-10 gap-y-3">
            <Stat label="Tokens" value={formatTokens(totalTokens(report.totals))} hint={`${formatTokens(report.totals.inputTokens + report.totals.outputTokens)} excluding cache`} />
            <Stat label="Cost" value={cost(report.totals)} hint="Claude only; Codex runs on your plan" />
            <Stat label="Turns" value={String(report.totals.turns)} />
          </div>

          <div>
            <h3 className="mb-2 text-[13px] font-semibold">Last 14 days</h3>
            <div className="flex h-24 items-end gap-1">
              {report.byDay.map((d, i) => (
                <div
                  key={d.day}
                  title={`${d.day}: ${d.tokens.toLocaleString()} tokens${d.costUsd > 0 ? ` · ${formatCost(d.costUsd)}` : ""}`}
                  className="flex h-full flex-1 flex-col justify-end"
                >
                  <div
                    className={cn("w-full rounded-t-[2px]", i === report.byDay.length - 1 ? "bg-fg" : "bg-mute/60")}
                    style={{ height: `${d.tokens === 0 ? 0 : Math.max(3, (d.tokens / maxDay) * 100)}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[10.5px] tabular-nums text-mute">
              <span>{report.byDay[0]?.day.slice(5)}</span>
              <span>peak {formatTokens(maxDay === 1 ? 0 : maxDay)}</span>
              <span>{report.byDay[report.byDay.length - 1]?.day.slice(5)}</span>
            </div>
          </div>

          <Advanced label="By chat and agent" hint={`${report.byWorkspace.length} ${report.byWorkspace.length === 1 ? "chat" : "chats"}`}>
          <div>
            <h3 className="mb-2 text-[13px] font-semibold">By chat</h3>
            {report.byWorkspace.length === 0 ? (
              <p className="text-[12px] text-mute">No usage in this period.</p>
            ) : (
              <table className="w-full text-[12px] tabular-nums">
                <thead>
                  <tr className="border-b border-line text-left text-[12px] text-mute">
                    <th className="py-1.5 font-medium">Chat</th>
                    <th className="font-medium">Agent</th>
                    <th className="text-right font-medium">Tokens</th>
                    <th className="text-right font-medium">Cost</th>
                    <th className="text-right font-medium">Context</th>
                  </tr>
                </thead>
                <tbody>
                  {report.byWorkspace.map((w) => {
                    const pct = contextPercent(w);
                    return (
                      <tr key={w.workspaceId} className="border-b border-line/60 text-dim">
                        <td className="max-w-[220px] truncate py-1.5 pr-3 font-medium text-fg">{w.name}</td>
                        <td>
                          <span className="flex items-center gap-1.5">
                            <AgentIcon agent={w.agent} className="size-3" />
                            {agentLabel[w.agent]}
                          </span>
                        </td>
                        <td className="text-right">{formatTokens(totalTokens(w.total))}</td>
                        <td className="text-right">{cost(w.total)}</td>
                        <td className={cn("text-right", pct !== null && levelText[contextLevel(pct)])}>
                          {pct === null ? "—" : `${pct}%`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {report.byAgent.length > 0 && (
            <div>
              <h3 className="mb-2 mt-4 text-[13px] font-semibold">By agent</h3>
              <table className="w-full text-[12px] tabular-nums">
                <tbody>
                  {report.byAgent.map((a) => (
                    <tr key={a.agent} className="border-b border-line/60 text-dim">
                      <td className="py-1.5 pr-3">
                        <span className="flex items-center gap-1.5 font-medium text-fg">
                          <AgentIcon agent={a.agent} className="size-3" />
                          {agentLabel[a.agent]}
                        </span>
                      </td>
                      <td className="text-right">{a.total.turns} turns</td>
                      <td className="text-right">{formatTokens(totalTokens(a.total))} tok</td>
                      <td className="text-right">{cost(a.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          </Advanced>
        </>
      )}
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-[12px] text-mute">{label}</div>
      <div className="mt-0.5 text-[20px] font-semibold tabular-nums">{value}</div>
    </div>
  );
}

/** Claude and Codex plan windows (5-hour, weekly), live from the agents' own rate-limit reports. */
function PlanLimits() {
  const limits = useApp((s) => s.rateLimits);
  const rows = (["claude", "codex"] as const).map((a) => limits[a]).filter((l): l is NonNullable<typeof l> => !!l && l.windows.length > 0);
  return (
    <div data-plan-limits>
      {rows.length === 0 ? (
        <p className="text-[14px] text-mute">Plan limits show up after the first turn.</p>
      ) : (
        <ul className="space-y-3 rounded-2xl bg-panel p-4">
          {rows.flatMap((l) => l.windows.map((w) => {
            const pct = clampPct(w);
            const level = l.status === "rejected" ? "bad" : limitLevel(w.usedPercent);
            const reset = resetText(w.resetsAt);
            return (
              <li key={`${l.agent}-${w.kind}`} data-limit-window className="flex items-start gap-3 text-[14px] tabular-nums">
                <AgentIcon agent={l.agent} className="mt-0.5" />
                <span>
                  <span className="font-medium">{agentLabel[l.agent]}: {pct}% of {w.kind === "weekly" ? "this week" : w.kind === "fiveHour" ? "the 5-hour limit" : windowLabel(w.kind)} used</span>
                  {reset && <span className="text-mute">, {reset}</span>}
                  {level === "bad" && <span className="ml-2 text-[12px] text-bad">{l.status === "rejected" ? "Limit reached" : "Nearly full"}</span>}
                </span>
              </li>
            );
          }))}
        </ul>
      )}
    </div>
  );
}
