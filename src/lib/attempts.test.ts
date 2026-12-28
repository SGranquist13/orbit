import { expect, test } from "bun:test";
import { rankAttempts } from "./attempts";
import type { Attempt } from "./ipc";

const attempt = (workspaceId: string, checks: string, filesChanged: number, additions: number) =>
  ({ workspaceId, finished: true, summary: { checks, filesChanged, additions, deletions: 0 } }) as unknown as Attempt;

test("an attempt that changed nothing is never the best one", () => {
  const ranked = rankAttempts([attempt("empty", "none", 0, 0), attempt("changed", "none", 1, 1)]);
  expect(ranked.map((a) => a.workspaceId)).toEqual(["changed", "empty"]);
  expect(rankAttempts([attempt("empty", "pass", 0, 0), attempt("failing", "fail", 1, 4)])[0].workspaceId).toBe("failing");
});
