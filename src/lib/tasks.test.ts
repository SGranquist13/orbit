import { describe, expect, test } from "bun:test";
import type { PrStatus } from "./ipc";
import { catchUp, chatState, headline, heldBecause, holds, prLine, purpose, recentlyArchived, shortGoal, taskState, waitingCount, waitsFor, type ChatFacts } from "./tasks";

const chat = (over: Partial<Omit<ChatFacts, "ws">> & { ws?: Partial<ChatFacts["ws"]> } = {}): ChatFacts => ({
  reason: null, summary: { lastSeq: 9, lastTurnInterrupted: false }, ...over,
  ws: { status: "idle", afterWorkspaceId: null, ahead: 0, dismissedSeq: 0, ...over.ws },
});
const pr = (over: Partial<PrStatus> = {}): PrStatus => ({
  number: 12, title: "t", url: "u", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: null, reviewers: [],
  checks: { passed: 6, failed: 0, pending: 0, failing: [] }, ...over,
} as PrStatus);

describe("chatState", () => {
  test("a stopped agent needs you even while its chat reads as running", () => {
    expect(chatState(chat({ reason: "approval", ws: { status: "running" } }))).toBe("needs");
    expect(chatState(chat({ reason: "question" }))).toBe("needs");
  });
  test("work that runs outside the chat still counts as working", () => {
    expect(chatState(chat({ ws: { status: "running" } }))).toBe("working");
    expect(chatState(chat({ toolboxWorking: true }))).toBe("working");
    expect(chatState(chat({ goal: "running" }))).toBe("working");
    expect(chatState(chat({ split: "merging" }))).toBe("working");
  });
  test("an error still needs you after the merge", () => {
    expect(chatState(chat({ reason: "error", pr: pr({ state: "MERGED" }) }))).toBe("needs");
  });
  test("unshipped work is ready to review until it is put away", () => {
    expect(chatState(chat({ changed: true }))).toBe("review");
    expect(chatState(chat({ ws: { ahead: 2 } }))).toBe("review");
    expect(chatState(chat({ changed: true, ws: { dismissedSeq: 9 } }))).toBe("done");
    expect(chatState(chat({ pr: pr(), ws: { dismissedSeq: 9 } }))).toBe("review");
  });
  test("waiting, stopped, empty and finished", () => {
    expect(chatState(chat({ ws: { afterWorkspaceId: "other" } }))).toBe("blocked");
    expect(chatState(chat({ summary: { lastSeq: 9, lastTurnInterrupted: true } }))).toBe("stopped");
    expect(chatState(chat({ goal: "paused" }))).toBe("stopped");
    expect(chatState(chat({ summary: undefined }))).toBe("todo");
    expect(chatState(chat())).toBe("done");
  });
  test("a finished part of a split says nothing of its own", () => {
    expect(chatState(chat({ part: true, changed: true }))).toBeNull();
    expect(chatState(chat({ part: true, reason: "approval" }))).toBe("needs");
  });
});

test("finished work waits for you until it is put away, snoozed or someone else's turn", () => {
  const wants = (over: Parameters<typeof chat>[0], snoozedUntil = 0) => { const c = chat(over); return waitsFor({ ...c, ws: { ...c.ws, snoozedUntil } }, chatState(c), 1000); };
  expect(wants({ reason: "question" })).toBe("answer");
  expect(wants({ changed: true })).toBe("review");
  expect(wants({ changed: true }, 2000)).toBeNull();
  expect(wants({ pr: pr() })).toBe("review");
  expect(wants({ pr: pr(), ws: { dismissedSeq: 9 } })).toBeNull();
  expect(wants({ pr: pr({ reviewDecision: "REVIEW_REQUIRED" }) })).toBeNull();
  expect(wants({ pr: pr({ reviewDecision: "REVIEW_REQUIRED" }), reason: "done" })).toBe("review");
  expect(wants({ ws: { status: "running" } })).toBeNull();
  expect(wants({})).toBeNull();
  expect(wants({ part: true, reason: "done" })).toBeNull();
});

