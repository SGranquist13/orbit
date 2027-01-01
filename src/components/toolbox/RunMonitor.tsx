// One run, live: where it is, what it found, what it printed, and the controls.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Ellipsis, Square } from "lucide-react";
import { toolboxApi, type ToolboxRun } from "../../lib/ipc";
import {
  activeSecondsNow, formatSeconds, atWork, isWorking, laneName, laneStatusLabel, number, openFindings, runTitle,
  severityLabel, severityTone, stageStatusLabel, stages, tokenSplit, type StageStatus, SEVERITIES, stateLabel,
} from "../../lib/toolbox/view";
import { useApp } from "../../stores/app";
import { useToolbox } from "../../stores/toolbox";
import { Button, DiffStat, IconButton, Menu, PageColumn, WorkingMark, cn } from "../ui";
import { ResumeButton, RunCard, hasCard } from "./RunActions";
import { PlanPanel } from "./PlanPanel";
import { ActionButton, Fold, Heading, Md, Problem, openChat, openDiff } from "./shared";

const stageDot: Record<StageStatus, string> = {
  queued: "bg-line-strong",
  running: "bg-run",
  passed: "bg-ok",
  waiting: "bg-fg",
  skipped: "bg-line-strong",
  failed: "bg-bad",
  stopped: "bg-mute",
};

/** The six stages as one quiet line; only the one in hand is bright. */
function Stepper({ run }: { run: ToolboxRun }) {
  return (
    <ol aria-label="Stages" className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {stages(run).map((s) => {
        const here = s.status === "running" || s.status === "waiting" || s.status === "failed" || s.status === "stopped";
        const note = s.note && s.note !== "Done" ? s.note : "";
        return (
          <li key={s.id} data-stage={s.id} data-status={s.status} title={s.note || stageStatusLabel[s.status]} className={cn("flex items-center gap-1.5 text-[13px]", here ? "font-medium text-fg" : "text-mute")}>
            <span aria-hidden className={cn("size-2 shrink-0 rounded-full", stageDot[s.status])} />
            {s.label}
            {note && <span className="text-[12px] font-normal text-mute">{note}</span>}
            <span className="sr-only">, {stageStatusLabel[s.status]}</span>
          </li>
        );
      })}
    </ol>
  );
}

const workingTitle: Partial<Record<ToolboxRun["state"], string>> = {
  planning: "Reading your project and writing a plan",
  preflight: "Setting up its copy of the project",
  implementing: "Writing the change",
  testing: "Running your tests",
  reviewing: "Reviewers are checking the change",
};

/** The line under it: who is still reading during a review, else the last thing printed. */
const nowLine = (run: ToolboxRun, lines?: string[]) => {
  if (run.state === "reviewing" && !run.shipping) {
    const reading = run.lanes.filter((l) => l.status === "running").map((l) => laneName(l.id));
    if (reading.length) return reading.join(", ");
  }
  return lines?.at(-1) ?? "A message in this run's chat takes the run over.";
};

/** Where a run stands when nothing else on the page already says it. */
const stands = (run: ToolboxRun) =>
  run.shipping ? "Opening a draft pull request"
  : run.state === "awaitingApproval" ? "The plan is ready. Read it, then start."
  : run.state === "implementing" && run.iteration > 1 ? "Fixing what the review found"
  : workingTitle[run.state] ?? stateLabel[run.state];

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
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums text-mute">
      <span>{run.iteration ? `Pass ${run.iteration} of ${run.maxIterations}` : `Up to ${run.maxIterations} passes`}</span>
      <span>{formatSeconds(activeSecondsNow(run, now))}{run.maxMinutes == null ? "" : ` of ${run.maxMinutes}m`}</span>
      <span className={over ? "text-bad" : ""}>{number(run.tokensUsed)}{run.maxTokens == null ? "" : ` of ${number(run.maxTokens)}`} tokens</span>
      {run.files > 0 && <span><DiffStat additions={run.additions} deletions={run.deletions} className="!text-[12px]" /> in {run.files} {run.files === 1 ? "file" : "files"}</span>}
      {split.length > 0 && (
        <details>
          <Fold className="hover:text-fg">Where the tokens went</Fold>
          <dl aria-label="Tokens by step" className="mt-1 grid grid-cols-[auto_auto] justify-start gap-x-3 gap-y-0.5">
            {split.map(([step, n]) => <div key={step} className="contents"><dt>{step}</dt><dd className="text-right text-fg">{number(n)}</dd></div>)}
          </dl>
        </details>
      )}
    </div>
  );
}

