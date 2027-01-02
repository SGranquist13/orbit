import { expect, test } from "bun:test";
import { asksQuestion, attentionReason, urgency } from "./attention";
import { lastQuestion } from "./reasonText";
import type { Summary, Workspace } from "./ipc";

const asks = [
  "Should I use Postgres or SQLite?",
  "I found two ways.\n\n1. Keep the old table\n2. Migrate it\n\nWhich do you prefer? I'd go with the second.",
  "The plan is ready. Want me to proceed?",
  "Would you like me to go ahead and delete the old files as well?",
  "Should I also change the API before I commit?",
  "Please confirm which account to use.",
  "The migration is destructive. Let me know whether to run it.",
  "I need your decision on the schema.",
  "Is `config.ts` the right place for this?",
  "**Which port should it use?**",
  "I can't reach the server. Is it running?\n\n```\ncurl localhost:3000\n```",
  "Want me to commit this, or leave it?",
];
const finished = [
  null, "",
  "Done. All 42 tests pass.",
  "Fixed the redirect. Is there anything else I can help with?",
  "Everything works. Want me to also add tests for the parser?",
  "Done. Would you like me to open a PR?",
  "Let me know if you'd like any changes.",
  "Added the export button. What's next?",
  "The filter is `a ? b : c` now.",
  "See https://example.com/search?q=x for details.",
  "Why did it fail? Because the cache was stale. I cleared it and the build passes.",
  "> Can we ship this?\n\nYes, it is shipped.",
  "## What changed?\n\n- The login form validates the address.",
  "You asked: does it scale?\n\nI measured it with 10 users.\nThen with 100.\nThen with 1000.\nThen with 10000.\nThen with 100000.\nThroughput stays level.\nThe report is in docs.\nAll checks pass.",
];
test("a reply the work waits on counts as a question", () => { for (const text of asks) expect([text, asksQuestion(text)]).toEqual([text, true]); });
test("an offer, an answered question and code do not", () => { for (const text of finished) expect([text, asksQuestion(text)]).toEqual([text, false]); });

test("a question keeps waiting after it was read, until it is answered, dismissed or old", () => {
  const ws = { id: "w", status: "done", seenSeq: 10, dismissedSeq: 0, snoozedUntil: 0, syncConflicts: [], behind: 0, createdAt: Date.now() } as unknown as Workspace;
  const summary = { workspaceId: "w", lastSeq: 10, lastTurnSeq: 10, lastTurnError: null, lastTurnInterrupted: false, lastActivityTs: Date.now(), lastAssistantText: asks[0] } as unknown as Summary;
  expect(attentionReason(ws, summary, null)).toBe("question");
  expect(attentionReason({ ...ws, dismissedSeq: 10 }, summary, null)).toBeNull();
  expect(attentionReason({ ...ws, status: "running" }, summary, null)).toBeNull();
  expect(attentionReason(ws, { ...summary, lastActivityTs: Date.now() - 8 * 86_400_000 }, null)).toBeNull();
  expect(attentionReason(ws, { ...summary, lastTurnInterrupted: true }, null)).toBeNull();
});

test("stopped agents come before feedback on finished work", () => {
  expect(["comments", "error", "approval"].sort((a, b) => urgency(a as never) - urgency(b as never))).toEqual(["approval", "error", "comments"]);
});

test("the question itself is shown, without what led up to it", () => {
  expect(lastQuestion("I read the code. It uses two stores. Which one should I keep?")).toBe("Which one should I keep?");
  expect(lastQuestion("All done.")).toBeNull();
});
