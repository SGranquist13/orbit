// Every piece of work on one page: what it is for, what each agent is doing, and what it waits on.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronDown, ChevronRight, Ellipsis, GitPullRequest, Plus } from "lucide-react";
import { timeAgo } from "../lib/attention";
import { rangeBetween } from "../lib/bulk";
import { confirmAction } from "../lib/confirm";
import { api, backlogApi, orchestratorApi, taskApi, type BacklogItem, type OrchestrationPartStatus, type PrStatus, type Workspace } from "../lib/ipc";
import { elapsed, type Signal } from "../lib/matrix";
import { menuRow } from "../lib/menuRow";
import { openLink } from "../lib/openExternal";
import { broke } from "../lib/sidebar";
import { STATES, headline, shortGoal, type TaskState } from "../lib/tasks";
import { diffTotals, useApp } from "../stores/app";
import { usePreview } from "../stores/preview";
import { usePrReview } from "../stores/prReview";
import { collectTasks, inOrder, startTasks, useHeld, useTaskInputs, useTasks, type ChatView, type TaskDialogKind, type TaskView } from "../stores/tasks";
import { useToolbox } from "../stores/toolbox";
import { SignalMatrix } from "./SignalMatrix";
import { AgentIcon, Button, Dialog, DiffStat, IconButton, Menu, PageColumn, PageHeader, PageTitle, Skeleton, StatusDot, agentLabel, cn } from "./ui";
import "./tasks.css";

/** Queued backlog items and archived chats, refetched when they change. */
function useTaskSources() {
  const count = useApp((s) => s.workspaces.length);
  const [backlog, setBacklog] = useState<BacklogItem[] | null>(null);
  const [archived, setArchived] = useState<Workspace[] | null>(null);
  const refreshBacklog = useCallback(async () => {
    try {
      setBacklog(await backlogApi.list());
    } catch (e) {
      setBacklog((old) => old ?? []);
      useApp.getState().setError("Could not load the backlog. Reopen Tasks to retry. " + String(e));
    }
  }, []);
  useEffect(() => {
    void refreshBacklog();
    let off: (() => void) | undefined;
    let live = true;
    backlogApi.onChanged(() => void refreshBacklog()).then((u) => (live ? (off = u) : u()), (e) => {
      if (live) useApp.getState().setError("Couldn’t watch backlog changes. Reopen Tasks to retry. " + String(e));
    });
    return () => { live = false; off?.(); };
  }, [refreshBacklog]);
  useEffect(() => {
    let live = true;
    api.listArchivedWorkspaces().then((rows) => { if (live) setArchived(rows); }, (e) => {
      if (!live) return;
      setArchived((old) => old ?? []);
      useApp.getState().setError("Could not load archived chats. Reopen Tasks to retry. " + String(e));
    });
    return () => { live = false; };
  }, [count]);
  return { backlog, archived, refreshBacklog };
}