/** The counts of one reviewer in words. */
const inWords = (c: ToolboxRun["lanes"][number]["counts"]) => {
  const parts = SEVERITIES.filter((s) => c[s]).map((s) => `${c[s]} ${severityLabel[s].toLowerCase()}`);
  return parts.length ? `Found ${parts.join(", ")}` : "No problems found";
};

function Lanes({ run }: { run: ToolboxRun }) {
  if (!run.lanes.length) return null;
  return (
    <details data-fold="lanes" open={run.state === "reviewing" || undefined}>
      <Fold className="text-[13px] font-medium">Reviewers <span className="font-normal text-mute">{run.lanes.length}</span></Fold>
      <ul aria-label="Review lanes" className="mt-2 space-y-2 rounded-2xl bg-panel p-4">
        {run.lanes.map((l) => (
          <li key={l.id} data-lane={l.id} data-status={l.status}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              <span className="min-w-0 flex-1 truncate font-medium">{laneName(l.id)}</span>
              {l.status === "running" && <WorkingMark />}
              <span className={l.status === "failed" ? "text-bad" : "text-mute"}>
                {l.status === "passed" || l.status === "findings" ? inWords(l.counts) : laneStatusLabel[l.status]}
              </span>
            </div>
            {l.summary && <p className="selectable mt-0.5 line-clamp-3 text-[12px] text-mute [overflow-wrap:anywhere]" title={l.summary}>{l.summary}</p>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Findings({ run }: { run: ToolboxRun }) {
  const open = openFindings(run.findings).flatMap((g) => g.items);
  const fixed = run.findings.filter((f) => f.status === "fixed");
  if (!open.length && !fixed.length) return null;
  const row = (f: ToolboxRun["findings"][number]) => (
    <li key={f.signature} className="space-y-1">
      <p className="selectable text-[14px] font-medium [overflow-wrap:anywhere]">
        <span aria-hidden className={cn("mr-2 inline-block size-2 rounded-full align-middle", severityTone[f.severity] === "text-bad" ? "bg-bad" : "bg-line-strong")} />
        {f.title}
      </p>
      <p className="text-[12px] text-mute">
        {severityLabel[f.severity]} · {laneName(f.lane)} · <code className="selectable break-all font-mono text-[11px]">{f.file}{f.line == null ? "" : `:${f.line}`}</code>
      </p>
      <Md text={f.description} className="!text-[13px] text-dim" />
      {f.suggestedFix && <details className="text-[13px]"><Fold className="text-mute hover:text-fg">Suggested fix</Fold><Md text={f.suggestedFix} className="!text-[13px] text-dim" /></details>}
    </li>
  );
  return (
    <section aria-label="Findings" className="space-y-2">
      <Heading aside="Most serious first">{open.length ? `${open.length} open ${open.length === 1 ? "finding" : "findings"}` : "No open findings"}</Heading>
      {open.length > 0 && <ul className="space-y-4 rounded-2xl bg-panel p-4">{open.map(row)}</ul>}
      {fixed.length > 0 && (
        <details>
          <Fold className="text-[13px] text-mute">{fixed.length} fixed</Fold>
          <ul className="mt-2 space-y-4 rounded-2xl bg-panel p-4">{fixed.map(row)}</ul>
        </details>
      )}
    </section>
  );
}

function Tests({ run }: { run: ToolboxRun }) {
  const tests = run.tests;
  if (!tests) return null;
  return (
    <section aria-label="Tests">
      <details open={!tests.ok} key={String(tests.ok)}>
        <Fold className="text-[13px]">
          <span aria-hidden className={cn("mr-2 inline-block size-2 rounded-full", tests.ok ? "bg-ok" : "bg-bad")} />
          <span className="font-medium">{tests.ok ? "Tests passed" : "Tests failed"}</span>{" "}
          <code className="selectable font-mono text-[12px] [overflow-wrap:anywhere]">{tests.command}</code>
        </Fold>
        <pre className="selectable mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-2xl bg-panel p-4 font-mono text-[11px] text-dim [overflow-wrap:anywhere]">{tests.tail || "No output."}</pre>
      </details>
    </section>
  );
}

function Output({ run }: { run: ToolboxRun }) {
  const lines = useToolbox((s) => s.output[run.id]);
  const working = atWork(run);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    if (open && stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, open]);
  return (
    <section aria-label="Live output" className="space-y-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-1 rounded text-[13px] font-medium hover:text-dim">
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
          className="selectable max-h-56 overflow-auto whitespace-pre-wrap rounded-2xl bg-panel p-4 font-mono text-[11px] leading-relaxed text-dim [overflow-wrap:anywhere]"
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
  const lines = useToolbox((s) => s.output[run.id]);
  const [whole, setWhole] = useState(false);
  const [menu, setMenu] = useState(false);
  const working = atWork(run);
  const card = hasCard(run);
  const long = run.task.length > 160 || run.task.includes("\n");
  // The card and the plan show errors next to their own buttons.
  const errorShown = card || run.state === "awaitingApproval";
  const gone = ws ? undefined : "The run's chat was archived or removed";
  const item = "w-full justify-start";
  const pick = (act: () => void) => () => { setMenu(false); act(); };

  return (
    <div data-run-monitor={run.id} className="@container/monitor flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges]">
      <PageColumn className="space-y-5">
        <header className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className={cn("selectable text-[13px] text-mute [overflow-wrap:anywhere]", !whole && "line-clamp-2")}>{whole ? run.task : runTitle(run, 200)}</p>
            <p className="truncate text-[12px] text-mute">
              {repo?.name ?? "Project removed"} · {run.toolboxName}
              {long && <button type="button" className="ml-2 underline underline-offset-2 hover:text-fg" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? "Show less" : "Show the whole task"}</button>}
            </p>
          </div>
          <div className="relative flex shrink-0 gap-1">
            {!card && repo && <ResumeButton run={run} />}
            <IconButton label="Run actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis className="size-4" /></IconButton>
            {menu && (
              <Menu aria-label="Run actions" onDismiss={() => setMenu(false)} className="absolute right-0 top-full z-20 mt-1 w-44 rounded-[14px] bg-raised p-1.5 shadow-pop">
                <Button role="menuitem" className={item} disabled={!ws} title={gone} onClick={pick(() => openChat(ws!.id))}>Open chat</Button>
                <Button role="menuitem" className={item} disabled={!ws} title={gone} onClick={pick(() => openDiff(ws!.id))}>View diff</Button>
                {!working && <Button role="menuitem" className={item} disabled={!!busy} onClick={pick(() => void useToolbox.getState().dismiss(run))}>Dismiss</Button>}
              </Menu>
            )}
          </div>
        </header>
        {!repo && <Problem tone="warn">This run's project is no longer in Orbit. You can read the run or dismiss it.</Problem>}
        {error && !errorShown && <Problem>{error}</Problem>}
        {card ? (
          <RunCard run={run} />
        ) : !working ? (
          <h2 data-run-state={run.state} className="text-[24px] font-semibold tracking-tight">{stands(run)}</h2>
        ) : null}
        <Stepper run={run} />
        {working && (
          <section data-run-live data-run-state={run.state} className="flex items-center gap-4 rounded-2xl bg-panel p-4">
            <WorkingMark size={34} />
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-semibold">{stands(run)}</h2>
              <p className="truncate text-[12px] text-mute" title="Sending a message in this run's chat takes the run over and stops it.">{nowLine(run, lines)}</p>
            </div>
            <ActionButton variant="outline" busy={busy === "stop"} busyLabel="Stopping…"
              onClick={() => void useToolbox.getState().act(run.id, "stop", () => toolboxApi.stop(run.id))}>
              <Square className="size-3 fill-current" />Stop
            </ActionButton>
          </section>
        )}
        {!card && run.reason && run.state !== "awaitingApproval" && <p role="status" className="selectable whitespace-pre-wrap text-[14px] text-dim [overflow-wrap:anywhere]">{run.reason}</p>}
        {run.plan && run.state === "awaitingApproval" && <PlanPanel run={run} />}
        {run.state !== "awaitingApproval" && <Findings run={run} />}
        <Metrics run={run} />
        {run.state !== "awaitingApproval" && (
          <>
            <Tests run={run} />
            <Lanes run={run} />
          </>
        )}
        {run.plan && run.state !== "awaitingApproval" && <PlanPanel run={run} />}
        <Output run={run} />
      </PageColumn>
    </div>
  );
}
