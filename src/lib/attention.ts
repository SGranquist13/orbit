// Pure rules for the attention inbox: which workspaces need the user, and why.
import type { Approval, OrchestrationView, Goal, PrStatus, Review, Summary, Workspace } from "./ipc";

export type Reason = "approval" | "orchPaused" | "orchFailed" | "orchDone" | "orchPartFailed" | "orchConflict" | "goalDone" | "goalStuck" | "goalBudget" | "goalBlocked" | "contextFull" | "error" | "question" | "checksFailed" | "needsSync" | "stackRebase" | "conflictSoon" | "checks" | "changes" | "comments" | "commentsDone" | "review" | "done" | "stale" | "toolbox";

/** Reasons that wait on the user: the one rule behind every "needs you" count and list. A finished chat, an old branch, a full context or a forecast does not wait. */
const WAITS = new Set<Reason>(["approval", "orchPaused", "orchFailed", "orchPartFailed", "orchConflict", "goalStuck", "goalBudget", "goalBlocked", "error", "question", "checksFailed", "needsSync", "stackRebase", "checks", "changes", "comments", "review", "toolbox"]);
/** Feedback on work that is otherwise finished. It needs you, but no agent is stopped on it. */
const FEEDBACK = new Set<Reason>(["checks", "changes", "comments", "review", "needsSync", "stackRebase"]);
/** Plain "it finished": something to look at, not a decision. */
export const finished = new Set<Reason>(["done", "goalDone", "orchDone", "commentsDone"]);
export const waitsOnYou = (reason: Reason | null | undefined) => !!reason && WAITS.has(reason);
/** What to deal with first: a request an agent is paused on, then anything that stopped, then feedback. */
export const urgency = (reason: Reason | null | undefined) => reason === "approval" ? 0 : waitsOnYou(reason) && !FEEDBACK.has(reason!) ? 1 : 2;

export type Suggestion =
  | { label: string; kind: "orchRetry" }
  | { label: string; kind: "orchOpen" }
  | { label: string; kind: "goalAddTurns" }
  | { label: string; kind: "goalStop" }
  | { label: string; kind: "compactContinue" }
  | { label: string; kind: "freshSession" }
  | { label: string; kind: "skill"; skillId: string }
  /** Hand the new review threads (or all unresolved ones) to the agent, to be replied to and resolved. */
  | { label: string; kind: "addressComments" }
  | { label: string; kind: "stackResolve" }
  /** Orbit's ship gate (checks + squash) first, then `shipkit:ship`; `anyway` skips the checks. */
  | { label: string; kind: "ship"; anyway: boolean }
  /** Fetch and rebase onto base now. */
  | { label: string; kind: "sync" }
  /** Open the Simplify panel and start the read-only pass. */
  | { label: string; kind: "simplify" }
  | { label: string; kind: "text"; text: string }
  /** Switch the workspace to another profile, then send `text`. */
  | { label: string; kind: "handoff"; profileId: string; text: string };

export function isSnoozed(ws: Pick<Workspace, "snoozedUntil">, now = Date.now()) {
  return now < ws.snoozedUntil;
}

/** Snooze choices relative to `now`: an hour, tomorrow 9:00, next Monday 9:00. */
export function snoozeOptions(now = new Date()): { label: string; until: number }[] {
  const at9 = (daysAhead: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + daysAhead);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  };
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  return [
    { label: "1 hour", until: now.getTime() + 3_600_000 },
    { label: "Until tomorrow 9:00", until: at9(1) },
    { label: "Next week", until: at9(toMonday) },
  ];
}