/** Pull requests, conflicts and what happened while you were away, kept fresh while the page is open. */
function useLiveFacts() {
  useEffect(() => {
    startTasks();
    let cancelled = false;
    const refresh = async () => {
      const s = useApp.getState();
      void useTasks.getState().refreshNews();
      void s.refreshForecast();
      for (const w of s.workspaces) {
        if (cancelled) return;
        await useApp.getState().refreshPr(w.id);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  // A turn that ends, or a chat that was opened, changes what counts as news.
  const turns = useApp((s) => s.workspaces.map((w) => `${s.summaries[w.id]?.lastTurnSeq ?? 0}:${w.seenSeq}`).join());
  useEffect(() => {
    const timer = window.setTimeout(() => void useTasks.getState().refreshNews(), 300);
    return () => clearTimeout(timer);
  }, [turns]);
}

function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.ctrlKey || e.metaKey) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-task-open]")];
  const current = (e.target as HTMLElement).closest("[data-task]")?.querySelector<HTMLElement>("[data-task-open]");
  if (!current || (e.target as HTMLElement).closest("[role=menu], [role=dialog]")) return;
  const next = rows[rows.indexOf(current) + (e.key === "ArrowDown" ? 1 : -1)];
  e.preventDefault();
  next?.focus({ preventScroll: true });
  next?.closest("[data-task]")?.scrollIntoView({ block: "nearest" });
}

export function Tasks() {
  useTaskInputs();
  useLiveFacts();
  const { backlog, archived, refreshBacklog } = useTaskSources();
  const repos = useApp((s) => s.repos);
  const [chosen, setChosen] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(timer);
  }, []);
  // The filter of a project that has since been removed no longer applies.
  const repoId = repos.some((r) => r.id === chosen) ? chosen : "";
  const all = collectTasks({ backlog: backlog ?? [], archived: archived ?? [] });
  const tasks = all.filter((t) => !repoId || t.repoId === repoId || t.chats.some((c) => c.ws.repoId === repoId));
  const loading = !backlog || !archived;
  const count = (state: TaskState) => tasks.filter((t) => t.state === state).length;
  const order = STATES.flatMap((s) => inOrder(tasks, s.id));
  const names = useMemo(() => Object.fromEntries(repos.map((r) => [r.id, r.name])), [repos]);
  const ready = count("review");
  const held = useHeld();
  // Only worth saying when there is something to hold.
  const automatic = useApp((s) => s.routines.some((r) => r.enabled && r.schedule.kind !== "once") || !!s.settings?.backlogAutoStart || Object.values(s.orchestrations).some((o) => o.status === "running"));
  const dialog = useTasks((s) => s.dialog);
  const asked = dialog && all.find((t) => t.id === dialog.id);

  const newChat = () => {
    if (repoId) useApp.setState({ newWorkspacePrefill: { repoId, prompt: "" } });
    useApp.getState().setNewWorkspaceOpen(true);
  };
  // Ctrl or Shift picks tasks for a bulk action instead of opening one.
  const pick = (task: TaskView, e: MouseEvent) => {
    const s = useApp.getState();
    const ids = (t: TaskView) => t.chats.map((c) => c.ws.id);
    if (!task.chats.length || !(e.shiftKey || e.ctrlKey || e.metaKey)) return false;
    if (e.shiftKey) {
      const flat = order.flatMap(ids);
      s.setBulk([...new Set([...s.bulk, ...rangeBetween(flat, s.bulkAnchor, ids(task)[0]), ...ids(task)])], ids(task)[0]);
    } else {
      const on = ids(task).every((id) => s.bulk.includes(id));
      s.setBulk(on ? s.bulk.filter((id) => !ids(task).includes(id)) : [...new Set([...s.bulk, ...ids(task)])], ids(task)[0]);
    }
    return true;
  };

  return (
    <div data-testid="tasks" className="flex min-h-0 min-w-0 flex-1 flex-col" onKeyDown={moveFocus}>
      <PageHeader title="Tasks">
        <select aria-label="Project" value={repoId} onChange={(e) => setChosen(e.target.value)} className="h-8 max-w-48 rounded-lg bg-panel px-2 text-[13px] text-fg">
          <option value="">All projects</option>
          {repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <Button variant="outline" onClick={newChat}><Plus className="size-4" />New chat</Button>
      </PageHeader>
      <PageColumn scroll className="pt-3">
        {loading ? <Skeleton label="Loading tasks" /> : <>
          <PageTitle sub={!tasks.length ? "Start a chat and you can follow it from here." : ready ? `${ready} ready to review.` : undefined}>
            {headline(count("needs"), count("working"))}
          </PageTitle>
          {held && automatic && <p data-tasks-held className="mt-1 text-[13px] text-dim">
            {held}, so Orbit starts nothing by itself. Chats you start are not held.{" "}
            <button className="font-medium underline-offset-2 hover:text-fg hover:underline" onClick={() => useApp.getState().openSettingsAt("inbox:attentionLimit")}>Change the limit</button>
          </p>}
          {STATES.map(({ id, label }) => {
            const rows = inOrder(tasks, id);
            if (!rows.length) return null;
            const folded = id === "done" && !showDone;
            return (
              <section key={id} aria-label={label} data-tasks-state={id} className="mt-6">
                <h2 className="mb-2 px-1 text-[13px] text-mute">
                  {id === "done"
                    ? <button className="flex items-center gap-1 rounded hover:text-fg" aria-expanded={!folded} onClick={() => setShowDone(!showDone)}>
                      {folded ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}{label} <span className="tabular-nums">{rows.length}</span>
                    </button>
                    : <>{label} <span className="tabular-nums">{rows.length}</span></>}
                </h2>
                {!folded && <ul className="space-y-2">{rows.map((t) => (
                  <TaskCard key={t.id} task={t} all={all} repoName={names[t.repoId]} main={id === "needs" && t === rows[0]} pick={pick} refreshBacklog={refreshBacklog} />
                ))}</ul>}
              </section>
            );
          })}
        </>}
      </PageColumn>
      {dialog && asked && <TaskDialog key={dialog.id + dialog.kind} kind={dialog.kind} task={asked} all={all} onClose={() => useTasks.setState({ dialog: null })} />}
    </div>
  );
}

