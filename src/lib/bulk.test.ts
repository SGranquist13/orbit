import { describe, expect, test } from "bun:test";
import { bulkEligible, bulkPartition, rangeBetween, type BulkContext } from "./bulk";
import type { Workspace } from "./ipc";

const ws = (over: Partial<Workspace> = {}) => over as Workspace;
const ctx = (over: Partial<BulkContext> = {}): BulkContext => ({ changedFiles: 0, pr: null, reason: null, ...over });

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
