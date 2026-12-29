import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { reasonMeta, timeAgo, type Reason } from "../lib/attention";
import { confirmAction } from "../lib/confirm";
import { api, backlogApi, orchestratorApi, type Approval, type BacklogItem, type OrchestrationView, type Workspace } from "../lib/ipc";
import { useRemote } from "../lib/useRemote";
import { approvalText, readable } from "../lib/chatText";
import { stationFor, stations, type Station } from "../lib/missionControl";
import { diffTotals, useApp } from "../stores/app";
import { reasonOf } from "../stores/bulk";
import { sortedRuns, useToolbox } from "../stores/toolbox";
import { atWork, stateLabel } from "../lib/toolbox/view";
import { usePrReview } from "../stores/prReview";
import { usePreview } from "../stores/preview";
import { agentLabel, Button, DiffStat, EmptyState, Skeleton, PageTitle, WorkingMark } from "./ui";
import { ArrowUpRight } from "lucide-react";
import { SignalMatrix } from "./SignalMatrix";
import { elapsed, progressFor, type Progress, type Signal } from "../lib/matrix";
import "./missionControl.css";

type Entry = {
  id: string;
  name: string;
  repo: string;
  agent: string;
  station: Station;
  since: number;
  step: string;
  message: string;
  ws?: Workspace;
  queued?: BacklogItem;
  archived?: boolean;
  split?: OrchestrationView;
  approval?: Approval;
  failed?: boolean;
  problem?: string;
  lastActivity?: number;
  started?: number;
  progress?: Progress;
};

type ControlProps = {
  controls: ReactNode;
  repoId: string;
  repoName: Record<string, string>;
  backlog: BacklogItem[];
  archived: Workspace[];
  loading: boolean;
  refresh: () => Promise<void>;
};

function describeStep(station: Station, reason: Reason | null, ws: Workspace, split?: OrchestrationView) {
  const state = useApp.getState();
  if (station === "needs") {
    if (split?.status === "failed") return "Split failed";
    if (reason === "conflictSoon") return "Potential conflict";
    if (reason) return reasonMeta(reason).label;
    return "Run failed";
  }
  if (station === "done") return "Merged";
  if (station === "backlog") {
    if (split?.status === "proposed") return "Ready to start";
    if (ws.afterWorkspaceId) return "Waiting for " + (state.workspaces.find(w => w.id === ws.afterWorkspaceId)?.name || "another workspace");
    return "Not started";
  }
  if (station === "ready") return state.prs[ws.id]?.state === "OPEN" ? "PR #" + state.prs[ws.id]?.number + " open" : "Ready";
  if (split?.status === "planning") return "Planning the split";
  if (split?.status === "merging") return "Merging parts";
  const active = split?.parts.find(p => ["running", "reviewing", "merging"].includes(p.status));
  if (active) return active.title;
  if (split?.parts.length) return "Coordinating parts";
  const current = state.plans[ws.id]?.items.find(item => item.status === "inProgress");
  const summary = state.summaries[ws.id];
  return summary?.activeTool || current?.text || state.goals[ws.id]?.objective || summary?.lastAssistantText || "Waiting for an update";
}

