import { describe, expect, test } from "bun:test";
import { conflictLine, conflictPeers, conflictsSoon, mergeOrder, readiness, waitingLabel, type OrderInput } from "./forecast";
import type { PairForecast, PrStatus } from "./ipc";

const pr = (over: Partial<PrStatus> = {}, checks: Partial<PrStatus["checks"]> = {}): PrStatus => ({
  number: 1, title: "t", url: "u", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: "", reviewers: [],
  checks: { passed: 3, failed: 0, pending: 0, failing: [], ...checks }, ...over,
});
const pair = (a: string, b: string, conflict = true, exact = true): PairForecast => ({ a, b, files: ["f.ts"], conflict, conflictFiles: conflict ? ["f.ts"] : [], exact });
const item = (id: string, p: PrStatus | null, size: number): OrderInput => ({ id, name: id.toUpperCase(), pr: p, size });

describe("readiness", () => {
  test("tiers", () => {
    expect(readiness(pr())).toBe(0);
    expect(readiness(pr({}, { pending: 1 }))).toBe(1);
    expect(readiness(pr({ reviewDecision: "REVIEW_REQUIRED" }))).toBe(1);
    expect(readiness(pr({ isDraft: true }))).toBe(2);
    expect(readiness(null)).toBe(2);
    expect(readiness(pr({ state: "MERGED" }))).toBe(2);
    expect(readiness(pr({}, { failed: 1 }))).toBe(3);
    expect(readiness(pr({ reviewDecision: "CHANGES_REQUESTED" }))).toBe(3);
  });
});

describe("mergeOrder", () => {
  test("ready and green first, smaller first", () => {
    const order = mergeOrder([item("big", pr(), 400), item("small", pr(), 20), item("red", pr({}, { failed: 1 }), 5), item("none", null, 1)], []);
    expect(order.map((o) => o.workspaceId)).toEqual(["small", "big", "none", "red"]);
    expect(order[0].reason).toBe("Ready and green");
  });
  test("of two conflicting PRs the one closer to done goes first and says so", () => {
    const order = mergeOrder([item("slow", pr({}, { pending: 2 }), 10), item("ready", pr(), 300)], [pair("slow", "ready")]);
    expect(order.map((o) => o.workspaceId)).toEqual(["ready", "slow"]);
    expect(order[0].reason).toContain("merge before SLOW");
    expect(order[1].reason).toContain("rebase after READY merges");
  });
  test("equal readiness: the smaller change goes first", () => {
    const order = mergeOrder([item("a", pr(), 90), item("b", pr(), 30)], [pair("a", "b")]);
    expect(order.map((o) => o.workspaceId)).toEqual(["b", "a"]);
  });
  test("an inexact or clean pair adds no conflict note", () => {
    const order = mergeOrder([item("a", pr(), 1), item("b", pr(), 2)], [pair("a", "b", true, false), pair("a", "b", false)]);
    expect(order.every((o) => o.reason === "Ready and green")).toBe(true);
  });
});

describe("conflicts", () => {
  test("peers only for real conflicts", () => {
    expect(conflictPeers("a", [pair("a", "b"), pair("c", "a"), pair("a", "d", false), pair("a", "e", true, false)]).map((c) => c.peer)).toEqual(["b", "c"]);
  });
  test("conflictsSoon needs both PRs open", () => {
    const pairs = [pair("a", "b")];
    expect(conflictsSoon({ id: "a" }, pairs, { a: pr(), b: pr() })).toBe(true);
    expect(conflictsSoon({ id: "a" }, pairs, { a: pr(), b: null })).toBe(false);
    expect(conflictsSoon({ id: "a" }, pairs, { a: pr({ state: "CLOSED" }), b: pr() })).toBe(false);
  });
  test("lines", () => {
    expect(conflictLine("Auth", ["a", "b"])).toBe("Conflicts with Auth in 2 files");
    expect(conflictLine("Auth", ["a"])).toBe("Conflicts with Auth in 1 file");
    expect(waitingLabel({ afterWorkspaceId: "x", afterMode: "done" }, () => "Auth")).toBe("Waiting for Auth to finish");
    expect(waitingLabel({ afterWorkspaceId: "x", afterMode: "merged" }, () => undefined)).toBe("Waiting for a workspace that is gone to merge");
    expect(waitingLabel({ afterWorkspaceId: null, afterMode: null }, () => "x")).toBeNull();
  });
});
