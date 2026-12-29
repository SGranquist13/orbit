import { expect, test } from "bun:test";
import { mergeLabel, mergeQuestion } from "./merge";

test("names the configured merge method", () => {
  expect([mergeLabel("squash"), mergeLabel("merge"), mergeLabel("rebase")]).toEqual(["Squash & merge", "Merge commit", "Rebase & merge"]);
  expect(mergeQuestion("squash", 7)).toBe("Squash-merge #7 into the base branch?");
  expect(mergeQuestion("merge", 7)).toBe("Merge #7 into the base branch with a merge commit?");
  expect(mergeQuestion("rebase", 7)).toBe("Rebase-merge #7 into the base branch?");
  expect(mergeLabel(undefined)).toBe("Merge");
});
