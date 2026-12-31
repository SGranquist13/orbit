// How a run is shown: labels, tones, the stage stepper, counts and the worst-case estimate. Pure.
import type { LaneRun, RunState, Severity, Toolbox, ToolboxFinding, ToolboxResolution, ToolboxRun } from "../ipc";

export const SEVERITIES: Severity[] = ["critical", "high", "medium", "low", "nit"];
export const severityLabel: Record<Severity, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low", nit: "Nit" };
export const severityTone: Record<Severity, string> = { critical: "text-bad", high: "text-bad", medium: "text-warn", low: "text-dim", nit: "text-mute" };

/** Something is meant to be working on the run. */
export const isWorking = (state: RunState) => ["planning", "preflight", "implementing", "testing", "reviewing"].includes(state);
/** Working, or opening its draft PR. */
export const atWork = (run: Pick<ToolboxRun, "state" | "shipping">) => isWorking(run.state) || !!run.shipping;
/** The run waits for the user. */
export const needsUser = (state: RunState) => ["awaitingApproval", "handoff", "escaped", "failed", "interrupted"].includes(state);

export const stateLabel: Record<RunState, string> = {
  planning: "Planning",
  awaitingApproval: "Plan ready",
  preflight: "Setting up",
  implementing: "Implementing",
  testing: "Testing",
  reviewing: "Reviewing",
  handoff: "Ready for you",
  escaped: "Gave up",
  stopped: "Stopped",
  complete: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
};

export function stateTone(state: RunState) {
  if (isWorking(state)) return "text-run";
  if (state === "awaitingApproval") return "text-info"; // yours to act on, unlike the amber of a run at work
  if (state === "interrupted") return "text-warn";
  if (state === "failed" || state === "escaped") return "text-bad";
  if (state === "handoff" || state === "complete") return "text-ok";
  return "text-mute";
}

export function runTitle(run: Pick<ToolboxRun, "task">, max = 120) {
  const line = run.task.trim().split("\n")[0] || "Untitled task";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function laneName(id: string) {
  const words = id.replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : id;
}

export const laneStatusLabel: Record<LaneRun["status"], string> = {
  queued: "Queued",
  running: "Reviewing",
  passed: "No findings",
  findings: "Findings",
  skipped: "Skipped",
  // Never drawn as a pass: the lane said nothing usable.
  failed: "No result",
};

export const countsLabel = (c: Record<Severity, number>) => `${c.critical}C · ${c.high}H · ${c.medium}M · ${c.low}L · ${c.nit}N`;

export function openFindings(findings: ToolboxFinding[]) {
  return SEVERITIES.map((severity) => ({ severity, items: findings.filter((f) => f.status === "open" && f.severity === severity) })).filter((g) => g.items.length);
}

export function severityCounts(findings: ToolboxFinding[]): Record<Severity, number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, nit: 0 };
  for (const f of findings) if (f.status === "open") counts[f.severity] += 1;
  return counts;
}

export type StageStatus = "queued" | "running" | "passed" | "waiting" | "skipped" | "failed" | "stopped";
export interface Stage { id: "plan" | "setup" | "implement" | "test" | "review" | "finish"; label: string; status: StageStatus; note: string }

const STAGES: [Stage["id"], string][] = [["plan", "Plan"], ["setup", "Set up"], ["implement", "Implement"], ["test", "Test"], ["review", "Review"], ["finish", "Finish"]];
const AT: Partial<Record<RunState, number>> = { planning: 0, awaitingApproval: 0, preflight: 1, implementing: 2, testing: 3, reviewing: 4, handoff: 5, complete: 5 };

/** The six steps of a run and where each one stands. */
export function stages(run: ToolboxRun): Stage[] {
  const testsFailed = !!run.tests && !run.tests.ok;
  const lanesSkipped = run.lanes.length > 0 && run.lanes.every((l) => l.status === "skipped");
  const ended = run.state === "stopped" || run.state === "failed" || run.state === "interrupted";
  // Where an ended run was cut off. A run that gave up has no such stage: it ends at Finish.
  const at = run.state === "escaped" ? 5 : ended ? AT[run.resumeFrom ?? "planning"] ?? 0 : AT[run.state] ?? 0;
  const fixing = run.iteration > 1 && at >= 2;

  return STAGES.map(([id, label], i) => {
    let status: StageStatus = i < at ? "passed" : "queued";
    if (i === at) {
      if (atWork(run)) status = "running";
      else if (run.state === "awaitingApproval") status = "waiting";
      else if (run.state === "handoff") status = "waiting";
      else if (run.state === "complete") status = "passed";
      else if (run.state === "failed" || run.state === "escaped") status = "failed";
      else status = run.resumeFrom === "awaitingApproval" ? "passed" : "stopped";
    }
    // Behind the current stage, test and review report what really happened. Ahead of it they stay
    // queued, also on a fix pass: the last pass's result says nothing about the new change.
    const behind = i < at;
    if (id === "test" && (behind || run.state === "escaped") && i !== at) {
      status = run.tests ? (run.tests.ok ? "passed" : "failed") : run.state === "escaped" ? "queued" : "skipped";
    }
    if (id === "review" && (behind || run.state === "escaped") && i !== at) {
      if (lanesSkipped) status = "skipped";
      else if (run.lanes.some((l) => l.status === "failed")) status = "failed";
      else if (run.lanes.length) status = run.findings.some((f) => f.status === "open") && run.state === "escaped" ? "failed" : "passed";
      else status = run.state === "escaped" ? "queued" : "skipped";
    }
    let note = "";
    // Only tests and reviews pass or fail; the other steps are done.
    if (status === "passed" && id !== "test" && id !== "review") note = "Done";
    if (id === "implement" && fixing) note = `Pass ${run.iteration} of ${run.maxIterations}`;
    if (id === "test" && testsFailed && i !== at) note = "Tests failed";
    if (id === "review" && lanesSkipped && testsFailed) note = "Tests failed";
    return { id, label, status, note };
  });
}

