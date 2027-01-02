// Pure rules for Tasks: what a task is for, which one state it is in, and what holds it up.
// Everything here comes from facts Orbit has. What it can't know is left out, never guessed.
import { finished, waitsOnYou, type Reason } from "./attention";
import type { ChatNews, Goal, OrchestrationStatus, PrStatus, Summary, Workspace } from "./ipc";

export type TaskState = "needs" | "working" | "blocked" | "review" | "stopped" | "todo" | "done";

/** In the order the page lists them. */
export const STATES: { id: TaskState; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "working", label: "Working" },
  { id: "blocked", label: "Blocked" },
  { id: "review", label: "Ready to review" },
  { id: "stopped", label: "Stopped" },
  { id: "todo", label: "Not started" },
  { id: "done", label: "Done" },
];

/** An archived task stays under Done for a week. */
export const DONE_DAYS = 7;
export const recentlyArchived = (ws: Pick<Workspace, "updatedAt">, now: number) => now - ws.updatedAt <= DONE_DAYS * 86_400_000;

export interface ChatFacts {
  ws: Pick<Workspace, "status" | "afterWorkspaceId" | "ahead" | "dismissedSeq">;
  reason: Reason | null;
  summary?: Pick<Summary, "lastSeq" | "lastTurnInterrupted">;
  pr?: Pick<PrStatus, "state" | "checks" | "reviewDecision"> | null;
  goal?: Goal["status"];
  /** The split this chat leads. */
  split?: OrchestrationStatus;
  /** It is a part (or the reviewer of one) in someone else's split. */
  part?: boolean;
  changed?: boolean;
  /** An Agent Toolbox run is at work here: it plans and reviews outside the chat, so the status may read idle. */
  toolboxWorking?: boolean;
}

/** The state of one chat; null for a part of a split that has nothing of its own to say. */
export function chatState(c: ChatFacts): TaskState | null {
  const merged = c.pr?.state === "MERGED";
  if (waitsOnYou(c.reason)) return "needs";
  if (c.ws.status === "running" || c.goal === "running" || c.toolboxWorking ||
    c.split === "planning" || c.split === "running" || c.split === "merging") return "working";
  // Its work lands through the lead, so a finished part is not separate work to review.
  if (c.part) return null;
  if (c.ws.afterWorkspaceId) return "blocked";
  if (merged) return "done";
  if (c.split === "proposed") return "todo";
  if (!c.summary || c.summary.lastSeq === 0) return c.pr?.state === "OPEN" ? "review" : "todo";
  const dismissed = c.ws.dismissedSeq >= c.summary.lastSeq;
  if (!dismissed && (c.summary.lastTurnInterrupted || c.goal === "paused")) return "stopped";
  if (c.pr?.state === "OPEN") return "review";
  if (!dismissed && (c.changed || c.ws.ahead > 0 || (c.reason && finished.has(c.reason)))) return "review";
  return "done";
}

/** What a chat wants from you now: an answer, a look at finished work, or nothing. */
export function waitsFor(c: ChatFacts & { ws: Pick<Workspace, "snoozedUntil"> }, state: TaskState | null, now = Date.now()): "answer" | "review" | null {
  if (state === "needs") return "answer";
  // A part of a split without a state of its own is the lead's to report.
  if (!state || state === "working" || state === "blocked" || (c.ws.snoozedUntil ?? 0) > now) return null;
  if (c.reason) return "review";
  if (state !== "review" || (c.summary && c.ws.dismissedSeq >= c.summary.lastSeq)) return null;
  // A pull request whose checks or reviewers are still busy waits for them, not for you.
  return c.pr?.state === "OPEN" && (c.pr.checks.pending > 0 || c.pr.reviewDecision === "REVIEW_REQUIRED") ? null : "review";
}

const ORDER: TaskState[] = ["needs", "working", "review", "stopped", "blocked", "todo", "done"];

