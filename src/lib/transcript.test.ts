import { expect, test } from "bun:test";
import { carriedOn, failureTail, fold, type Block } from "./transcript";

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


test("preview images survive transcript reload after a completed turn", () => {
  const image = { path: "images/w/abc.png", mediaType: "image/png" };
  const blocks = fold([
    { seq: 1, ts: 0, event: { type: "turnCompleted", durationMs: 12, costUsd: null, isError: false, error: null } },
    { seq: 2, ts: 1, event: { type: "preview", image, url: "http://localhost:4321/dashboard", width: 390 } },
    { seq: 3, ts: 2, event: { type: "info", message: "Preview screenshot skipped" } },
  ]);
  expect(blocks.map(b => b.kind)).toEqual(["turnEnd", "preview", "info"]);
  expect(blocks[1]).toEqual({ kind: "preview", key: "2", image, url: "http://localhost:4321/dashboard", width: 390 });
});


test("a delayed preview stays under its own turn after another turn starts", () => {
  const end = { type: "turnCompleted" as const, durationMs: 10, costUsd: null, isError: false, error: null };
  const blocks = fold([
    { seq: 1, ts: 0, event: end },
    { seq: 2, ts: 1, event: { type: "userMessage", text: "Next turn" } },
    { seq: 3, ts: 2, event: end },
    { seq: 4, ts: 3, event: { type: "preview", image: { path: "a.png", mediaType: "image/png" }, url: "http://localhost:123/", width: 768, turnSeq: 1 } },
  ]);
  expect(blocks.map(b => b.kind)).toEqual(["turnEnd", "preview", "user", "turnEnd"]);
});


test("pair notes fold into a quiet block, including after completion", () => {
  const notes = [{ path: "add.js", line: 1, severity: "warn" as const, text: "Subtracts instead of adding." }];
  const blocks = fold([
    { seq: 1, ts: 0, event: { type: "turnStarted" } },
    { seq: 2, ts: 0, event: { type: "pairNotes", notes } },
    { seq: 3, ts: 0, event: { type: "turnCompleted", durationMs: null, costUsd: null, isError: false, error: null } },
    { seq: 4, ts: 0, event: { type: "pairNotes", notes } },
  ]);
  expect(blocks.map(b => b.kind)).toEqual(["pairNotes", "turnEnd"]);
  expect(blocks[0]).toEqual({ kind: "pairNotes", key: "2", notes: [...notes, ...notes] });
  expect(notes).toHaveLength(1);
});

test("a failed turn is shown once, with a next step", () => {
  const failed = (error: string) => ({ type: "turnCompleted" as const, durationMs: null, costUsd: null, isError: true, error });
  const auth = "Failed to authenticate. API Error: 401";
  const blocks = fold([
    { seq: 1, ts: 0, event: { type: "message", text: auth } },
    { seq: 2, ts: 0, event: failed(auth) },
    { seq: 3, ts: 0, event: failed("The agent exited (code 3) before finishing the turn.\nboom") },
    { seq: 4, ts: 0, event: { type: "exited", code: 3, stderr: "boom" } },
  ]);
  expect(blocks.map((b) => b.kind)).toEqual(["turnEnd", "turnEnd"]);
  const errors = blocks.map((b) => (b.kind === "turnEnd" ? b.error ?? "" : ""));
  expect(errors[0].includes("Sign in again")).toBe(true);
  expect(errors[1].includes("Send a message to try again")).toBe(true);
});

test("a turn cut off by closing Orbit says why; a stopped turn stays plain", () => {
  const end = (error: string | null) => ({ type: "turnCompleted" as const, durationMs: null, costUsd: null, isError: false, interrupted: true, error });
  const blocks = fold([{ seq: 1, ts: 0, event: end("Orbit closed before this turn finished.") }, { seq: 2, ts: 0, event: end(null) }]);
  expect(blocks.map((b) => (b.kind === "turnEnd" ? b.note : ""))).toEqual(["Orbit closed before this turn finished.", undefined]);
});

test("a failed command the agent worked past is not shown as where it stopped", () => {
  const tools: Block = { kind: "tools", key: "t", calls: [] };
  const said: Block = { kind: "assistant", key: "a", text: "ok" };
  const asked: Block = { kind: "user", key: "u", text: "next" };
  expect(carriedOn([tools, said], 0)).toBe(true);
  expect(carriedOn([tools, asked, said], 0)).toBe(false);
  expect(carriedOn([tools], 0)).toBe(false);
  expect(failureTail("Exit code 1\nM README.md\n\na\r\nb\nno pull requests found\n", 2)).toBe("b\nno pull requests found");
});