function collect({ repoId, repoName, backlog, archived }: ControlProps, now: number) {
  const groups: Record<Station, Entry[]> = { needs: [], running: [], ready: [], backlog: [], done: [] };
  const s = useApp.getState();
  const live = new Set(s.workspaces.map(w => w.id));
  const leads = new Map(Object.values(s.orchestrations).map(o => [o.leadWorkspaceId, o]));
  const children = new Set([...leads.values()].filter(o => live.has(o.leadWorkspaceId))
    .flatMap(o => o.parts.map(p => p.workspaceId)));
  const belongs = (w: { repoId: string }) => !repoId || w.repoId === repoId;
  for (const ws of s.workspaces.filter(belongs)) {
    const id = ws.id;
    const reason = reasonOf(s, ws);
    const split = leads.get(id);
    const goal = s.goals[id];
    const pr = s.prs[id];
    const summary = s.summaries[id];
    const approval = s.approvals.find(a => a.workspaceId === id && a.status === "pending");
    const run = sortedRuns(useToolbox.getState().runs).find(r => r.workspaceId === id);
    const toolbox = run && atWork(run) ? "Toolbox: " + (run.shipping ? "Opening a draft PR" : stateLabel[run.state]) : undefined;
    const station = stationFor({
      // A run plans and reviews outside the chat, so the workspace alone would read as idle.
      status: toolbox ? "running" : ws.status, reason: approval ? "approval" : reason, waiting: !!ws.afterWorkspaceId,
      split: split?.status, goal: goal?.status, changed: !!s.changes[id]?.length || ws.ahead > 0,
      pr: pr?.state, mergedAt: pr?.mergedAt,
    }, now);
    // Parts live under their lead. A blocked part must still surface its own action.
    if (!station || (children.has(id) && station !== "needs")) continue;
    const message = summary?.lastAssistantText || summary?.lastUserText || "";
    const since = approval?.createdAt ?? (station === "done" ? pr?.mergedAt :
      station === "running" && goal?.status === "running" ? goal.startedAt :
      split?.updatedAt ?? summary?.lastActivityTs) ?? ws.updatedAt;
    groups[station].push({
      id, ws, station, split, since, approval, message, name: ws.name, repo: repoName[ws.repoId], agent: agentLabel[ws.agent],
      problem: summary?.lastTurnError || split?.error || undefined,
      started: station === "running" ? (goal?.status === "running" ? goal.startedAt : summary?.turnStartedAt ?? undefined) : undefined,
      lastActivity: Math.max(summary?.lastActivityTs ?? 0, split?.updatedAt ?? 0, goal?.updatedAt ?? 0),
      progress: station === "running" ? progressFor(split?.parts, goal?.lastCheck ?? undefined, s.plans[id]?.items) : undefined,
      step: approval?.summary ?? toolbox ?? describeStep(station, reason, ws, split),
      failed: station === "needs" && (ws.status === "error" || !!ws.checksFailed || !!pr?.checks.failed ||
        goal?.status === "failed" || split?.status === "failed" || split?.parts.some(p => p.status === "failed") || (!!reason && reasonMeta(reason).tone === "text-bad")),
    });
  }
  for (const item of backlog.filter(i => belongs(i) && i.status === "queued").sort((a,b) => a.priority - b.priority || a.createdAt - b.createdAt)) {
    groups.backlog.push({ id: "queue-" + item.id, name: item.text, repo: repoName[item.repoId],
      agent: item.agent ? agentLabel[item.agent] : "Default agent", step: "Queued", station: "backlog",
      since: item.createdAt, queued: item, message: item.text });
  }
  for (const ws of archived.filter(belongs)) {
    if (live.has(ws.id) || !stationFor({ archivedAt: ws.updatedAt }, now)) continue;
    groups.done.push({ id: ws.id, name: ws.name, repo: repoName[ws.repoId], agent: agentLabel[ws.agent],
      station: "done", step: "Archived", message: "", since: ws.updatedAt, ws, archived: true });
  }
  groups.needs.sort((a, b) => Number(!!b.approval) - Number(!!a.approval));
  groups.done.sort((a,b) => b.since - a.since);
  return groups;
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-task]:enabled")];
  const current = (event.target as HTMLElement).closest("li")?.querySelector<HTMLElement>("[data-task]");
  if (!current) return;
  const index = buttons.indexOf(current);
  const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
  let next = buttons[index + (forward ? 1 : -1)];
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const x = current.closest("li")!.getBoundingClientRect().left;
    const candidates = forward ? buttons.slice(index + 1) : buttons.slice(0, index).reverse();
    // Compare row edges, not button padding. Stop at section boundaries so
    // a differently aligned card cannot skip an entire section.
    const section = current.closest("section");
    next = candidates.find(b => b.closest("section") !== section ||
      Math.abs(b.closest("li")!.getBoundingClientRect().left - x) < 12) ?? next;
  }
  event.preventDefault();
  next?.focus({ preventScroll: true });
  next?.closest("li")?.scrollIntoView({ block: "nearest" });
}

/** The page's opening sentence: what needs you, else what is running. */
export function headline(needs: number, running: number) {
  if (needs) return needs === 1 ? "1 thing needs you" : `${needs} things need you`;
  if (running) return running === 1 ? "1 agent is working" : `${running} agents are working`;
  return "Nothing needs you";
}

