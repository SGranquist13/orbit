import { expect, test } from "bun:test";
import { attentionReason, contextAlmostFull, reasonMeta, ruleSuggestions } from "./attention";
import type { Summary, Workspace } from "./ipc";

const ws: Workspace = {
  id: "w", repoId: "r", name: "Task", branch: "task", path: "/task", agent: "claude", model: null,
  status: "done", agentSessionId: null, issueNumber: null, createdAt: Date.now(), updatedAt: Date.now(),
  seenSeq: 10, dismissedSeq: 0, profile: null, disabledPacks: [], disabledMcpServers: [], snoozedUntil: 0,
  checksFailed: false, checksCommand: null, checksOutput: null, syncConflicts: [], behind: 0, ahead: 0,
  routineId: null, attemptGroup: null, teammate: null,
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
