import { Gauge } from "lucide-react";
import { agentLabel, cn } from "./ui";
import type { AgentKind } from "../lib/ipc";
import { clampPct, resetText, tightestLimit, windowLabel } from "../lib/limits";
import { useApp } from "../stores/app";

/** Quiet composer-footer warning about this chat's own Claude or Codex plan, once a window reaches 80%.
 *  It names the plan and the window: Orbit has no limit of its own. Click opens Settings > Usage. */
export function LimitsBadge({ agent }: { agent: AgentKind }) {
  const limits = useApp((s) => s.rateLimits[agent]);
  const tight = limits ? tightestLimit(limits) : null;
  if (!limits || !tight || tight.level === "ok") return null;
  const plan = `${agentLabel[agent]} plan`;
  const tip = limits.windows
    .map((w) => `${plan}, ${windowLabel(w.kind)} limit: ${clampPct(w)}% used${resetText(w.resetsAt) ? `, ${resetText(w.resetsAt)}` : ""}`)
    .join("\n");
  return (
    <button
      data-limits-badge
      onClick={() => useApp.getState().openSettingsAt("usage")}
      title={`${tip}\nOpen plan limits`}
      className={cn(
        "flex h-6 items-center gap-1 rounded-[3px] px-1.5 text-[11px] whitespace-nowrap font-medium tabular-nums hover:bg-hover",
        tight.level === "bad" ? "text-bad" : "text-warn",
      )}
    >
      <Gauge className="size-3" /> {agentLabel[agent]} {tight.kind ? `${windowLabel(tight.kind).toLowerCase()} ` : ""}limit {tight.pct}%
    </button>
  );
}
