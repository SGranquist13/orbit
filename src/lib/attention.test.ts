import { expect, test } from "bun:test";
import { attentionReason, contextAlmostFull, hasApproval, isOnScreen, reasonMeta, ruleSuggestions, waitsOnYou } from "./attention";
import type { Goal, Summary, Workspace } from "./ipc";

const ws: Workspace = {
  id: "w", repoId: "r", name: "Task", branch: "task", path: "/task", agent: "claude", model: null,
  status: "done", agentSessionId: null, issueNumber: null, createdAt: Date.now(), updatedAt: Date.now(),
  seenSeq: 10, dismissedSeq: 0, profile: null, disabledPacks: [], disabledMcpServers: [], snoozedUntil: 0,
  checksFailed: false, checksCommand: null, checksOutput: null, syncConflicts: [], behind: 0, ahead: 0,
  routineId: null, attemptGroup: null, commentsNew: 0, commentsNote: null, stackStuck: false, afterWorkspaceId: null, afterMode: null, queuedPrompt: null, linearIssue: null, linearUrl: null, targetId: null,
};
const summary: Summary = { workspaceId: "w", lastSeq: 10, lastActivityTs: 0, lastTurnSeq: 10, lastTurnError: null, lastTurnInterrupted: false, lastAssistantText: "Finished", lastUserText: "Task", routineName: null };
const context = { contextTokens: 80, contextWindow: 100, suggestAt: 80 };

test("context threshold includes boundary, excludes unknown usage and supports off", () => {
  expect(contextAlmostFull(context)).toBe(true);
  expect(contextAlmostFull({ ...context, contextTokens: 79 })).toBe(false);
  expect(contextAlmostFull({ ...context, suggestAt: 0 })).toBe(false);
  expect(contextAlmostFull({ ...context, contextTokens: null })).toBe(false);
  expect(contextAlmostFull({ ...context, contextWindow: 0 })).toBe(false);
  expect(contextAlmostFull({ ...context, contextWindow: null })).toBe(false);
});
test("completed high-context workspace offers brief even when seen, respects dismissal and running", () => {
  expect(attentionReason(ws, summary, null, undefined, null, context)).toBe("contextFull");
  expect(reasonMeta("contextFull").label).toBe("Context almost full");
  expect(ruleSuggestions("contextFull", { hasPr: false, changedFiles: 0 })).toEqual([{ label: "Fresh session with brief", kind: "freshSession" }]);
  for (const patch of [{ status: "running" }, { dismissedSeq: 10 }, { snoozedUntil: Date.now() + 60000 }] satisfies Partial<Workspace>[]) {
    expect(attentionReason({ ...ws, ...patch }, summary, null, undefined, null, context)).toBeNull();
  }
  expect(attentionReason(ws, { ...summary, lastTurnSeq: 0 }, null, undefined, null, context)).toBeNull();
  expect(attentionReason(ws, summary, null, undefined, null, { ...context, contextTokens: null })).toBeNull();
});


test("goal reasons and actions respect priority and dismissal", () => {
  const goal: Goal = { testFirst: false, phase: "implement", startSha: null, redSha: null, redTail: null, redFiles: [], testWarningSent: false, id: "g", workspaceId: "w", objective: "Fix it", checks: [], maxTurns: 20, maxTokens: null, maxMinutes: 120, status: "blocked", reason: "Which API?", turnsUsed: 3, tokensUsed: 0, startedAt: 0, updatedAt: 0, lastCheck: null, history: [] };
  const unseen = { ...summary, lastSeq: 11, lastTurnSeq: 11 };
  const reason = (g: Goal, row = ws, sum = unseen) => attentionReason(row, sum, null, undefined, null, undefined, g);
  expect(reason(goal)).toBe("goalBlocked");
  expect(reason({ ...goal, status: "stuck" })).toBe("goalStuck");
  expect(reason({ ...goal, status: "budget" })).toBe("goalBudget");
  expect(reason({ ...goal, status: "done" })).toBe("goalDone");
  expect(reason(goal, { ...ws, status: "error" })).toBe("error");
  expect(reason({ ...goal, status: "budget" }, { ...ws, checksFailed: true })).toBe("checksFailed");
  expect(reason(goal, { ...ws, dismissedSeq: 11 })).toBeNull();
  expect(ruleSuggestions("goalStuck", { hasPr: false, changedFiles: 0 }).map(x => x.label)).toEqual(["Try another approach", "Compact and continue", "Stop"]);
  expect(ruleSuggestions("goalBudget", { hasPr: false, changedFiles: 0 }).map(x => x.label)).toEqual(["+5 turns", "Stop"]);
  expect(ruleSuggestions("goalDone", { hasPr: false, changedFiles: 0 })[0].kind).toBe("ship");
});