export function MissionControl(props: ControlProps) {
  // Stay responsive to the same inputs as the Inbox, without rerendering for every streamed token.
  useApp(useShallow(s => [s.workspaces, s.summaries, s.approvals, s.prs, s.changes, s.goals, s.reviews,
    s.usage, s.forecast, s.orchestrations, s.attemptGroups, s.settings, s.plans]));
  useToolbox(s => s.runs);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick(n => n+1), 15_000);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now();
  const groups = collect(props, now);
  const root = useRef<HTMLDivElement>(null);
  const coordinates = useRef(new Map<string, DOMRect>());
  const positions = useRef(new Map<string, { station: Station; since: number; node: HTMLElement }>());
  useLayoutEffect(() => {
    const last = positions.current;
    const next = new Map<string, { station: Station; since: number; node: HTMLElement }>();
    const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.current?.querySelectorAll<HTMLElement>("[data-entry]").forEach(node => {
      const id = node.dataset.entry!;
      const station = node.dataset.station as Station;
      const before = last.get(id);
      const since = before && before.station !== station ? now : before?.since ?? Number(node.dataset.since);
      next.set(id, { station, since, node });
      if (before && before.station !== station && motion) {
        if (station === "ready") node.querySelector("canvas")?.animate(
          [{ opacity: 0.4 }, { opacity: 1 }], { duration: 540, easing: "ease-out" });
        const rect = node.getBoundingClientRect();
        const origin = coordinates.current.get(id);
        if (origin) node.animate([{ transform: "translate(" + (origin.left - rect.left) + "px," + (origin.top - rect.top) + "px)" },
          { transform: "none" }], { duration: 170, easing: "ease-out" });
      }
    });
    positions.current = next;
    const remember = () => {
      coordinates.current = new Map([...next].map(([key, value]) => [key, value.node.getBoundingClientRect()]));
    };
    remember();
    const el = root.current;
    el?.addEventListener("scroll", remember, true);
    return () => el?.removeEventListener("scroll", remember, true);
  });
  const all = Object.values(groups).some(rows => rows.length);
  const section = (station: Station) => {
    const entries = groups[station];
    if (!entries.length) return null;
    return <section aria-label={stations[station]} className={"station station-" + station}>
      <h2>{stations[station]}</h2>
      <ul className="task-list">
        {entries.map(entry => {
          const previous = positions.current.get(entry.id);
          const since = previous ? previous.station === station ? previous.since : now : entry.since;
          return <Task key={entry.id} entry={entry} since={since} refresh={props.refresh} />;
        })}
      </ul>
    </section>;
  };
  const counts = [["needs", "Needs you"], ["running", "Running"], ["ready", "Review"], ["backlog", "Backlog"], ["done", "Done"]] as const;
  return <div ref={root} className="mission-control" onKeyDown={moveFocus}>
    <header className="mission-control-header">
      <h1>Mission control</h1>
      <div className="mission-control-controls">{props.controls}</div>
    </header>
    {all && !props.loading && <div className="mission-control-title">
      <PageTitle>{headline(groups.needs.length, groups.running.length)}</PageTitle>
      <div className="station-counts" aria-label="Workspace counts" role="group">
        {counts.map(([key, text]) => <button key={key} data-count={key} disabled={props.loading || !groups[key].length}
          aria-label={stations[key] + ", " + groups[key].length} onClick={() => {
            const first = root.current?.querySelector<HTMLButtonElement>(".station-" + key + " [data-task]");
            first?.focus({ preventScroll: true });
            first?.closest("li")?.scrollIntoView({ block: "nearest" });
          }}>
          <strong>{props.loading ? "–" : groups[key].length}</strong>{text}
        </button>)}
      </div>
    </div>}
    {props.loading ? <div className="p-6"><Skeleton label="Loading workspaces" /></div> :
      !all ? <div className="m-auto"><EmptyState>
        <SignalMatrix id="empty" signal="queued" />
        <h2 className="mb-1 mt-4 text-[24px] font-semibold tracking-tight text-fg">Nothing running or waiting</h2>
        <p className="mb-4">Start a chat and you can follow it from here.</p>
        <Button variant="primary" onClick={() => {
          if (props.repoId) useApp.setState({ newWorkspacePrefill: { repoId: props.repoId, prompt: "" } });
          useApp.getState().setNewWorkspaceOpen(true);
        }}>New chat</Button>
      </EmptyState></div> : <>
        {section("needs")}
        {(groups.running.length + groups.ready.length + groups.backlog.length + groups.done.length) > 0 && <div className="mission-control-rest">
          {section("running")}
          {section("ready")}
          {section("backlog")}
          {section("done")}
        </div>}
      </>}
  </div>;
}

const clocks = new Set<() => void>();
let secondTimer: number | undefined;
function subscribeClock(notify: () => void) {
  clocks.add(notify);
  secondTimer ??= window.setInterval(() => {
    if (!document.hidden) for (const notify of clocks) notify();
  }, 1000);
  return () => {
    clocks.delete(notify);
    if (!clocks.size) { clearInterval(secondTimer); secondTimer = undefined; }
  };
}
const clock = () => Math.floor(Date.now() / 1000) * 1000;