const signals: Record<TaskState, Signal> = { needs: "waiting", working: "running", blocked: "queued", review: "ready", stopped: "queued", todo: "queued", done: "ready" };

/** Opens a chat where it can be dealt with: one that waits on you in the queue, any other by itself. */
function openChat(chat: ChatView) {
  const s = useApp.getState();
  if (chat.reason === "toolbox" && chat.toolboxRun) return useToolbox.getState().openRun(chat.toolboxRun);
  if (chat.state !== "needs") return s.select(chat.ws.id);
  s.setView("inbox");
  s.openInboxThread(chat.ws.id);
}

function Elapsed({ from }: { from: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, []);
  return <time title={"Started " + new Date(from).toLocaleString()}>{elapsed(from, now)}</time>;
}

function PrChip({ pr }: { pr: PrStatus }) {
  const tone = pr.state === "MERGED" ? "bg-merged" : pr.state === "CLOSED" ? "bg-line-strong" : pr.checks.failed ? "bg-bad" : pr.checks.pending ? "bg-run" : pr.checks.passed ? "bg-ok" : "bg-line-strong";
  const said = pr.state !== "OPEN" ? pr.state.toLowerCase() : pr.checks.failed ? "checks failing" : pr.checks.pending ? "checks running" : pr.checks.passed ? "checks passed" : "no checks";
  return (
    <button className="relative inline-flex shrink-0 items-center gap-1 rounded tabular-nums hover:text-fg" aria-label={`Open pull request ${pr.number} on GitHub, ${said}`} title={`${pr.title}\n${said}`}
      onClick={() => void openLink(pr.url)}>
      <GitPullRequest className="size-3.5" />#{pr.number}<span className={cn("size-1.5 rounded-full", tone)} />
    </button>
  );
}