test("orchestration lead reasons and actions", () => {
  const o = { leadWorkspaceId: "w", status: "running", parts: [{ status: "failed" }] } as unknown as import("./ipc").OrchestrationView;
  const unseen = { ...summary, lastSeq: 11 };
  const reason = (value: typeof o, row = ws) => attentionReason(row, unseen, null, undefined, null, undefined, undefined, value);
  expect(reason(o)).toBe("orchPartFailed");
  expect(reason({ ...o, status: "paused" })).toBe("orchPaused");
  expect(ruleSuggestions("orchPartFailed", { hasPr: false, changedFiles: 0 }).map(x => x.label)).toEqual(["Retry part", "Open part"]);
  expect(reason({ ...o, parts: [{ status: "merging" } as typeof o.parts[number]] }, { ...ws, status: "running" })).toBe("orchConflict");
  expect(reason({ ...o, status: "done", parts: [] })).toBe("orchDone");
  expect(reason(o, { ...ws, dismissedSeq: 11 })).toBeNull();
  expect(reason({ ...o, leadWorkspaceId: "other" })).toBeNull();
});

test("new review comments surface as their own reason, then the outcome until seen", () => {
  const pr = { state: "OPEN", checks: { failed: 0 }, reviewDecision: "" } as never;
  expect(attentionReason({ ...ws, seenSeq: 10, commentsNew: 2 }, summary, pr)).toBe("comments");
  expect(attentionReason({ ...ws, seenSeq: 10, commentsNew: 2 }, summary, null)).not.toBe("comments");
  expect(ruleSuggestions("comments", { hasPr: true, changedFiles: 0 })).toEqual([{ label: "Address comments", kind: "addressComments" }]);
  expect(attentionReason({ ...ws, seenSeq: 5, commentsNote: "Addressed 3 comments, 1 left open" }, summary, pr)).toBe("commentsDone");
  expect(attentionReason({ ...ws, seenSeq: 10, commentsNote: "Addressed 3 comments" }, summary, pr)).not.toBe("commentsDone");
});

test("a stuck stack restack raises its own inbox row with a resolve action", () => {
  const stuck = { ...ws, seenSeq: 10, stackStuck: true };
  expect(attentionReason(stuck, summary, null)).toBe("stackRebase");
  expect(reasonMeta("stackRebase").label).toBe("Stack needs a rebase");
  expect(ruleSuggestions("stackRebase", { hasPr: false, changedFiles: 0 })).toEqual([{ label: "Resolve with agent", kind: "stackResolve" }]);
  expect(attentionReason({ ...stuck, status: "running" }, summary, null)).toBeNull();
  expect(attentionReason({ ...stuck, syncConflicts: ["a.ts"] }, summary, null)).toBe("needsSync");
});

test("an open PR that will conflict with another open PR raises a warn row", () => {
  const seen = { ...ws, seenSeq: 10 };
  const openPr = { state: "OPEN", checks: { failed: 0 }, reviewDecision: "" } as never;
  expect(attentionReason(seen, summary, openPr, undefined, null, undefined, undefined, undefined, true)).toBe("conflictSoon");
  expect(attentionReason(seen, summary, openPr)).not.toBe("conflictSoon");
  expect(attentionReason(seen, summary, null, undefined, null, undefined, undefined, undefined, true)).not.toBe("conflictSoon");
  expect(reasonMeta("conflictSoon").tone).toBe("text-warn");
});

