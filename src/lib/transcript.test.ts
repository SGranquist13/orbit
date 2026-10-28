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