function TaskCard({ task, all, repoName, main, pick, refreshBacklog }: {
  task: TaskView;
  all: TaskView[];
  repoName: string | undefined;
  /** The first thing to deal with: the page's one primary button. */
  main: boolean;
  pick: (task: TaskView, e: MouseEvent) => boolean;
  refreshBacklog: () => Promise<void>;
}) {
  const { state, lead, chats, queued, compare, split } = task;
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const bulk = useApp((s) => s.bulk);
  const changes = useApp(useShallow((s) => chats.map((c) => s.changes[c.ws.id])));
  const totals = changes.map(diffTotals).reduce((a, b) => ({ additions: a.additions + b.additions, deletions: a.deletions + b.deletions }), { additions: 0, deletions: 0 });
  const agents = [...new Set(chats.map((c) => c.ws.agent))];
  const failed = state === "needs" && !!lead && broke(lead.ws, lead.reason);
  const picked = chats.length > 0 && chats.every((c) => bulk.includes(c.ws.id));
  const prs = chats.flatMap((c) => (c.pr && c.pr.state !== "CLOSED" ? [c.pr] : []));
  const progress = lead?.progress;
  const working = chats.find((c) => c.state === "working" && c.started);
  const label = STATES.find((s) => s.id === state)!.label;

  useEffect(() => {
    for (const c of chats) if (c.state === "working" && useApp.getState().plans[c.ws.id] === undefined) useApp.getState().ensurePlan(c.ws.id);
  }, [chats.map((c) => c.ws.id + c.state).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await work(); }
    catch (e) { useApp.getState().setError(`Could not update “${shortGoal(task.goal)}”. ${String(e)}`); }
    finally { setBusy(false); }
  };
  const restore = () => void act(async () => {
    const ws = task.archived[0];
    if (!ws || !await confirmAction(`Restore “${ws.name}” to open this chat?`, "Restore")) return;
    useApp.getState().upsertWorkspace(await api.restoreWorkspace(ws.id));
    useApp.getState().select(ws.id);
  });
  const open = () => {
    if (queued) return useApp.getState().openBacklog(queued.repoId);
    if (compare && lead?.state !== "needs") return useApp.getState().openAttempts(compare.id);
    if (lead) openChat(lead);
    else restore();
  };
  const review = () => {
    if (!lead) return;
    useApp.getState().setView("review");
    void usePrReview.getState().open({ kind: "local", workspaceId: lead.ws.id });
  };
  const ship = () => {
    if (!lead) return;
    useApp.getState().select(lead.ws.id);
    usePreview.getState().setTab(lead.ws.id, false);
    useApp.getState().setShipOpen(true);
  };

  // The one likely next step; everything else is a click on the task or in its menu.
  const next = queued ? { label: "Start", run: () => void act(async () => { useApp.getState().upsertWorkspace(await backlogApi.startNow(queued.id)); await refreshBacklog(); }) }
    : split?.status === "proposed" && state === "todo" ? { label: "Start", run: () => void act(async () => useApp.getState().upsertOrchestration(await orchestratorApi.start(split.id))) }
    : state === "needs" ? compare && lead?.state !== "needs" ? { label: "Compare", run: open } : { label: lead?.reason === "approval" || lead?.reason === "question" || lead?.reason === "goalBlocked" ? "Answer" : lead?.reason === "toolbox" ? "Open run" : "Open", run: open }
    : state === "review" ? totals.additions + totals.deletions || lead?.pr ? { label: "Review", run: review } : { label: "Read", run: open }
    : !chats.length ? { label: "Restore", run: restore }
    : null;

  return (
    <li data-task={task.id} data-task-state={state} data-signal={failed ? "failed" : signals[state]}
      className={cn("group relative flex gap-3.5 rounded-2xl bg-panel p-3.5", picked && "outline-2 outline-accent", state === "done" && "py-2.5")}>
      <SignalMatrix id={task.id} signal={failed ? "failed" : signals[state]} lastActivity={task.since} />
      <div className="min-w-0 flex-1">
        {/* Covers the card, so a click anywhere but on a button opens the task. */}
        <button data-task-open disabled={busy} title={task.goal} aria-label={`${task.goal}. ${label}. ${task.detail}`} aria-pressed={picked || undefined}
          onClick={(e) => { if (!pick(task, e)) open(); }}
          className={cn("block w-full text-left text-[14px] font-medium leading-snug [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-2xl hover:after:bg-hover/40 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent", state === "done" ? "line-clamp-1 text-dim" : "line-clamp-2 text-fg")}>
          {task.goal}
        </button>
        <p data-task-detail title={task.detail} className={cn("mt-1 line-clamp-2 text-[13px] [overflow-wrap:anywhere]", failed ? "text-bad" : state === "needs" ? "text-fg" : "text-dim")}>{task.detail}</p>
        {task.blockers.filter((b) => b.text !== task.detail).map((b) => (
          <p key={b.kind + b.text} data-task-blocker={b.kind} title={b.files?.join("\n")} className="mt-1 text-[13px] text-dim [overflow-wrap:anywhere]">{b.text}</p>
        ))}
        {task.holdsUp.length > 0 && <p data-task-holds className="mt-1 text-[13px] font-medium text-fg">Holding up {task.holdsUp.length === 1 ? `“${shortGoal(all.find((t) => t.id === task.holdsUp[0])?.goal ?? "1 task")}”` : `${task.holdsUp.length} other tasks`}</p>}
        {task.catchUp && <p data-task-news className="mt-1 text-[13px] text-dim">Since you were last here: {task.catchUp}</p>}
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-mute">
          <span className="min-w-0 max-w-48 truncate" title={repoName}>{repoName}</span>
          {chats.length === 1 && <span className="inline-flex items-center gap-1.5"><AgentIcon agent={agents[0]} className="size-3" />{agentLabel[agents[0]]}</span>}
          {chats.length > 1 && <span className="inline-flex items-center gap-1.5">{agents.map((a) => <AgentIcon key={a} agent={a} className="size-3" />)}{chats.length} chats</span>}
          {chats.length > 0 && task.archived.length > 0 && <span>{task.archived.length} archived</span>}
          {chats.length < 2 && prs.map((pr) => <PrChip key={pr.number} pr={pr} />)}
          <DiffStat {...totals} />
          {progress && <span role="progressbar" aria-label={progress.label} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="inline-flex items-center gap-2 tabular-nums">
            <span className="h-1 w-16 overflow-hidden rounded-full bg-line-strong"><span className="block h-full rounded-full bg-run" style={{ width: `${100 * progress.done / progress.total}%` }} /></span>
            {progress.done} of {progress.total} {progress.label}
          </span>}
        </div>
        {chats.length > 1 && <ul className="relative mt-2 space-y-0.5 border-t border-line pt-2">
          {chats.map((c) => <ChatLine key={c.ws.id} chat={c} task={task} />)}
        </ul>}
      </div>
      <div className="relative flex shrink-0 flex-col items-end justify-between gap-2">
        <div className="flex items-center gap-1">
          {next && <Button variant={main ? "primary" : "outline"} disabled={busy} onClick={next.run}>{next.label}</Button>}
          {!queued && chats.length > 0 && <div className="relative">
            <IconButton label="Task actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis className="size-4" /></IconButton>
            {menu && <TaskMenu task={task} all={all} onClose={() => setMenu(false)} onShip={state === "review" ? ship : undefined} act={act} />}
          </div>}
        </div>
        <span className="text-[12px] tabular-nums text-mute">{working?.started ? <Elapsed from={working.started} /> : timeAgo(task.since)}</span>
      </div>
    </li>
  );
}

