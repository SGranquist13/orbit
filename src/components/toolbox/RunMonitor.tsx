// One run, live: where it is, what it found, what it printed, and the controls.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Circle, LoaderCircle, Minus, Pause, Square, X } from "lucide-react";
import { toolboxApi, type ToolboxRun } from "../../lib/ipc";
import {
  activeSecondsNow, countsLabel, formatSeconds, atWork, isWorking, laneName, laneStatusLabel, number, openFindings, runTitle,
  severityLabel, severityTone, stageStatusLabel, stages, tokenSplit, type StageStatus,
} from "../../lib/toolbox/view";
import { useApp } from "../../stores/app";
import { useToolbox } from "../../stores/toolbox";
import { Button, DiffStat, cn } from "../ui";
import { ResumeButton, RunCard, hasCard } from "./RunActions";
import { PlanPanel } from "./PlanPanel";
import { ActionButton, Heading, Md, Problem, StateText, openChat, openDiff, quiet } from "./shared";

const stageIcon: Record<StageStatus, [typeof Check, string]> = {
  queued: [Circle, "text-mute"],
  running: [LoaderCircle, "text-run motion-safe:animate-spin"],
  passed: [Check, "text-ok"],
  waiting: [Pause, "text-info"],
  skipped: [Minus, "text-mute"],
  failed: [X, "text-bad"],
  stopped: [Square, "text-mute"],
};

function Stepper({ run }: { run: ToolboxRun }) {
  return (
    <ol aria-label="Stages" className="grid grid-cols-3 gap-1 @min-[560px]/monitor:grid-cols-6">
      {stages(run).map((s) => {
        const [Icon, tone] = stageIcon[s.status];
        return (
          <li key={s.id} data-stage={s.id} data-status={s.status} className={cn("min-w-0 rounded bg-panel px-2 py-1.5", (s.status === "running" || s.status === "waiting") && "ring-1 ring-line-strong")}>
            <div className="flex items-center gap-1.5 text-[12px] font-medium">
              <Icon aria-hidden className={cn("size-3 shrink-0", tone)} />
              <span className="truncate">{s.label}</span>
            </div>
            <div className="truncate text-[11px] text-mute" title={s.note || stageStatusLabel[s.status]}>{s.note || stageStatusLabel[s.status]}</div>
          </li>
        );
      })}
    </ol>
  );
}

