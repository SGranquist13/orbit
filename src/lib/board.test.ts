import { describe, expect, test } from "bun:test";
import { bulkEligible, bulkPartition, columnFor, moveAllowed, rangeBetween, recentlyArchived, type BulkContext } from "./board";
import type { Workspace } from "./ipc";

const ws = (over: Partial<Workspace> = {}) => over as Workspace;
const sum = { workspaceId: "w" };
const ctx = (over: Partial<BulkContext> = {}): BulkContext => ({ changedFiles: 0, pr: null, reason: null, ...over });

describe("columnFor", () => {
  test("running and goal running", () => {
    expect(columnFor(ws({ status: "running" }), sum, null, undefined)).toBe("running");
    expect(columnFor(ws({ status: "idle" }), sum, null, { status: "running" })).toBe("running");
    // A running workspace is never "Needs you", whatever the reason says.
    expect(columnFor(ws({ status: "running" }), sum, null, undefined, "question")).toBe("running");
  });
  test("needs you wins over review", () => {
    expect(columnFor(ws({ status: "idle" }), sum, { state: "OPEN" }, undefined, "checks")).toBe("needs");
    // Finished work waits for a look, not for an answer.
    expect(columnFor(ws({ status: "done" }), sum, null, undefined, "done")).toBe("review");
    expect(columnFor(ws({ status: "done" }), sum, null, undefined, "contextFull")).toBe("review");
  });
  test("open PR without a reason is in review", () => {
    expect(columnFor(ws({ status: "done" }), sum, { state: "OPEN" }, undefined)).toBe("review");
    expect(columnFor(ws({ status: "done" }), undefined, { state: "OPEN" }, undefined)).toBe("review");
  });
  test("merged is done even when a reason remains", () => {
    expect(columnFor(ws({ status: "idle" }), sum, { state: "MERGED" }, undefined, "done")).toBe("done");
  });
  test("nothing going on stays off the board", () => {
    expect(columnFor(ws({ status: "idle" }), sum, null, undefined)).toBeNull();
    expect(columnFor(ws({ status: "idle" }), sum, { state: "CLOSED" }, undefined)).toBeNull();
    expect(columnFor(ws({ status: "idle" }), undefined, null, undefined)).toBeNull();
  });
});

describe("recentlyArchived", () => {
  test("seven day window", () => {
    const now = 10 * 86_400_000;
    expect(recentlyArchived({ updatedAt: now - 3 * 86_400_000 }, now)).toBe(true);
    expect(recentlyArchived({ updatedAt: now - 9 * 86_400_000 }, now)).toBe(false);
  });
});

describe("moveAllowed", () => {
  test("only the two explicit drags", () => {
    expect(moveAllowed("backlog", "running")).toBe(true);
    expect(moveAllowed("needs", "done")).toBe(true);
    expect(moveAllowed("running", "needs")).toBe(false);
    expect(moveAllowed("running", "done")).toBe(false);
    expect(moveAllowed("done", "needs")).toBe(false);
    expect(moveAllowed("backlog", "backlog")).toBe(false);
    expect(moveAllowed("review", "done")).toBe(false);
    expect(moveAllowed("review", "done", "done")).toBe(true);
  });
});

describe("bulkEligible", () => {
  const idle = ws({ status: "idle", behind: 0, ahead: 0, syncConflicts: [] });
  test("message applies to everything", () => {
    expect(bulkEligible("message", ws({ status: "running" }), ctx()).ok).toBe(true);
  });
  test("sync needs a workspace that is behind and not running", () => {
    expect(bulkEligible("sync", { ...idle, behind: 2 }, ctx()).ok).toBe(true);
    expect(bulkEligible("sync", { ...idle, syncConflicts: ["a.ts"] }, ctx()).ok).toBe(true);
    expect(bulkEligible("sync", idle, ctx())).toEqual({ ok: false, reason: "Already up to date" });
    expect(bulkEligible("sync", { ...idle, status: "running", behind: 2 }, ctx())).toEqual({ ok: false, reason: "Running" });
  });
  test("ship needs changes and no open PR", () => {
    expect(bulkEligible("ship", idle, ctx({ changedFiles: 2 })).ok).toBe(true);
    expect(bulkEligible("ship", { ...idle, ahead: 1 }, ctx()).ok).toBe(true);
    expect(bulkEligible("ship", idle, ctx())).toEqual({ ok: false, reason: "No changes" });
    expect(bulkEligible("ship", idle, ctx({ changedFiles: 2, pr: { state: "OPEN" } }))).toEqual({ ok: false, reason: "Already has an open PR" });
    expect(bulkEligible("ship", idle, ctx({ changedFiles: 2, pr: { state: "MERGED" } })).ok).toBe(true);
  });
  test("archive skips running ones", () => {
    expect(bulkEligible("archive", idle, ctx()).ok).toBe(true);
    expect(bulkEligible("archive", { ...idle, status: "running" }, ctx()).ok).toBe(false);
  });
  test("dismiss needs an inbox row", () => {
    expect(bulkEligible("dismiss", idle, ctx({ reason: "done" })).ok).toBe(true);
    expect(bulkEligible("dismiss", idle, ctx()).ok).toBe(false);
  });
});

describe("bulkPartition and rangeBetween", () => {
  test("splits eligible from skipped", () => {
    const items = [{ id: "a" }, { id: "b" }];
    const r = bulkPartition(items, (i) => (i.id === "a" ? { ok: true } : { ok: false, reason: "no" }));
    expect(r.eligible).toEqual([{ id: "a" }]);
    expect(r.skipped).toEqual([{ item: { id: "b" }, reason: "no" }]);
  });
  test("ranges are inclusive and order independent", () => {
    const order = ["a", "b", "c", "d"];
    expect(rangeBetween(order, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(order, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(order, null, "c")).toEqual(["c"]);
    expect(rangeBetween(order, "x", "c")).toEqual(["c"]);
    expect(rangeBetween(order, "a", "zz")).toEqual([]);
  });
});

test("a working toolbox run is running, and its reason counts before any message exists", () => {
  expect(columnFor(ws({ status: "idle" }), undefined, null, undefined, null, true)).toBe("running");
  expect(columnFor(ws({ status: "idle" }), undefined, null, undefined, "toolbox")).toBe("needs");
});