const PART: Record<OrchestrationPartStatus, string> = {
  waiting: "Waiting for its turn", running: "Working", reviewing: "Being reviewed", review: "Finished, ready to merge", merging: "Merging", merged: "Merged into the lead", failed: "Failed", cancelled: "Cancelled",
};

function ChatLine({ chat, task }: { chat: ChatView; task: TaskView }) {
  const { ws, state, pr } = chat;
  const part = task.split?.parts.find((p) => p.workspaceId === ws.id);
  const reviewer = task.split?.parts.find((p) => p.reviewerWorkspaceId === ws.id);
  // Chats Orbit made together (parts, attempts) belong together; only the others can leave.
  const fixed = !!part || !!reviewer || !!ws.attemptGroup || task.split?.leadWorkspaceId === ws.id;
  const said = state ? chat.detail : part ? PART[part.status] : "Done";
  return (
    <li data-task-chat={ws.id} className="group/chat flex min-h-7 items-center gap-2 rounded-lg px-1.5 text-[13px] hover:bg-hover">
      <StatusDot status={state === "needs" && broke(ws, chat.reason) ? "error" : state === "working" ? "running" : "idle"} needsYou={state === "needs" && !broke(ws, chat.reason)} />
      <AgentIcon agent={ws.agent} className="size-3" />
      <button className="flex min-w-0 flex-1 items-baseline gap-2 text-left" title={`${ws.name}\n${said}`} onClick={() => openChat(chat)}>
        <span className="max-w-[45%] shrink-0 truncate text-fg">{ws.name}</span>
        <span className={cn("min-w-0 truncate", state === "needs" ? "text-fg" : "text-mute")}>{said}</span>
      </button>
      {pr && pr.state !== "CLOSED" && <span className="text-[12px] text-mute"><PrChip pr={pr} /></span>}
      {!fixed && <button className="shrink-0 rounded px-1 text-[12px] text-mute opacity-0 hover:text-fg focus-visible:opacity-100 group-hover/chat:opacity-100" title="Give this chat a task of its own"
        onClick={() => void useTasks.getState().change(() => taskApi.separate(ws.id))}>Separate</button>}
    </li>
  );
}