export const stageStatusLabel: Record<StageStatus, string> = {
  queued: "Queued",
  running: "Running",
  passed: "Passed",
  waiting: "Your turn",
  skipped: "Skipped",
  failed: "Failed",
  stopped: "Stopped",
};

/** Saved time plus what has passed since, while the run works. */
export function activeSecondsNow(run: Pick<ToolboxRun, "activeSeconds" | "updatedAt" | "state">, now: number) {
  return run.activeSeconds + (isWorking(run.state) ? Math.max(0, Math.floor((now - run.updatedAt) / 1000)) : 0);
}

export function formatSeconds(total: number) {
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  return minutes < 60 ? `${minutes}m ${String(total % 60).padStart(2, "0")}s` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export const number = (n: number) => n.toLocaleString("en-US");

/** The same message the engine would write (toolbox/finish.rs), so it can be edited first. */
/** Where a run's tokens went, for the monitor. Empty for a run that never recorded it. */
export function tokenSplit({ tokensUsed, tokensByStep: by }: Pick<ToolboxRun, "tokensUsed" | "tokensByStep">): [string, number][] {
  const rows: [string, number][] = [["Planning", by.planning], ["Writing and fixes", by.writing], ["Reviewing", by.reviewing], ["Opening the PR", by.shipping]];
  const known = rows.reduce((sum, [, n]) => sum + n, 0);
  if (!known) return [];
  // A run begun by an older version used some before the steps were recorded.
  return [...rows, ["Not recorded by step", Math.max(0, tokensUsed - known)] as [string, number]].filter(([, n]) => n > 0);
}

export function commitMessage(task: string, conventional: boolean) {
  const line = Array.from((task.trim().split("\n")[0] || "toolbox changes").replace(/\.+$/, "").trim()).slice(0, 66).join("");
  const lower = line.toLowerCase();
  const already = ["feat", "fix", "chore", "docs", "refactor", "test", "perf", "build", "ci", "style"].some(
    (kind) => lower.startsWith(kind) && /^(:|\(|!:)/.test(lower.slice(kind.length)),
  );
  if (!conventional || already) return line;
  const kind = ["fix", "bug", "repair"].includes(lower.split(/[^\p{L}]/u)[0]) ? "fix" : "feat";
  const [first, second] = Array.from(line);
  const lowered = first && second && (second === " " || (second === second.toLowerCase() && second !== second.toUpperCase()));
  return `${kind}: ${lowered ? first.toLowerCase() + line.slice(first.length) : line}`;
}

/** The most a run can cost, since there is no estimate command. */
export function worstCase(toolbox: Toolbox) {
  const lanes = toolbox.lanes.filter((l) => l.enabled).length;
  const passes = toolbox.loop.maxIterations;
  const calls = 1 + passes * (1 + lanes);
  const limits = [
    toolbox.loop.maxTokens == null ? "no token limit" : `${number(toolbox.loop.maxTokens)} tokens`,
    toolbox.loop.maxMinutes == null ? "no time limit" : `${toolbox.loop.maxMinutes} minutes of work`,
  ];
  return {
    calls,
    text: `At most 1 planning call, then up to ${passes} ${passes === 1 ? "pass" : "passes"} of 1 coding turn and ${lanes} ${lanes === 1 ? "review" : "reviews"}: ${calls} model calls.`,
    limits: `Stops at ${limits.join(" or ")}. A reply that can't be read is asked for once more.`,
  };
}

export function sourceLabel(source: ToolboxResolution["source"]) {
  return { project: "From the project's .toolbox/config.yaml", binding: "This project's choice", template: "Template for the detected stack", override: "Chosen by you" }[source];
}