test("a held approval outranks everything, even while the workspace reads running", () => {
  const ask = (row: Workspace, sum: Summary | undefined = summary) => attentionReason(row, sum, null, undefined, null, undefined, undefined, undefined, undefined, true);
  expect(ask({ ...ws, status: "running" })).toBe("approval");
  expect(ask({ ...ws, status: "error", dismissedSeq: 10, snoozedUntil: Date.now() + 60000 })).toBe("approval");
  expect(ask(ws, undefined)).toBe("approval");
  expect(attentionReason({ ...ws, status: "running" }, summary, null)).toBeNull();
  expect(reasonMeta("approval")).toEqual({ label: "Needs approval", tone: "text-warn" });
  expect(ruleSuggestions("approval", { hasPr: false, changedFiles: 0 })).toEqual([]);
  const pending = [{ workspaceId: "w", status: "pending" as const }, { workspaceId: "other", status: "allowed" as const }];
  expect(hasApproval(pending, "w")).toBe(true);
  expect(hasApproval(pending, "other")).toBe(false);
  expect(hasApproval([], "w")).toBe(false);
});

test("an interrupted turn is not reported as finished", () => {
  const unseen = { ...summary, lastSeq: 11, lastTurnSeq: 11, lastTurnInterrupted: true };
  expect(attentionReason({ ...ws, status: "idle" }, unseen, null, undefined, null)).toBeNull();
});

test("a waiting toolbox run does not hide newer trouble or a running chat", () => {
  const reason = (row: Workspace, sum: Summary, since: number) => attentionReason(row, sum, null, undefined, null, undefined, undefined, undefined, undefined, false, since);
  const unseen = { ...summary, lastSeq: 11, lastTurnSeq: 11, lastTurnError: "boom", lastActivityTs: 100 };
  expect(reason(ws, unseen, 200)).toBe("toolbox");
  expect(reason(ws, unseen, 50)).toBe("error");
  expect(reason({ ...ws, checksFailed: true }, unseen, 200)).toBe("checksFailed");
  expect(reason({ ...ws, status: "running" }, unseen, 50)).toBeNull();
});

test("a chat behind New chat or another view is not on screen", () => {
  const app = { selectedId: "w1", view: "workspace", newWorkspaceOpen: false };
  expect(isOnScreen(app, "w1")).toBe(true);
  expect(isOnScreen(app, "w2")).toBe(false);
  expect(isOnScreen({ ...app, view: "inbox" }, "w1")).toBe(false);
  expect(isOnScreen({ ...app, view: "inbox", inboxThread: "w1" }, "w1")).toBe(true);
  expect(isOnScreen({ ...app, view: "inbox", inboxThread: "w2" }, "w1")).toBe(false);
  expect(isOnScreen({ ...app, newWorkspaceOpen: true }, "w1")).toBe(false);
});

test("a failed chat waits until dismissed; a question, only until it is seen", () => {
  const failed = { ...ws, status: "error" as const };
  expect(attentionReason(failed, summary, null)).toBe("error");
  expect(attentionReason(failed, undefined, null)).toBe("error");
  expect(attentionReason({ ...failed, dismissedSeq: 10 }, summary, null)).toBeNull();
  const asks = { ...summary, lastAssistantText: "Keep it?" };
  expect(attentionReason({ ...ws, seenSeq: 9 }, asks, null)).toBe("question");
  expect(attentionReason(ws, asks, null)).toBeNull();
  // A failed turn the chat got past counts as new only once.
  expect(attentionReason(ws, { ...summary, lastTurnError: "limit" }, null)).toBeNull();
});

test("only what waits on the user counts as needing them", () => {
  for (const r of ["done", "goalDone", "orchDone", "commentsDone", "contextFull", "stale", "conflictSoon", null] as const) expect(waitsOnYou(r)).toBe(false);
  for (const r of ["approval", "error", "question", "checks", "toolbox"] as const) expect(waitsOnYou(r)).toBe(true);
});
