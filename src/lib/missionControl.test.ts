import { expect, test } from "bun:test";
import { doneWindow, stationFor } from "./missionControl";

const now = 2 * doneWindow;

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
    expect(stationFor({ reason, goal: "running" }, now)).toBe("running");
  }
  expect(stationFor({ changed: true }, now)).toBe("ready");
  expect(stationFor({ pr: "OPEN" }, now)).toBe("ready");
  expect(stationFor({ pr: "OPEN", status: "running" }, now)).toBe("running");
  expect(stationFor({ split: "merging" }, now)).toBe("running");
});

test("queued work and splits awaiting start wait in the backlog", () => {
  expect(stationFor({}, now)).toBe("backlog");
  expect(stationFor({ waiting: true, changed: true }, now)).toBe("backlog");
  expect(stationFor({ split: "proposed", reason: "done" }, now)).toBe("backlog");
});

test("done is a rolling day using the merge or archive event", () => {
  expect(stationFor({ archivedAt: now }, now)).toBe("done");
  expect(stationFor({ pr: "MERGED", mergedAt: now - doneWindow + 1 }, now)).toBe("done");
  expect(stationFor({ archivedAt: now - doneWindow }, now)).toBeNull();
  expect(stationFor({ pr: "MERGED", mergedAt: null }, now)).toBeNull();
  expect(stationFor({ pr: "MERGED", mergedAt: now + 1 }, now)).toBeNull();
});
