// Tasks as the UI shows them: chats grouped by the task they belong to, with one derived state each.
// Only the goal and a "waits on" mark are saved (Rust: tasks.rs); everything else is worked out here.
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { formatSnooze, isSnoozed, urgency, type Reason } from "../lib/attention";
import { attemptsReady } from "../lib/attempts";
import { conflictPeers, mergeOrder } from "../lib/forecast";
import { taskApi, type Approval, type AttemptGroup, type BacklogItem, type ChatNews, type OrchestrationView, type PrStatus, type TaskRow, type Workspace } from "../lib/ipc";
import { progressFor, type Progress } from "../lib/matrix";
import { reasonText } from "../lib/reasonText";
import { catchUp, chatState, heldBecause, holds, waitingCount, prLine, purpose, recentlyArchived, shortGoal, taskState, waitsFor, type TaskState } from "../lib/tasks";
import { atWork, stateLabel } from "../lib/toolbox/view";
import { actionFailure } from "../lib/actionErrors";
import { diffTotals, useApp } from "./app";
import { reasonOf } from "./bulk";
import { sortedRuns, useToolbox } from "./toolbox";

export type TaskDialogKind = "goal" | "combine" | "waits";

interface TasksStore {
  /** A question about one task, open over the Tasks page. */
  dialog: { id: string; kind: TaskDialogKind } | null;
  rows: Record<string, TaskRow>;
  news: Record<string, ChatNews>;
  refresh: () => Promise<void>;
  refreshNews: () => Promise<void>;
  /** Runs a change to a task; false, with the error shown, when it failed. */
  /** Tasks waiting for you, as last counted; null until the first count. */
  waiting: number | null;
  change: (work: () => Promise<unknown>) => Promise<boolean>;
}

export const useTasks = create<TasksStore>((set, get) => ({
  dialog: null,
  waiting: null,
  rows: {},
  news: {},
  refresh: async () => {
    const rows = await taskApi.list();
    set({ rows: Object.fromEntries(rows.map((r) => [r.id, r])) });
  },
  refreshNews: async () => {
    try {
      set({ news: Object.fromEntries((await taskApi.news()).map((n) => [n.workspaceId, n])) });
    } catch {
      // Catch-up is a hint; the states on the page don't depend on it.
    }
  },
  change: async (work) => {
    try {
      await work();
      await get().refresh();
      return true;
    } catch (e) {
      useApp.getState().setError(actionFailure("Couldn’t change the task.", e, "Nothing was changed."));
      return false;
    }
  },
}));

let watching: Promise<unknown> | undefined;
/** Loads what is saved about tasks and keeps it current; once per app run. */
export function startTasks() {
  watching ??= taskApi.onChanged(() => void useTasks.getState().refresh().catch(() => {}))
    .then(() => useTasks.getState().refresh())
    .catch((e) => {
      watching = undefined;
      useApp.getState().setError(actionFailure("Couldn’t load tasks.", e, "Reopen Tasks to try again."));
    });
  counting ??= countWaiting();
}

let counting: (() => void) | undefined;
/** Keeps the number of tasks that wait for you current, here and in the backend, which holds its own work at the limit. */
function countWaiting() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let told = "";
  const count = async () => {
    timer = undefined;
    const limit = useApp.getState().settings?.attentionLimit;
    if (limit === undefined) return;
    const waiting = waitingCount(collectTasks());
    if (useTasks.getState().waiting !== waiting) useTasks.setState({ waiting });
    // A new limit counts too: raising it lets held work go on.
    const now = `${waiting}/${limit}`;
    if (now === told) return;
    told = now;
    try { await taskApi.waiting(waiting); }
    catch { told = ""; }
  };
  // At most once a second, also while agents are writing.
  const soon = () => { timer ??= setTimeout(() => void count(), 1000); };
  const off = [useApp.subscribe(soon), useToolbox.subscribe(soon), useTasks.subscribe((s, old) => { if (s.rows !== old.rows) soon(); })];
  // A snooze runs out without anything changing.
  const tick = setInterval(soon, 60_000);
  soon();
  return () => { off.forEach((stop) => stop()); clearInterval(tick); clearTimeout(timer); };
}

/** Why Orbit holds back the work it would start by itself ("5 tasks wait for you"), or null while it holds nothing. */
export function useHeld() {
  const waiting = useTasks((s) => s.waiting);
  const limit = useApp((s) => s.settings?.attentionLimit);
  return holds(waiting, limit) ? heldBecause(waiting!) : null;
}

