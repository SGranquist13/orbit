import { describe, expect, test } from "bun:test";
import type { PrReviewer, PrStatus } from "./ipc";
import { canMerge, prRepo, shipStep } from "./shipState";

const pr = (over: Partial<PrStatus> = {}, checks: Partial<PrStatus["checks"]> = {}): PrStatus => ({
  number: 1, title: "t", url: "u", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: "", reviewers: [],
  checks: { passed: 3, failed: 0, pending: 0, failing: [], ...checks }, ...over,
});
const maya = (state: PrReviewer["state"]) => [{ login: "maya", state }];

describe("shipping a pull request", () => {
  test("a required review blocks the merge until it is given", () => {
    const required = pr({ reviewDecision: "REVIEW_REQUIRED" });
    expect(shipStep(required)).toEqual({ headline: "Needs a review", next: "review" });
    expect(canMerge(required)).toBe(false);
    const asked = pr({ reviewDecision: "REVIEW_REQUIRED", reviewers: maya("waiting") });
    expect(shipStep(asked)).toEqual({ headline: "Waiting for review", next: null });
    expect(canMerge(asked)).toBe(false);
    const approved = pr({ reviewDecision: "APPROVED", reviewers: maya("approved") });
    expect(shipStep(approved)).toEqual({ headline: "Ready to merge", next: "merge" });
    expect(canMerge(approved)).toBe(true);
  });

  test("one of two required approvals still waits", () => {
    const one = pr({ reviewDecision: "REVIEW_REQUIRED", reviewers: maya("approved") });
    expect(shipStep(one).headline).toBe("Needs a review");
    expect(canMerge(one)).toBe(false);
  });

  test("without a review rule you can merge, even while someone you asked is reading", () => {
    expect(shipStep(pr()).next).toBe("merge");
    const asked = pr({ reviewers: maya("waiting") });
    expect(shipStep(asked)).toEqual({ headline: "Waiting for review", next: null });
    expect(canMerge(asked)).toBe(true);
    expect(shipStep(pr({ reviewers: maya("changes") })).next).toBe("comments");
  });

  test("conflicts, checks and drafts come before the review", () => {
    const required = { reviewDecision: "REVIEW_REQUIRED" } as const;
    expect(shipStep(pr({ ...required, mergeable: "CONFLICTING" })).next).toBe("rebase");
    expect(shipStep(pr(required, { failed: 2 }))).toEqual({ headline: "2 checks fail", next: "fix" });
    expect(shipStep(pr({ ...required, isDraft: true })).next).toBe("ready");
    expect(shipStep(pr(required, { pending: 1 }))).toEqual({ headline: "Checks are running", next: "review" });
    expect(shipStep(pr({ reviewDecision: "CHANGES_REQUESTED" })).next).toBe("comments");
    for (const p of [pr({ isDraft: true }), pr({}, { pending: 1 }), pr({}, { failed: 1 }), pr({ state: "MERGED" }), null]) expect(canMerge(p)).toBe(false);
  });

  test("finds the repository in a pull request link", () => {
    expect(prRepo("https://github.com/acme/relay/pull/12")).toBe("acme/relay");
    expect(prRepo("https://github.example.com/a/b.c/pull/3/files")).toBe("a/b.c");
    expect(prRepo("u")).toBeNull();
  });
});
