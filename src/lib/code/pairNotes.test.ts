import { expect, test } from "bun:test";
import { notesForTurn } from "./pairNotes";
import type { AgentEvent } from "../ipc";

test("pair gutters restore persistent notes and clear at the next turn", () => {
  const note = { path: "add.js", line: 1, severity: "warn" as const, text: "Subtracts instead of adding." };
  const stored = (events: AgentEvent[]) => events.map((event, seq) => ({ seq, ts: 0, event }));
  const events: AgentEvent[] = [{ type: "turnStarted" }, { type: "pairNotes", notes: [note] }, { type: "message", text: "done" }];
  expect(notesForTurn(stored(events))).toEqual([note]);
  expect(notesForTurn(stored([...events, { type: "turnStarted" }]))).toEqual([]);
  expect(notesForTurn(stored([...events, { type: "sessionReset" }]))).toEqual([]);
});