/** Everything `collectTasks` reads, without rerendering for every streamed token. */
export function useTaskInputs() {
  useApp(useShallow((s) => [s.workspaces, s.summaries, s.approvals, s.prs, s.changes, s.goals, s.reviews,
    s.usage, s.forecast, s.orchestrations, s.attemptGroups, s.settings, s.plans]));
  useApp((s) => s.workspaces.map((w) => (s.live[w.id] ? "1" : "0")).join(""));
  useToolbox((s) => s.runs);
  useTasks();
}

export const taskIdOf = (ws: Pick<Workspace, "id" | "taskId">) => ws.taskId ?? ws.id;

export interface ChatView {
  ws: Workspace;
  state: TaskState | null;
  waits: "answer" | "review" | null;
  reason: Reason | null;
  approval?: Approval;
  /** What it is doing, asking or left behind, in one line. */
  detail: string;
  started?: number;
  progress?: Progress;
  pr?: PrStatus | null;
  toolboxRun?: string;
}

/** Something that holds a task up, or will. */
export interface Blocker {
  kind: "after" | "mark" | "conflict";
  /** The task behind it; missing when it is this same task or no longer exists. */
  taskId?: string;
  text: string;
  /** The files, for a conflict. */
  files?: string[];
}

export interface TaskView {
  id: string;
  goal: string;
  /** The goal was worded by the user, not taken from the first message. */
  edited: boolean;
  repoId: string;
  state: TaskState;
  /** The chat that decides the state: what a click opens. */
  lead?: ChatView;
  detail: string;
  chats: ChatView[];
  archived: Workspace[];
  blockers: Blocker[];
  /** Tasks that can't go on until this one is through. */
  holdsUp: string[];
  /** What it wants from you now, if anything. */
  waits: "answer" | "review" | null;
  catchUp: string | null;
  since: number;
  waitsOn: string | null;
  split?: OrchestrationView;
  compare?: AttemptGroup;
  queued?: BacklogItem;
}

/** Why the next part of a split has not started, when the limit is the reason. */
function partsHeld(split: OrchestrationView, limit: number | undefined) {
  const { waiting } = useTasks.getState();
  const next = split.parts.some((p) => p.status === "waiting" && p.dependsOn.every((d) => split.parts.find((x) => x.idx === d)?.status === "merged"));
  return next && split.parts.some((p) => p.workspaceId) && holds(waiting, limit) ? `Next part on hold: ${heldBecause(waiting!)}` : null;
}

type App = ReturnType<typeof useApp.getState>;

function viewOf(s: App, ws: Workspace, parts: Set<string>): ChatView {
  const id = ws.id;
  const summary = s.summaries[id];
  const goal = s.goals[id];
  const pr = s.prs[id];
  const split = Object.values(s.orchestrations).find((o) => o.leadWorkspaceId === id);
  const approval = s.approvals.find((a) => a.workspaceId === id && a.status === "pending");
  const run = sortedRuns(useToolbox.getState().runs).find((r) => r.workspaceId === id);
  const reason: Reason | null = approval ? "approval" : reasonOf(s, ws);
  const toolboxWorking = !!run && atWork(run);
  const changed = !!s.changes[id]?.length;
  const facts = { ws, reason, summary, pr, goal: goal?.status, split: split?.status, part: parts.has(id), changed, toolboxWorking };
  const state = chatState(facts);
  // Attempts are compared together, once all have finished.
  const attemptRunning = !!ws.attemptGroup && s.attemptGroups[ws.attemptGroup]?.status === "running";
  const plan = s.plans[id]?.items;
  const step = plan?.findIndex((i) => i.status === "inProgress") ?? -1;

  let detail = "";
  if (state === "needs") detail = reasonText(ws, summary, reason, approval) + (approval && !approval.summary.includes("\n") ? ` ${approval.summary}` : "");
  else if (state === "working") {
    const doing = s.live[id] ? "Writing a reply" : summary?.doing || (summary?.turnStartedAt ? "Thinking" : "Working");
    const active = split?.parts.filter((p) => ["running", "reviewing", "merging"].includes(p.status)) ?? [];
    detail = toolboxWorking && run ? `Agent Toolbox: ${run.shipping ? "opening a draft pull request" : stateLabel[run.state].toLowerCase()}`
      : split?.status === "planning" ? "Planning how to split the work"
      : split?.status === "merging" ? "Merging the parts"
      : split?.status === "running" && ws.status !== "running" ? partsHeld(split, s.settings?.attentionLimit) ?? (active.length ? `${active.length} of ${split.parts.length} parts at work` : "Getting the next part ready")
      : plan && step >= 0 ? `${doing}. Step ${step + 1} of ${plan.length}: ${plan[step].text}` : doing;
  } else if (state === "review") detail = pr?.state === "OPEN" ? prLine(pr) : changed || ws.ahead > 0 ? "Finished, with changes you haven’t shipped" : "Finished, and you haven’t read it yet";
  else if (state === "stopped") detail = goal?.status === "paused" ? `Goal paused${goal.reason ? `: ${goal.reason}` : ""}` : "Stopped before it finished";
  else if (state === "todo") detail = split?.status === "proposed" ? `Plan ready: ${split.parts.length} parts to start` : "No message sent yet";
  else if (state === "done") detail = pr?.state === "MERGED" ? prLine(pr) : changed ? "Put away, with changes you didn’t ship" : "Finished, nothing left to ship";
  if (isSnoozed(ws) && state !== "working") detail = `Snoozed until ${formatSnooze(ws.snoozedUntil)}. ${detail}`;

  return {
    ws, state, waits: attemptRunning && state !== "needs" ? null : waitsFor(facts, state), reason, approval, detail, pr, toolboxRun: run?.id,
    started: state === "working" ? (goal?.status === "running" ? goal.startedAt : summary?.turnStartedAt ?? undefined) : undefined,
    progress: state === "working" ? progressFor(split?.parts, goal?.lastCheck ?? undefined, plan) : undefined,
  };
}