/** One state for the whole task: the one that matters most among its chats. */
export function taskState(chats: (TaskState | null)[], waitsOnTask = false): TaskState {
  const state = ORDER.find((s) => chats.includes(s)) ?? "done";
  return waitsOnTask && !["needs", "working", "done"].includes(state) ? "blocked" : state;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a chat was started for, in the words it was asked in. */
export function purpose(
  ws: Pick<Workspace, "name" | "issueNumber" | "linearIssue" | "queuedPrompt">,
  summary: Pick<Summary, "firstUserText"> | undefined,
  goal?: Pick<Goal, "objective">,
): string {
  // Work that came from an issue starts with a prompt Orbit wrote; the issue's title says it better.
  if (ws.issueNumber != null) return `${ws.name} (#${ws.issueNumber})`;
  if (ws.linearIssue) return `${ws.name} (${ws.linearIssue})`;
  const first = summary?.firstUserText ?? ws.queuedPrompt ?? "";
  // A goal's first message wraps what you typed in Orbit's instructions.
  if (goal && (!first || first.startsWith("Objective:") || /^\/\S*goal/.test(first))) return oneLine(goal.objective);
  const asked = first.startsWith("Objective:") ? first.slice(10).trim().split(/\n\s*\n/)[0] : first.replace(/^\/\S+\s*/, "");
  return oneLine(asked) || ws.name;
}

/** The task in a few words, to name it inside another sentence. */
export function shortGoal(goal: string, max = 48) {
  if (goal.length <= max) return goal;
  const cut = goal.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : max).replace(/[\s,.;:]+$/, "")}…`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Pull request #12 open, 6 checks passed". */
export function prLine(pr: PrStatus): string {
  const name = `Pull request #${pr.number}`;
  if (pr.state !== "OPEN") return `${name} ${pr.state === "MERGED" ? "merged" : "closed"}`;
  const { failed, pending, passed } = pr.checks;
  const notes = [
    failed ? `${plural(failed, "check")} failing` : pending ? `${plural(pending, "check")} still running` : passed ? `${plural(passed, "check")} passed` : "",
    pr.reviewDecision === "APPROVED" ? "approved" : pr.reviewDecision === "CHANGES_REQUESTED" ? "changes requested" : pr.reviewDecision === "REVIEW_REQUIRED" ? "waiting for a review" : "",
  ].filter(Boolean);
  return [`${name} ${pr.isDraft ? "is a draft" : "open"}`, ...notes].join(", ");
}

export interface NewsInput {
  news?: ChatNews;
  pr?: PrStatus | null;
  seenAt: number;
}

/** What happened in a task since its chats were last open; null when its state already says it all. */
export function catchUp(chats: NewsInput[]): string | null {
  let done = 0;
  let failed = 0;
  const prs: string[] = [];
  for (const c of chats) {
    done += c.news?.finished ?? 0;
    failed += c.news?.failed ?? 0;
    if (!c.pr || !c.seenAt) continue;
    if (c.pr.state === "MERGED" && (c.pr.mergedAt ?? 0) > c.seenAt) prs.push(`#${c.pr.number} merged`);
    else if (c.pr.state === "OPEN" && (c.pr.createdAt ?? 0) > c.seenAt) prs.push(`#${c.pr.number} opened`);
  }
  if (!prs.length && done + failed < 2) return null;
  return [done && `finished ${plural(done, "turn")}`, failed && `failed ${failed === 1 ? "once" : `${failed} times`}`, ...prs].filter(Boolean).join(", ");
}

/** A task left alone this long no longer counts towards the limit: it isn't what keeps you busy. */
const COUNTS_DAYS = 7;
/** How many tasks wait for you, for the limit on work Orbit starts by itself. */
export function waitingCount(tasks: { waits: "answer" | "review" | null; state: TaskState; since: number }[], now = Date.now()) {
  return tasks.filter((t) => (t.waits === "answer" || (t.waits === "review" && t.state !== "working" && t.state !== "blocked")) && now - t.since < COUNTS_DAYS * 86_400_000).length;
}
/** Whether Orbit holds the work it would start by itself. The same rule as `tasks::over_limit`. */
export const holds = (waiting: number | null, limit: number | undefined) => !!limit && waiting !== null && waiting >= limit;
/** Why something that should have started has not. */
export const heldBecause = (waiting: number) => `${waiting === 1 ? "1 task waits" : `${waiting} tasks wait`} for you`;

/** What to say at the top of the page. */
export function headline(needs: number, working: number) {
  const work = working ? `${working} working` : "";
  if (needs) return `${plural(needs, "task")} need${needs === 1 ? "s" : ""} you${work && `, ${work}`}`;
  if (working) return `${plural(working, "task")} working, nothing needs you`;
  return "Nothing needs you";
}