function Metrics({ run }: { run: ToolboxRun }) {
  const [now, setNow] = useState(Date.now);
  const working = isWorking(run.state);
  useEffect(() => {
    if (!working) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working]);
  const over = run.maxTokens != null && run.tokensUsed > run.maxTokens;
  const split = tokenSplit(run);
  const items: [string, React.ReactNode][] = [
    ["Pass", run.iteration ? `${run.iteration} of ${run.maxIterations}` : `Up to ${run.maxIterations}`],
    ["Active time", `${formatSeconds(activeSecondsNow(run, now))}${run.maxMinutes == null ? "" : ` of ${run.maxMinutes}m`}`],
    ["Tokens", <span className={over ? "text-bad" : ""}>{number(run.tokensUsed)}{run.maxTokens == null ? "" : ` of ${number(run.maxTokens)}`}</span>],
    ["Change", run.files ? <><DiffStat additions={run.additions} deletions={run.deletions} className="!text-[13px]" /> in {run.files} {run.files === 1 ? "file" : "files"}</> : "None yet"],
  ];
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="text-[11px] text-mute">{label}</dt>
          <dd className="text-[13px] tabular-nums">{value}</dd>
          {label === "Tokens" && split.length > 0 && (
            <dd>
              <details className="text-[12px]">
                <summary className="cursor-pointer text-mute hover:text-fg">Where they went</summary>
                <dl aria-label="Tokens by step" className="mt-1 grid grid-cols-[auto_auto] justify-start gap-x-3 gap-y-0.5">
                  {split.map(([step, n]) => <div key={step} className="contents"><dt className="text-mute">{step}</dt><dd className="text-right tabular-nums text-dim">{number(n)}</dd></div>)}
                </dl>
              </details>
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

function Lanes({ run }: { run: ToolboxRun }) {
  if (!run.lanes.length) return null;
  return (
    <section aria-label="Review lanes" className="space-y-1.5">
      <Heading aside="Critical, High, Medium, Low, Nit">Review lanes</Heading>
      <ul className="divide-y divide-line rounded-md bg-panel">
        {run.lanes.map((l) => (
          <li key={l.id} data-lane={l.id} data-status={l.status} className="px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{laneName(l.id)}</span>
              <span className={cn("text-[12px]", l.status === "passed" ? "text-ok" : l.status === "failed" ? "text-bad" : l.status === "findings" ? "text-warn" : l.status === "running" ? "text-run" : "text-mute")}>
                {laneStatusLabel[l.status]}
              </span>
              <span className="text-[12px] tabular-nums text-dim">{l.status === "passed" || l.status === "findings" ? countsLabel(l.counts) : "–"}</span>
            </div>
            {l.summary && <p className="selectable mt-0.5 line-clamp-3 text-[12px] text-mute [overflow-wrap:anywhere]" title={l.summary}>{l.summary}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Findings({ run }: { run: ToolboxRun }) {
  const groups = openFindings(run.findings);
  const fixed = run.findings.filter((f) => f.status === "fixed");
  if (!groups.length && !fixed.length) return null;
  const row = (f: ToolboxRun["findings"][number]) => (
    <li key={f.signature} className="px-3 py-2">
      <p className="selectable text-[13px] font-medium [overflow-wrap:anywhere]">{f.title}</p>
      <p className="text-[12px] text-mute">
        <code className="selectable break-all font-mono text-[11px]">{f.file}{f.line == null ? "" : `:${f.line}`}</code> · {laneName(f.lane)}
      </p>
      <Md text={f.description} className="mt-1 !text-[12px] text-dim" />
      {f.suggestedFix && <div className="mt-1 text-[12px] text-dim"><span className="text-mute">Suggested fix</span><Md text={f.suggestedFix} className="!text-[12px]" /></div>}
    </li>
  );
  return (
    <section aria-label="Findings" className="space-y-2">
      <Heading>Open findings</Heading>
      {!groups.length && <p className="text-[12px] text-mute">None open.</p>}
      {groups.map((g) => (
        <div key={g.severity}>
          <h4 className={cn("mb-1 text-[12px] font-medium", severityTone[g.severity])}>{severityLabel[g.severity]} · {g.items.length}</h4>
          <ul className="divide-y divide-line rounded-md bg-panel">{g.items.map(row)}</ul>
        </div>
      ))}
      {fixed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[12px] text-mute">{fixed.length} fixed</summary>
          <ul className="mt-1 divide-y divide-line rounded-md bg-panel">{fixed.map(row)}</ul>
        </details>
      )}
    </section>
  );
}

function Tests({ run }: { run: ToolboxRun }) {
  const tests = run.tests;
  if (!tests) return null;
  return (
    <section aria-label="Tests" className="space-y-1.5">
      <Heading>Tests</Heading>
      <details open={!tests.ok} key={String(tests.ok)} className="rounded-md bg-panel px-3 py-2">
        <summary className="cursor-pointer text-[12px]">
          <span className={tests.ok ? "text-ok" : "text-bad"}>{tests.ok ? "Passed" : "Failed"}</span>{" "}
          <code className="selectable font-mono text-[12px] [overflow-wrap:anywhere]">{tests.command}</code>
        </summary>
        <pre className="selectable mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-dim [overflow-wrap:anywhere]">{tests.tail || "No output."}</pre>
      </details>
    </section>
  );
}

function Output({ run }: { run: ToolboxRun }) {
  const lines = useToolbox((s) => s.output[run.id]);
  const working = atWork(run);
  const [open, setOpen] = useState(working);
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => { if (working) setOpen(true); }, [working]);
  useLayoutEffect(() => {
    if (open && stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, open]);
  return (
    <section aria-label="Live output" className="space-y-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-1 rounded text-[13px] font-semibold hover:text-dim">
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        Live output
      </button>
      {open && (
        <pre
          ref={box}
          tabIndex={0}
          aria-label="Run output"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="selectable max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-panel px-3 py-2 font-mono text-[11px] leading-relaxed text-dim [overflow-wrap:anywhere]"
        >
          {lines?.length ? lines.join("\n") : working ? "Waiting for output…" : "No output to show. Live output is not kept after Orbit closes."}
        </pre>
      )}
    </section>
  );
}

export function RunMonitor({ run }: { run: ToolboxRun }) {
  const repo = useApp((s) => s.repos.find((r) => r.id === run.repoId));
  const ws = useApp((s) => s.workspaces.find((w) => w.id === run.workspaceId));
  const busy = useToolbox((s) => s.busy[run.id]);
  const error = useToolbox((s) => s.errors[run.id]);
  const [whole, setWhole] = useState(false);
  const working = atWork(run);
  const card = hasCard(run);
  const long = run.task.length > 160 || run.task.includes("\n");
  // The card and the plan show errors next to their own buttons.
  const errorShown = card || run.state === "awaitingApproval";

  return (
    <div data-run-monitor={run.id} className="@container/monitor flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="shrink-0 space-y-2 border-b border-line px-4 py-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className={cn("selectable text-[15px] font-semibold [overflow-wrap:anywhere]", !whole && "line-clamp-2")}>{whole ? run.task : runTitle(run, 200)}</h2>
            {long && <button type="button" className="text-[12px] text-mute underline underline-offset-2 hover:text-fg" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? "Show less" : "Show the whole task"}</button>}
            <p className="truncate text-[12px] text-mute">{repo?.name ?? "Project removed"} · {run.toolboxName}</p>
          </div>
          <StateText state={run.state} shipping={run.shipping} />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {working && (
            <ActionButton variant="outline" className="text-bad" busy={busy === "stop"} busyLabel="Stopping…"
              onClick={() => void useToolbox.getState().act(run.id, "stop", () => toolboxApi.stop(run.id))}>
              <Square className="size-3 fill-current" />Stop
            </ActionButton>
          )}
          {!card && repo && <ResumeButton run={run} />}
          <Button className={quiet} disabled={!ws} title={ws ? undefined : "The run's workspace was archived or removed"} onClick={() => openChat(ws!.id)}>Open chat</Button>
          <Button className={quiet} disabled={!ws} title={ws ? undefined : "The run's workspace was archived or removed"} onClick={() => openDiff(ws!.id)}>View diff</Button>
          {!working && <ActionButton className="ml-auto" busy={busy === "dismiss"} busyLabel="Dismissing…" disabled={!!busy} onClick={() => void useToolbox.getState().dismiss(run)}>Dismiss</ActionButton>}
        </div>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {!repo && <Problem tone="warn">This run's project is no longer in Orbit. You can read the run or dismiss it.</Problem>}
        {error && !errorShown && <Problem>{error}</Problem>}
        <Stepper run={run} />
        <Metrics run={run} />
        {!card && run.reason && run.state !== "awaitingApproval" && <p role="status" className="selectable whitespace-pre-wrap rounded-md bg-panel px-3 py-2 text-[13px] text-dim [overflow-wrap:anywhere]">{run.reason}</p>}
        {working && <p className="text-[12px] text-mute">Sending a message in this run's chat takes the run over and stops it.</p>}
        {card && <RunCard run={run} />}
        {run.plan && <PlanPanel run={run} />}
        {run.state !== "awaitingApproval" && (
          <>
            <Lanes run={run} />
            <Tests run={run} />
            <Findings run={run} />
          </>
        )}
        <Output run={run} />
      </div>
    </div>
  );
}