/** Every task, in the order the page shows them. Backlog items that wait to start are tasks too. */
export function collectTasks(extra: { backlog?: BacklogItem[]; archived?: Workspace[] } = {}, now = Date.now()): TaskView[] {
  const s = useApp.getState();
  const { rows, news } = useTasks.getState();
  const live = new Set(s.workspaces.map((w) => w.id));
  const splits = Object.values(s.orchestrations).filter((o) => live.has(o.leadWorkspaceId));
  const parts = new Set(splits.flatMap((o) => o.parts.flatMap((p) => [p.workspaceId, p.reviewerWorkspaceId])).filter((id): id is string => !!id));
  const byTask = new Map<string, { live: Workspace[]; archived: Workspace[] }>();
  const bucket = (ws: Workspace) => {
    const id = taskIdOf(ws);
    if (!byTask.has(id)) byTask.set(id, { live: [], archived: [] });
    return byTask.get(id)!;
  };
  for (const ws of s.workspaces) bucket(ws).live.push(ws);
  for (const ws of extra.archived ?? []) if (!live.has(ws.id)) bucket(ws).archived.push(ws);

  const tasks: TaskView[] = [];
  for (const [id, group] of byTask) {
    if (!group.live.length && !group.archived.some((w) => recentlyArchived(w, now))) continue;
    // Oldest first: the chat a task started with says what it is for.
    const order = [...group.live].sort((a, b) => Number(parts.has(a.id)) - Number(parts.has(b.id)) || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const chats = order.map((ws) => viewOf(s, ws, parts));
    const first = order[0] ?? group.archived[group.archived.length - 1];
    const attempts = first.attemptGroup ? s.attemptGroups[first.attemptGroup] : undefined;
    const split = splits.find((o) => order.some((w) => w.id === o.leadWorkspaceId));
    const compare = attempts?.status === "running" && attemptsReady(attempts.attempts) ? attempts : undefined;
    const asked = split?.prompt ?? attempts?.prompt;
    const goal = rows[id]?.goal ?? (asked ? asked.replace(/\s+/g, " ").trim() : purpose(first, s.summaries[first.id], s.goals[first.id]));
    let state = !chats.length ? "done" : taskState(chats.map((c) => c.state));
    if (compare && state !== "needs" && state !== "working") state = "needs";
    const lead = chats.find((c) => c.state === state) ?? chats[0];
    const moved = Math.max(0, ...order.map((w) => s.summaries[w.id]?.lastActivityTs || w.updatedAt));
    tasks.push({
      id, goal, edited: !!rows[id]?.goal, repoId: first.repoId, state, lead, chats, archived: group.archived, split, compare,
      detail: compare && state === "needs" && lead?.state !== "needs" ? `${compare.attempts.length} attempts are ready to compare` : lead?.detail ?? "Archived",
      waits: compare || chats.some((c) => c.waits === "answer") ? "answer" : chats.some((c) => c.waits) ? "review" : null,
      blockers: [], holdsUp: [], waitsOn: rows[id]?.waitsOn ?? null,
      catchUp: catchUp(chats.map((c) => ({ news: news[c.ws.id], pr: c.pr, seenAt: c.ws.seenAt ?? 0 }))),
      since: lead?.approval?.createdAt ?? (chats.length ? moved : first.updatedAt),
    });
  }

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const nameOf = (t: TaskView) => `“${shortGoal(t.goal)}”`;
  const taskOfChat = (chat: string) => tasks.find((t) => t.chats.some((c) => c.ws.id === chat));
  for (const t of tasks) {
    for (const c of t.chats) {
      if (c.ws.afterWorkspaceId) {
        const other = taskOfChat(c.ws.afterWorkspaceId);
        const own = other === t ? t.chats.find((x) => x.ws.id === c.ws.afterWorkspaceId) : undefined;
        const verb = c.ws.afterMode === "done" ? "finish" : "merge";
        t.blockers.push({
          kind: "after", taskId: other && other !== t ? other.id : undefined,
          text: own ? `Waiting for ${own.ws.name} to ${verb}` : other ? `Waiting for ${nameOf(other)} to ${verb}` : "Waiting for a chat that is no longer here. Open it to start it yourself",
        });
      }
      for (const peer of conflictPeers(c.ws.id, s.forecast)) {
        const other = taskOfChat(peer.peer);
        if (!other || other === t || other.state === "done" || t.state === "done" || t.blockers.some((b) => b.kind === "conflict" && b.taskId === other.id)) continue;
        const order = mergeOrder([c.ws.id, peer.peer].map((id) => {
          const size = diffTotals(s.changes[id]);
          return { id, name: id, pr: s.prs[id], size: size.additions + size.deletions };
        }), []);
        t.blockers.push({ kind: "conflict", taskId: other.id, files: peer.files,
          text: `Will conflict with ${nameOf(other)} in ${peer.files.length} file${peer.files.length === 1 ? "" : "s"}. Merge ${order[0].workspaceId === c.ws.id ? "this one" : "that one"} first` });
      }
    }
    // A mark ends with the task it points at: once that is done, or gone, nothing is waiting.
    const other = t.waitsOn ? byId.get(t.waitsOn) : undefined;
    if (other && other.state !== "done") {
      t.blockers.unshift({ kind: "mark", taskId: other.id, text: `Waiting for ${nameOf(other)}` });
      t.state = taskState([t.state], true);
    }
    if (t.state === "blocked") t.detail = t.blockers.find((b) => b.kind !== "conflict")?.text ?? t.detail;
  }
  for (const t of tasks) {
    if (t.state === "done") continue;
    for (const b of t.blockers) if (b.kind !== "conflict" && b.taskId) byId.get(b.taskId)?.holdsUp.push(t.id);
  }

  const { waiting } = useTasks.getState();
  const backlogHeld = s.settings?.backlogAutoStart && holds(waiting, s.settings.attentionLimit) ? heldBecause(waiting!) : null;
  for (const item of (extra.backlog ?? []).filter((i) => i.status === "queued").sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)) {
    tasks.push({
      id: `queue-${item.id}`, goal: item.text.replace(/\s+/g, " ").trim(), edited: false, repoId: item.repoId, state: "todo", detail: backlogHeld ? `On hold: ${backlogHeld}` : "In the backlog",
      chats: [], archived: [], blockers: [], holdsUp: [], waits: null, catchUp: null, since: item.createdAt, waitsOn: null, queued: item,
    });
  }
  return tasks;
}

/** Waiting longest first where it waits on you; the most recent first everywhere else. */
export function inOrder(tasks: TaskView[], state: TaskState) {
  const rows = tasks.filter((t) => t.state === state);
  if (state === "needs") return rows.sort((a, b) => urgency(a.lead?.reason) - urgency(b.lead?.reason) || b.holdsUp.length - a.holdsUp.length || a.since - b.since);
  // Backlog items keep the order they were put in.
  if (state === "todo") return rows.sort((a, b) => Number(!!a.queued) - Number(!!b.queued));
  // A list that reorders while agents work is hard to follow, so working tasks keep their place.
  if (state === "working") return rows.sort((a, b) => (a.chats[0]?.ws.createdAt ?? 0) - (b.chats[0]?.ws.createdAt ?? 0));
  return rows.sort((a, b) => b.since - a.since);
}
