import { expect, test } from "bun:test";
import { dishShape, servedWindow, stationFor } from "./kitchen";

const now = 2 * servedWindow;

test("an intervention wins over every other signal", () => {
  for (const reason of ["question", "checks", "approval", "orchConflict", "error"] as const) {
    expect(stationFor({ status: "running", goal: "running", reason, pr: "OPEN" }, now)).toBe("needs");
    expect(stationFor({ reason, pr: "MERGED", mergedAt: now }, now)).toBe("needs");
  }
  expect(stationFor({ status: "error", pr: "OPEN" }, now)).toBe("needs");
});

test("completion is ready, except while another step is running", () => {
  for (const reason of ["done", "goalDone", "orchDone", "commentsDone"] as const) {
    expect(stationFor({ reason }, now)).toBe("ready");
    expect(stationFor({ reason, goal: "running" }, now)).toBe("heat");
  }
  expect(stationFor({ changed: true }, now)).toBe("ready");
  expect(stationFor({ pr: "OPEN" }, now)).toBe("ready");
  expect(stationFor({ pr: "OPEN", status: "running" }, now)).toBe("heat");
  expect(stationFor({ split: "merging" }, now)).toBe("heat");
});

test("queued work and splits awaiting start are prep", () => {
  expect(stationFor({}, now)).toBe("prep");
  expect(stationFor({ waiting: true, changed: true }, now)).toBe("prep");
  expect(stationFor({ split: "proposed", reason: "done" }, now)).toBe("prep");
});

test("served is a rolling day using the merge or archive event", () => {
  expect(stationFor({ archivedAt: now }, now)).toBe("served");
  expect(stationFor({ pr: "MERGED", mergedAt: now - servedWindow + 1 }, now)).toBe("served");
  expect(stationFor({ archivedAt: now - servedWindow }, now)).toBeNull();
  expect(stationFor({ pr: "MERGED", mergedAt: null }, now)).toBeNull();
  expect(stationFor({ pr: "MERGED", mergedAt: now + 1 }, now)).toBeNull();
});

test("dish art is stable across station changes and varies across workspaces", () => {
  expect(dishShape("w1")).toBe("bowl");
  expect(new Set(["w1","w2","w3","w4"].map(dishShape)).size).toBe(4);
});
