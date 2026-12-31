import { expect, test } from "bun:test";
import { nearest_sha_for_turn, turns_with_commits } from "./transcript";
import type { StoredEvent } from "./ipc";

test("turns_with_commits keeps turn labels, empty turns, and nearest save points", () => {
  const done = { type: "turnCompleted" as const, durationMs: 1, costUsd: null, isError: false, error: null };
  const events: StoredEvent[] = [
    { seq: 1, ts: 0, event: { type: "userMessage", text: "First line\nmore" } },
    { seq: 2, ts: 0, event: done },
    { seq: 3, ts: 0, event: { type: "userMessage", text: "Change file" } },
    { seq: 4, ts: 0, event: done, commitSha: "abc1234" },
    { seq: 5, ts: 0, event: { type: "userMessage", text: "No changes" } },
    { seq: 6, ts: 0, event: done },
    { seq: 7, ts: 0, event: { type: "userMessage", text: "Another change" } },
    { seq: 8, ts: 0, event: done, commitSha: "def5678" },
    { seq: 9, ts: 0, event: { type: "userMessage", text: "Still running" } },
  ];
  const turns = turns_with_commits(events);
  expect(turns.map(t => [t.turn, t.sha, t.previous, t.saved])).toEqual([
    [1, null, null, false], [2, "abc1234", null, true], [3, "abc1234", "abc1234", false], [4, "def5678", "abc1234", true],
  ]);
  expect(turns[0].message).toBe("First line");
  expect(nearest_sha_for_turn(turns, 1)).toBeNull();
  expect(nearest_sha_for_turn(turns, 3)).toBe("abc1234");
  expect(nearest_sha_for_turn(turns, 99)).toBe("def5678");
  expect(turns_with_commits([])).toEqual([]);
});