function TaskMenu({ task, all, onClose, onShip, act }: {
  task: TaskView; all: TaskView[]; onClose: () => void; onShip?: () => void; act: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const others = all.some((t) => t.id !== task.id && t.chats.length > 0);
  const dismissable = task.chats.filter((c) => c.reason && c.reason !== "approval" && c.reason !== "toolbox" || c.state === "review" || c.state === "stopped");
  const ask = (kind: TaskDialogKind) => useTasks.setState({ dialog: { id: task.id, kind } });
  const item = (label: string, run: () => void, disabled = false) => <button role="menuitem" className={menuRow} disabled={disabled} onClick={() => { onClose(); run(); }}>{label}</button>;
  return <>
    <div className="fixed inset-0 z-10" onMouseDown={onClose} />
    <Menu aria-label="Task actions" onDismiss={onClose} className="absolute right-0 top-full z-20 mt-1 w-[230px] rounded-[14px] bg-raised p-2 shadow-pop">
      {onShip && item("Ship…", onShip)}
      {item("Add a chat to this task", () => {
        useApp.setState({ newWorkspacePrefill: { repoId: task.repoId, prompt: "", task: { id: task.id, goal: task.goal } } });
        useApp.getState().setNewWorkspaceOpen(true);
      })}
      {item("Edit goal…", () => ask("goal"))}
      {item("Combine with another task…", () => ask("combine"), !others)}
      {task.blockers.some((b) => b.kind === "mark") ? item("No longer waiting", () => void useTasks.getState().change(() => taskApi.setWaitsOn(task.id, null))) : item("Waiting for another task…", () => ask("waits"), !others)}
      {item("Put away until something new", () => void act(async () => { for (const c of dismissable) await useApp.getState().dismiss(c.ws.id); }), !dismissable.length)}
    </Menu>
  </>;
}

function TaskDialog({ kind, task, all, onClose }: { kind: TaskDialogKind; task: TaskView; all: TaskView[]; onClose: () => void }) {
  const [goal, setGoal] = useState(task.goal);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.select(), []);
  const others = all.filter((t) => t.id !== task.id && t.chats.length > 0 && t.state !== "done");
  const finish = async (work: () => Promise<unknown>) => { if (await useTasks.getState().change(work)) onClose(); };
  const choose = (other: TaskView) => void finish(() => kind === "waits"
    ? taskApi.setWaitsOn(task.id, other.id)
    : taskApi.addChats(task.id, [...other.chats.map((c) => c.ws.id), ...other.archived.map((w) => w.id)], task.goal));
  return (
    <Dialog aria-label={kind === "goal" ? "Edit goal" : kind === "waits" ? "Waiting for" : "Combine tasks"} onDismiss={onClose} className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
      <div className="flex max-h-full w-full max-w-[480px] flex-col rounded-2xl bg-raised p-5 shadow-pop">
        <h2 className="text-[15px] font-semibold">{kind === "goal" ? "What is this task for?" : kind === "waits" ? "What is this task waiting for?" : "Combine with which task?"}</h2>
        <p className="mt-1 text-[13px] text-mute">{kind === "goal" ? "Leave it empty to show your first message again." : kind === "waits" ? "It shows as blocked until that task is done. Nothing is paused." : "Its chats move into this task, which keeps its goal. You can separate them again."}</p>
        {kind === "goal" ? <form className="mt-4" onSubmit={(e) => { e.preventDefault(); void finish(() => taskApi.setGoal(task.id, goal)); }}>
          <textarea ref={field} aria-label="Goal" rows={4} maxLength={500} value={goal} onChange={(e) => setGoal(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
            className="w-full resize-none rounded-xl border border-line-strong bg-panel p-3 text-[14px] text-fg focus:border-mute focus:outline-none" />
          <div className="mt-3 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit">Save</Button></div>
        </form> : <>
          <ul className="mt-3 min-h-0 overflow-y-auto">
            {others.map((t) => <li key={t.id}><button className="w-full rounded-lg px-3 py-2 text-left text-[13px] text-fg hover:bg-hover" onClick={() => choose(t)}>
              <span className="line-clamp-2">{t.goal}</span><span className="text-[12px] text-mute">{STATES.find((s) => s.id === t.state)!.label}</span>
            </button></li>)}
            {!others.length && <li className="px-3 py-2 text-[13px] text-mute">There is no other open task.</li>}
          </ul>
          <div className="mt-3 flex justify-end"><Button onClick={onClose}>Cancel</Button></div>
        </>}
      </div>
    </Dialog>
  );
}