/** "3:40 PM" for today, "Tue 9:00 AM" otherwise. */
export function formatSnooze(until: number, now = new Date()) {
  const d = new Date(until);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

/** Whether this workspace's chat is what the user sees. New chat covers it while `view` stays "workspace". */
export function isOnScreen(app: { selectedId: string | null; view: string; newWorkspaceOpen: boolean; inboxThread?: string | null }, id: string) {
  return app.selectedId === id && (app.view === "workspace" || (app.view === "inbox" && app.inboxThread === id)) && !app.newWorkspaceOpen;
}

/** Unread = a turn finished since the user last looked at the workspace. */
export function isUnread(ws: Workspace, summary: Summary | undefined) {
  return !!summary && summary.lastTurnSeq > ws.seenSeq;
}

/** Offers of extra work at the end of a finished reply. Nothing waits on the answer. */
const OFFER = /\b(anything else|something else|what'?s next|what next|next steps?)\b|\b(want|like|need) (me )?to (also|now |then )?(commit|push|ship|open (a|the) (pr|pull request)|create (a|the) (pr|pull request))\b|\b((would you|do you|you'?d) (want|like)|want me|shall i|should i|can i|could i) .*\b(also|as well|else|another|follow-?up|while i'?m|any (other|more|further)|further)\b/i;
/** The work can't go on without the answer, however politely it is put. */
const HOLDS = /\b(before i|first|or (should|do|would|shall|leave|keep|use)|proceed|go ahead|continue|start)\b/i;
/** Asked without a question mark. */
const TOLD = /\b(please (confirm|choose|pick|decide|clarify|advise|tell me|let me know (which|whether|how|what))|let me know (which|whether|how (you|to)|what (you|to)|when you|if (i|you want me to) (should|can|may|proceed|go ahead|continue|start))|tell me (which|whether|how (you|to)|what (you|to))|waiting (for|on) your|i need (your|you to)|need your (input|answer|decision|approval|go-ahead))\b/i;

/** Whether a reply ends by asking for something the work waits on. Errs towards yes: a missed question leaves an agent stopped. */
export function asksQuestion(text: string | null) {
  if (!text) return false;
  const prose = text.replace(/```[\s\S]*?(```|$)/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !/^[#>|]/.test(l));
  // The last few lines: a question further up was answered by what follows it.
  let tail: string[] = [];
  for (let i = prose.length - 1, size = 0; i >= 0 && tail.length < 8 && size < 400; i--) {
    size += prose[i].length;
    tail = [prose[i], ...tail];
  }
  // Sentence ends only, not code like `a ? b` or a URL query.
  const sentences = tail.flatMap((l) => l.replace(/`[^`]*`/g, "`code`").split(/(?<=[\p{L}\p{N})"'”`*][.!?]["'”)*_]*)\s+/u));
  const last = sentences.slice(-6);
  return last.some((sentence, i) => {
    const offer = OFFER.test(sentence) && !HOLDS.test(sentence);
    if (/[\p{L}\p{N})"'”`*_]\?["'”)*_]*$/u.test(sentence)) return !offer && !/^(because|yes|no|it turns out|turns out)\b/i.test(last[i + 1] ?? "");
    return i >= last.length - 3 && TOLD.test(sentence) && !offer;
  });
}

/** How long an unanswered question keeps waiting after it was read; an older one is a conversation that ended. */
const QUESTION_DAYS = 7;

const DAY_MS = 86_400_000;

/** Branch open for `days` or more, or `behind` commits behind base. 0 disables a test. */
export function isStale(
  ws: Pick<Workspace, "createdAt" | "behind">,
  limits: { days: number; behind: number } | undefined,
  now = Date.now(),
) {
  if (!limits) return false;
  return (limits.days > 0 && now - ws.createdAt >= limits.days * DAY_MS) || (limits.behind > 0 && ws.behind >= limits.behind);
}

/** Findings the review rated as real bugs; risks and nits never reach the inbox. */
export function reviewBugCount(review: Pick<Review, "findings"> | null | undefined) {
  return review?.findings.filter((f) => f.severity === "bug").length ?? 0;
}

/** Trouble that is worth more than "the run is waiting" once the chat has moved on since the run stopped. */
const OUTRANKS_TOOLBOX: Reason[] = ["error", "question", "goalBlocked", "checksFailed", "checks"];

export function attentionReason(
  ws: Workspace,
  summary: Summary | undefined,
  pr: PrStatus | null | undefined,
  staleLimits?: { days: number; behind: number },
  review?: Pick<Review, "findings"> | null,
  context?: { contextTokens: number | null; contextWindow: number | null; suggestAt: number },
  goal?: Goal,
  orchestration?: OrchestrationView,
  /** The forecast says this open PR will conflict with another open PR. */
  conflictSoon?: boolean,
  /** The agent is paused on an action only you can allow (approvals mode). */
  awaitingApproval?: boolean,
  /** When an Agent Toolbox run in this workspace stopped to wait for the user, if one does. */
  toolboxSince?: number,
): Reason | null {
  // The agent is blocked and the workspace still reads "running", so this comes before everything else.
  if (awaitingApproval) return "approval";
  // It stays until the run is finished or dismissed; a planned run may have no chat events yet.
  if (toolboxSince !== undefined && !isSnoozed(ws)) {
    // Someone is working in the chat: nothing waits for the user until that ends.
    if (ws.status === "running") return null;
    const newer = !!summary && summary.lastActivityTs > toolboxSince;
    const other = attentionReason(ws, summary, pr, staleLimits, review, context, goal, orchestration, conflictSoon);
    if (newer && other && OUTRANKS_TOOLBOX.includes(other)) return other;
    // Checks say how the branch is now, so they count whenever they fail, old or new.
    if (!summary || ws.dismissedSeq < summary.lastSeq) {
      if (ws.checksFailed) return "checksFailed";
      if (pr?.state === "OPEN" && pr.checks.failed > 0) return "checks";
    }
    return "toolbox";
  }
  if (!summary) return ws.status === "error" && !isSnoozed(ws) ? "error" : null;
  if (orchestration?.leadWorkspaceId === ws.id && !isSnoozed(ws) && ws.dismissedSeq < summary.lastSeq) {
    if (orchestration.status === "paused") return "orchPaused";
    if (orchestration.status === "failed") return "orchFailed";
    if (orchestration.parts.some(p => p.status === "merging")) return "orchConflict";
    if (orchestration.parts.some(p => p.status === "failed")) return "orchPartFailed";
    if (orchestration.status === "done" && summary.lastSeq > ws.seenSeq) return "orchDone";
  }
  if (ws.status === "running") return null;
  if (isSnoozed(ws)) return null;
  if (ws.dismissedSeq >= summary.lastSeq) return null;
  const unseen = summary.lastSeq > ws.seenSeq;
  // A failed chat waits until it is retried or dismissed; a failed turn it got past, until it is seen.
  const failed = ws.status === "error" || (unseen && !!summary.lastTurnError && !summary.lastTurnInterrupted);
  // PR signals stay until dismissed or new activity, even once the workspace has been seen.
  const open = pr?.state === "OPEN";
  // Priority: error > question > Orbit's checks > needs sync > PR checks > changes > review > context full > done > stale.
  if (failed) return "error";
  if (goal?.status === "blocked") return "goalBlocked";
  if (goal?.status === "stuck") return "goalStuck";
  // Reading a question doesn't answer it, so it waits until a reply or a dismissal.
  const fresh = unseen || (!summary.lastTurnInterrupted && Date.now() - summary.lastActivityTs < QUESTION_DAYS * DAY_MS);
  if (fresh && asksQuestion(summary.lastAssistantText)) return "question";
  // These are about a branch that still has to merge; after the merge they ask for nothing.
  const merged = pr?.state === "MERGED";
  if (!merged && ws.checksFailed) return "checksFailed";
  if (!merged && ws.syncConflicts.length > 0) return "needsSync";
  if (!merged && ws.stackStuck) return "stackRebase";
  if (open && pr.checks.failed > 0) return "checks";
  if (goal?.status === "budget") return "goalBudget";
  if (open && conflictSoon) return "conflictSoon";
  if (open && ws.commentsNew > 0) return "comments";
  if (open && pr.reviewDecision === "CHANGES_REQUESTED") return "changes";
  if (ws.commentsNote && unseen) return "commentsDone";
  if (!merged && reviewBugCount(review) > 0) return "review";
  if (summary.lastTurnSeq > 0 && contextAlmostFull(context)) return "contextFull";
  if (goal?.status === "done" && unseen) return "goalDone";
  if (unseen && summary.lastTurnSeq > ws.seenSeq && !summary.lastTurnInterrupted) return "done";
  if (!merged && isStale(ws, staleLimits)) return "stale";
  return null;
}

export function contextAlmostFull(context?: { contextTokens: number | null; contextWindow: number | null; suggestAt: number }) {
  return !!context && context.suggestAt > 0 && context.suggestAt <= 100 && context.contextTokens !== null && !!context.contextWindow && context.contextWindow > 0 && context.contextTokens / context.contextWindow * 100 >= context.suggestAt;
}

/** Whether a pending approval belongs to this workspace. */
export function hasApproval(approvals: Pick<Approval, "workspaceId" | "status">[], workspaceId: string) {
  return approvals.some((a) => a.workspaceId === workspaceId && a.status === "pending");
}

const meta: Record<Reason, { label: string; tone: string }> = {
  approval: { label: "Needs approval", tone: "text-warn" },
  orchPaused: { label: "Split paused", tone: "text-warn" },
  orchFailed: { label: "Split failed", tone: "text-bad" },
  orchDone: { label: "Orchestration done", tone: "text-ok" },
  orchPartFailed: { label: "Part failed", tone: "text-bad" },
  orchConflict: { label: "Merge conflict", tone: "text-warn" },
  goalDone: { label: "Goal met", tone: "text-ok" },
  goalStuck: { label: "Stuck", tone: "text-bad" },
  goalBudget: { label: "Out of budget", tone: "text-warn" },
  goalBlocked: { label: "Asked you", tone: "text-info" },
  contextFull: { label: "Context almost full", tone: "text-warn" },
  error: { label: "Failed", tone: "text-bad" },
  question: { label: "Asked you", tone: "text-info" },
  checksFailed: { label: "Checks failed", tone: "text-bad" },
  needsSync: { label: "Needs sync", tone: "text-warn" },
  stackRebase: { label: "Stack needs a rebase", tone: "text-warn" },
  conflictSoon: { label: "Will conflict with another PR", tone: "text-warn" },
  checks: { label: "Checks failing", tone: "text-bad" },
  changes: { label: "Changes requested", tone: "text-warn" },
  comments: { label: "New review comments", tone: "text-warn" },
  commentsDone: { label: "Comments addressed", tone: "text-ok" },
  review: { label: "Review found issues", tone: "text-bad" },
  done: { label: "Finished", tone: "text-ok" },
  stale: { label: "Stale branch", tone: "text-warn" },
  toolbox: { label: "Toolbox run needs you", tone: "text-warn" },
};

/** The prompt behind "Fix checks": the command and the tail of its output. */
export function fixChecksPrompt(ws: Pick<Workspace, "checksCommand" | "checksOutput">) {
  const cmd = ws.checksCommand ?? "the check command";
  return (
    `The check command \`${cmd}\` failed in this workspace. Fix the failures and re-run it until it passes, ` +
    `then tell me it is ready to ship.\n\nLast output:\n\`\`\`\n${ws.checksOutput ?? ""}\n\`\`\``
  );
}

/** The prompt behind "Resolve conflicts": a focused rebase brief naming the conflicting files. */
export function resolveConflictsPrompt(ws: Pick<Workspace, "syncConflicts">, baseBranch: string) {
  return (
    `Your branch is behind origin/${baseBranch} and Orbit's automatic rebase hit conflicts in: ${ws.syncConflicts.join(", ")}.\n` +
    `Run \`git fetch origin ${baseBranch}\` and \`git rebase origin/${baseBranch}\`. Resolve each conflict keeping the intent of both sides, ` +
    `\`git add\` the files and \`git rebase --continue\` until it finishes. Then run the project's checks and fix anything the merge broke. ` +
    `Don't push; just tell me when it is done.`
  );
}

/** Changed lines (added + deleted) above which a finished workspace is offered "Simplify". */
export const SIMPLIFY_SUGGEST_LINES = 300;

export function reasonMeta(reason: Reason, count?: number) {
  if (reason === "review" && count) return { ...meta.review, label: `Review found ${count} issue${count === 1 ? "" : "s"}` };
  return meta[reason];
}

export function ruleSuggestions(
  reason: Reason,
  ctx: { hasPr: boolean; changedFiles: number; changedLines?: number; planner?: boolean; ws?: Workspace; baseBranch?: string },
): Suggestion[] {
  const text = (label: string): Suggestion => ({ label, kind: "text", text: label });
  const skill = (label: string, skillId: string): Suggestion => ({ label, kind: "skill", skillId });
  const ship = (label: string, anyway = false): Suggestion => ({ label, kind: "ship", anyway });
  switch (reason) {
    case "orchPaused":
    case "orchFailed":
    case "orchDone":
    case "orchConflict":
    // The inbox shows the approval card instead of reply chips.
    case "approval":
    case "toolbox": return [];
    case "orchPartFailed": return [{ label: "Retry part", kind: "orchRetry" }, { label: "Open part", kind: "orchOpen" }];
    case "goalDone": return [ship("Ship it")];
    case "goalStuck": return [text("Try another approach"), { label: "Compact and continue", kind: "compactContinue" }, { label: "Stop", kind: "goalStop" }];
    case "goalBudget": return [{ label: "+5 turns", kind: "goalAddTurns" }, { label: "Stop", kind: "goalStop" }];
    case "goalBlocked": return [];
    case "contextFull":
      return [{ label: "Fresh session with brief", kind: "freshSession" }];
    case "checksFailed":
      return [
        { label: "Fix checks", kind: "text", text: ctx.ws ? fixChecksPrompt(ctx.ws) : "Fix the failing checks" },
        ship("Ship anyway", true),
      ];
    case "needsSync":
      return [
        {
          label: "Resolve conflicts",
          kind: "text",
          text: ctx.ws ? resolveConflictsPrompt(ctx.ws, ctx.baseBranch ?? "main") : "Rebase onto the base branch and resolve conflicts",
        },
      ];
    case "stale":
      return [{ label: "Sync now", kind: "sync" }, text("Keep going")];
    case "error":
      return [text("Keep going"), text("Explain what went wrong and propose a fix")];
    case "question":
      return [text("Yes, go ahead"), text("No, stop here and summarize")];
    case "checks":
      return [skill("Fix checks", "shipkit:fix-ci"), text("Explain why the checks fail")];
    case "changes":
      return [skill("Address comments", "shipkit:address-comments")];
    case "stackRebase":
      return [{ label: "Resolve with agent", kind: "stackResolve" }];
    case "comments":
      return [{ label: "Address comments", kind: "addressComments" }];
    case "commentsDone":
    case "conflictSoon":
      return [];
    case "review":
      return [text("Fix the bugs from the review"), text("Keep going")];
    case "done": {
      const out: Suggestion[] = [];
      if (ctx.planner) {
        out.push({ label: "Build this plan", kind: "handoff", profileId: "shipkit:builder", text: "Implement the plan above." });
      }
      if (ctx.hasPr) out.push(ship("Push updates"));
      else if (ctx.changedFiles > 0) out.push(ship("Ship it"));
      // A big diff is where agents leave residue; offer the cleanup before it goes out.
      if ((ctx.changedLines ?? 0) > SIMPLIFY_SUGGEST_LINES) out.push({ label: "Simplify", kind: "simplify" });
      out.push(text("Keep going"), text("Summarize what changed"));
      return out.slice(0, 3);
    }
  }
}

export function timeAgo(ts: number) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