function Elapsed({ from }: { from: number }) {
  const now = useSyncExternalStore(subscribeClock, clock);
  return <time className="task-age" dateTime={new Date(from).toISOString()} title={"Started " + new Date(from).toLocaleString()}>
    {elapsed(from, now)}
  </time>;
}

function Task({ entry, since, refresh }: { entry: Entry; since: number; refresh: ControlProps["refresh"] }) {
  const { id, station, ws, queued, archived, split, approval } = entry;
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState(false);
  const [peek, setPeek] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pr = useApp(s => s.prs[id]);
  const files = useApp(s => s.changes[id]);
  const totals = diffTotals(files);
  const checks = pr ? pr.checks.passed + " passed, " + pr.checks.failed + " failed, " + pr.checks.pending + " pending"
    : ws?.checksFailed ? "Checks failed" : "No check results";
  const diff = files ? "+" + totals.additions + " −" + totals.deletions : "No diff loaded";
  const details = [entry.message, ws?.branch, ws && diff, ws && checks].filter(Boolean).join(" · ");
  const running = station === "running";
  const live = useApp(s => running && !!s.live[id]);
  const hasPlan = useApp(s => s.plans[id] !== undefined);
  useEffect(() => {
    if (running && !hasPlan) useApp.getState().ensurePlan(id);
  }, [id, running, hasPlan]);
  const signal: Signal = approval ? "waiting" : entry.failed ? "failed" : station === "needs" ? "waiting" :
    running ? "running" : station === "backlog" ? "queued" : "ready";
  const status = approval ? "Waiting for your OK" : running ? "Running" : entry.step;
  const progress = entry.progress;
  const progressText = progress && progress.done + " of " + progress.total + " " + progress.label;
  const age = timeAgo(since);
  const step = running && live ? "Writing a reply" : entry.step;
  const remote = useRemote(ws?.id ?? "", approval?.rule === "gitForce");
  const question = approval && approvalText(approval, !!remote?.startsWith("github.com/")).title;
  const subtitle = question ?? entry.problem ?? entry.message;
  const label = [entry.name, entry.repo, entry.agent, stations[station], status, step !== status ? step : "",
    running && entry.started ? elapsed(entry.started, Date.now()) + " elapsed" : age, progressText, details].filter(Boolean).join(", ");
  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); }
    catch (e) { useApp.getState().setError("Could not update " + entry.name + ". Check the workspace and retry. " + String(e)); }
    finally { setBusy(false); }
  };
  function open() {
    if (queued) return useApp.getState().openBacklog(queued.repoId);
    if (archived) return void act(async () => {
      if (!await confirmAction("Restore “" + entry.name + "” to open this workspace?", "Restore")) return;
      useApp.getState().upsertWorkspace(await api.restoreWorkspace(id));
      useApp.getState().select(id);
    });
    if (split?.parts.length) setParts(!parts);
    else useApp.getState().select(id);
  }
  const showParts = !!split?.parts.length;
  const source = <span className="task-source"><span className="truncate" title={entry.repo}>{entry.repo}</span>
    <span aria-hidden>·</span><span>{entry.agent}</span></span>;
  const stats = files?.length ? <DiffStat className="task-diff" {...totals} /> : null;
  const matrix = <SignalMatrix id={id} signal={signal} wide={running} lastActivity={entry.lastActivity} />;
  const title = <span className="task-title">{entry.name}</span>;
  const ageLabel = <span className="task-age">{age}</span>;
  return <li data-entry={id} data-station={station} data-since={since} data-signal={signal}
    className={running ? "agent-card" : "task-row"}>
    <button ref={button} type="button" data-task={id} disabled={busy} onClick={open}
      aria-label={(archived ? "Restore and open " : showParts ? (parts ? "Hide parts for " : "Show parts for ") : "") + label}
      aria-expanded={showParts ? parts : undefined}
      onMouseEnter={() => setPeek(true)} onMouseLeave={() => setPeek(false)}
      onFocus={() => setPeek(true)} onBlur={() => setPeek(false)} onKeyDown={e => { if (e.key === "Escape") setPeek(false); }}
      className="task-main">
      {running ? <>
        <span className="agent-top"><span className="task-status"><WorkingMark />{status === "Running" ? "Working" : status}</span>
          {entry.started ? <Elapsed from={entry.started} /> : <span className="task-age">Active {age === "now" ? age : age + " ago"}</span>}
        </span>
        {matrix}
        {title}
        <span className="task-meta">{source}{stats}</span>
        <span className="task-activity">{step}</span>
      </> : station === "needs" ? <>
        {matrix}
        <span className="task-copy">{title}
          {subtitle && <span title={subtitle} className="task-detail">{subtitle}</span>}
        </span>
        {source}
        <span className="task-status">{status}</span>
        {ageLabel}
      </> : <>
        {matrix}
        <span className="task-copy">{title}
          <span className="task-meta">{source}<span className="task-status">{status}</span>{stats}</span>
        </span>
        {ageLabel}
      </>}
    </button>
    {peek && button.current && <Peek anchor={button.current} entry={entry} details={details} />}
    <div className="task-actions">
      {running ? <>
        {progress && <span className="task-progress" aria-label={progress.label} role="progressbar"
          aria-valuenow={progress.done} aria-valuemin={0} aria-valuemax={progress.total} aria-valuetext={progressText}>
          <span>{progressText}</span>
          <span className="progress-track"><span style={{ width: 100 * progress.done / progress.total + "%" }} /></span>
        </span>}
        <Button title="Open workspace" aria-label={"Open workspace " + entry.name} onClick={() => useApp.getState().select(id)}>
          Open <ArrowUpRight className="size-3.5" />
        </Button>
      </> : approval ? <>
        <Button disabled={busy} onClick={() => void act(async () => {
          if (await confirmAction([question, readable(approval.summary), approval.detail.why].filter(Boolean).join("\n\n"), "Allow once")) {
            await useApp.getState().decideApproval(approval.id, "allow");
          }
        })}>Allow</Button>
        <Button disabled={busy} onClick={() => void act(() => useApp.getState().decideApproval(approval.id, "deny"))}>Don't allow</Button>
      </> : station === "needs" ? <Button onClick={() => useApp.getState().select(id)}>Open</Button>
      : station === "ready" ? <>
        <Button onClick={() => {
          useApp.getState().setView("review");
          void usePrReview.getState().open({ kind: "local", workspaceId: id });
        }}>Review</Button>
        <Button onClick={() => {
          useApp.getState().select(id);
          usePreview.getState().setTab(id, false);
          useApp.getState().setShipOpen(true);
        }}>Ship</Button>
      </> : queued ? <Button disabled={busy} onClick={() => void act(async () => {
        useApp.getState().upsertWorkspace(await backlogApi.startNow(queued.id));
        await refresh();
      })}>Start</Button>
      : split?.status === "proposed" ? <Button disabled={busy} onClick={() => void act(async () => {
        useApp.getState().upsertOrchestration(await orchestratorApi.start(split.id));
      })}>Start</Button>
      : archived ? <Button disabled={busy} onClick={open}>Restore</Button> : null}
      {showParts && !running && station !== "needs" && <Button onClick={() => useApp.getState().select(id)}>Open workspace</Button>}
    </div>
    {parts && split && <div className="task-parts mt-2 space-y-1 border-t border-line pt-2 text-[12px]">
      {split.parts.map(part => {
        const text = part.title + " · " + part.status;
        const partId = part.workspaceId;
        return partId && useApp.getState().workspaces.some(w => w.id === partId)
          ? <button key={part.id} className="block rounded px-2 py-1 text-left hover:bg-hover" onClick={() => useApp.getState().select(partId)}>{text}</button>
          : <p key={part.id} className="px-2 py-1 text-dim">{text}</p>;
      })}
    </div>}
  </li>;
}

function Peek({ anchor, entry, details }: { anchor: HTMLElement; entry: Entry; details: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const b = anchor.getBoundingClientRect();
      const above = b.top - el.offsetHeight - 8;
      el.style.top = Math.max(8, above >= 8 ? above : Math.min(b.bottom + 8, innerHeight - el.offsetHeight - 8)) + "px";
      el.style.left = Math.max(8, Math.min(b.left, innerWidth - el.offsetWidth - 8)) + "px";
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, details]);
  return createPortal(<div ref={ref} aria-hidden className="task-peek pointer-events-none fixed z-50 max-h-[calc(100vh-16px)] w-80 max-w-[90vw] overflow-hidden rounded-[14px] bg-raised p-3 text-[12px] shadow-pop [overflow-wrap:anywhere]">
    <div className="line-clamp-6 font-semibold">{entry.name}</div>
    <div className="line-clamp-3">{entry.step}</div>
    <div className="mt-1 line-clamp-3 text-dim">{entry.message}</div>
    <div className="mt-1 line-clamp-3 text-dim">{details.slice(entry.message.length).replace(/^ · /,"")}</div>
  </div>, document.body);
}
