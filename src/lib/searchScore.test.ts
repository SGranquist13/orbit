import { expect, test } from "bun:test";
import { searchScore } from "./searchScore";

test("workspace words outrank conversation matches, which outrank weak fuzzy commands", () => {
  const score = (value: string, keywords?: string[]) => searchScore(value, "onboarding", keywords);
  const hit = score("history-result:w1:1");
  expect(score("workspace:w1", ["Fix Onboarding Crash"])).toBeGreaterThan(hit);
  expect(score("Open onboarding")).toBeGreaterThan(hit);
  expect(hit).toBeGreaterThan(score("Open board views.board Open Open board Toggle Open board"));
  expect(score("unrelated")).toBe(0);
});
