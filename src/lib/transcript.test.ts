import { expect, test } from "bun:test";
import { fold } from "./transcript";

test("hand-off brief is its own collapsible block after the reset", () => {
  expect(fold([
    { seq: 1, ts: 0, event: { type: "sessionReset" } },
    { seq: 2, ts: 0, event: { type: "handoffBrief", text: "## Where the last session left off", fallback: true } },
  ])).toEqual([
    { kind: "sessionReset", key: "1" },
    { kind: "handoffBrief", key: "2", text: "## Where the last session left off", fallback: true },
  ]);
});


test("checks fold running and final into one block and mark Orbit feedback", () => {
  const base = { type: "checks" as const, command: "npm test", tail: null, attempt: 1, max: 2, durationMs: null };
  const blocks = fold([
    { seq: 1, ts: 0, event: { ...base, status: "running" } },
    { seq: 2, ts: 0, event: { ...base, status: "failed", tail: "failure", durationMs: 12000 } },
    { seq: 3, ts: 0, event: { type: "userMessage", text: "Fix it", skill: "orbit:checks" } },
    { seq: 4, ts: 0, event: { ...base, status: "passed", durationMs: 1000 } },
  ]);
  expect(blocks.map((b) => b.kind)).toEqual(["checks", "user", "checks"]);
  expect(blocks[0]).toEqual({ kind: "checks", key: "1", sentFix: true, event: { ...base, status: "failed", tail: "failure", durationMs: 12000 } });
  expect(blocks[2]).toEqual({ kind: "checks", key: "4", event: { ...base, status: "passed", durationMs: 1000 } });
});


test("a new user turn removes a stale running check without hiding failures", () => {
  const running = { type: "checks" as const, status: "running" as const, command: "npm test", tail: null, attempt: 0, max: 2, durationMs: null };
  const events = [
    { seq: 1, ts: 0, event: running },
    { seq: 2, ts: 0, event: { type: "userMessage" as const, text: "New request" } },
    { seq: 3, ts: 0, event: { type: "turnStarted" as const } },
  ];
  expect(fold(events).map((b) => b.kind)).toEqual(["user"]);
  expect(fold([{ seq: 1, ts: 0, event: { ...running, status: "failed" } }, ...events.slice(1)]).map((b) => b.kind)).toEqual(["checks", "user"]);
});


test("goal transitions remain quiet persistent transcript blocks", () => {
  const blocks = fold([{ seq: 1, ts: 0, event: { type: "goal", status: "paused", reason: "You took over", turn: 3, maxTurns: 20 } }]);
  expect(blocks).toEqual([{ kind: "goal", key: "1", event: { type: "goal", status: "paused", reason: "You took over", turn: 3, maxTurns: 20 } }]);
});


test("pausing a goal removes its pending checks indicator", () => {
  const blocks = fold([
    { seq: 1, ts: 0, event: { type: "checks", status: "running", command: "npm test", tail: null, attempt: 1, max: 20, durationMs: null } },
    { seq: 2, ts: 0, event: { type: "goal", status: "paused", reason: "Paused by you", turn: 1, maxTurns: 20 } },
  ]);
  expect(blocks.map(b => b.kind)).toEqual(["goal"]);
});

test("orchestration transitions stay in the lead transcript as quiet lines", () => {
  const event = { type: "orchestration" as const, status: "merged", part: 1, title: "Checks", detail: "Merged into the lead" };
  expect(fold([{ seq: 1, ts: 0, event }])).toEqual([{ kind: "orchestration", key: "1", event }]);
});
