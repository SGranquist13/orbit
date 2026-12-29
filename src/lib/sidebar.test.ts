import { expect, test } from "bun:test";
import { needsYou, sidebarGroups } from "./sidebar";
import type { Summary, Workspace } from "./ipc";

test("each chat is listed once, pins lead their group, old ones fall off Recent only", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({ id: String(i), updatedAt: i, pinned: i === 0 || i === 1 }));
  const g = sidebarGroups(rows, (w) => w.id === "1" || w.id === "2", (w) => w.id === "1" || w.id === "3");
  expect(g.needs.map((w) => w.id)).toEqual(["1", "2"]);
  expect(g.working.map((w) => w.id)).toEqual(["3"]);
  expect(g.recent.map((w) => w.id)).toEqual(["0", "13", "12", "11", "10", "9", "8", "7", "6"]);
});

test("a seen failure or question still waits until dismissed", () => {
  const ws = { status: "error", snoozedUntil: 0, dismissedSeq: 0, seenSeq: 9 } as Workspace;
  const summary = { lastSeq: 9, lastAssistantText: null } as Summary;
  expect(needsYou(ws, summary, null)).toBe(true);
  expect(needsYou({ ...ws, dismissedSeq: 9 }, summary, null)).toBe(false);
  expect(needsYou({ ...ws, status: "idle" }, { ...summary, lastAssistantText: "Keep it?" }, null)).toBe(true);
  expect(needsYou({ ...ws, status: "done" }, summary, "done")).toBe(false);
});