test("a task takes the state that matters most among its chats", () => {
  expect(taskState(["done", "working", "needs"])).toBe("needs");
  expect(taskState(["review", "working", null])).toBe("working");
  expect(taskState([null, null])).toBe("done");
  expect(taskState(["review"], true)).toBe("blocked");
  expect(taskState(["working"], true)).toBe("working");
});

describe("purpose", () => {
  const ws = { name: "fix-login", issueNumber: null, linearIssue: null, queuedPrompt: null };
  test("the first message, on one line", () => expect(purpose(ws, { firstUserText: "Fix the\n  login page" })).toBe("Fix the login page"));
  test("an issue says it better than the prompt Orbit wrote", () => expect(purpose({ ...ws, name: "Login loops", issueNumber: 7 }, { firstUserText: "Work on issue #7…" })).toBe("Login loops (#7)"));
  test("a goal shows its objective", () => expect(purpose(ws, { firstUserText: "Objective: Ship it\n\nRules: many" }, { objective: "Ship it" })).toBe("Ship it"));
  test("a queued message, then the name", () => {
    expect(purpose({ ...ws, queuedPrompt: "Later" }, undefined)).toBe("Later");
    expect(purpose(ws, { firstUserText: null })).toBe("fix-login");
  });
});

test("a long goal is cut at a word", () => {
  expect(shortGoal("Short")).toBe("Short");
  expect(shortGoal("Rework the settings page so that it remembers which tab was open")).toBe("Rework the settings page so that it remembers…");
});

test("a pull request in one line", () => {
  expect(prLine(pr())).toBe("Pull request #12 open, 6 checks passed");
  expect(prLine(pr({ checks: { passed: 5, failed: 1, pending: 0, failing: [] }, reviewDecision: "REVIEW_REQUIRED" }))).toBe("Pull request #12 open, 1 check failing, waiting for a review");
  expect(prLine(pr({ state: "MERGED" }))).toBe("Pull request #12 merged");
});

describe("catchUp", () => {
  const news = (finished: number, failed = 0) => ({ workspaceId: "w", finished, failed, lastError: null });
  test("one finished turn is already said by the state", () => expect(catchUp([{ news: news(1), seenAt: 5 }])).toBeNull());
  test("adds up every chat of the task", () => expect(catchUp([{ news: news(2), seenAt: 5 }, { news: news(1, 1), seenAt: 5 }])).toBe("finished 3 turns, failed once"));
  test("only pull requests that moved since you looked", () => {
    expect(catchUp([{ pr: pr({ state: "MERGED", mergedAt: 9 }), seenAt: 5 }])).toBe("#12 merged");
    expect(catchUp([{ pr: pr({ state: "MERGED", mergedAt: 4 }), seenAt: 5 }])).toBeNull();
    expect(catchUp([{ pr: pr({ createdAt: 9 }), seenAt: 5 }])).toBe("#12 opened");
  });
});

test("the limit counts what waits for you, not work in progress or left alone", () => {
  const now = 30 * 86_400_000;
  const t = (waits: "answer" | "review" | null, state: "needs" | "working" | "review", days = 0) => ({ waits, state, since: now - days * 86_400_000 });
  expect(waitingCount([t("answer", "needs"), t("review", "review"), t("review", "working"), t(null, "review"), t("review", "review", 8)], now)).toBe(2);
  expect([holds(4, 5), holds(5, 5), holds(50, 0), holds(null, 5)]).toEqual([false, true, false, false]);
  expect(heldBecause(1)).toBe("1 task waits for you");
});

test("the headline leads with what needs you", () => {
  expect(headline(1, 4)).toBe("1 task needs you, 4 working");
  expect(headline(0, 1)).toBe("1 task working, nothing needs you");
  expect(headline(0, 0)).toBe("Nothing needs you");
});

test("archived tasks leave Done after a week", () => {
  expect(recentlyArchived({ updatedAt: 0 }, 6 * 86_400_000)).toBe(true);
  expect(recentlyArchived({ updatedAt: 0 }, 8 * 86_400_000)).toBe(false);
});
