import { describe, expect, test } from "bun:test";
import type { Template } from "./ipc";
import { appendPrompt, fill, placeholders, rankTemplates, unfilled } from "./templates";

describe("placeholders", () => {
  test("distinct names in order, with defaults", () => {
    expect(placeholders("Upgrade {{dependency}} to {{version:latest}} and {{dependency}}")).toEqual([
      { name: "dependency", def: null },
      { name: "version", def: "latest" },
    ]);
  });
  test("a repeated name keeps the first default", () => {
    expect(placeholders("{{a}} {{a:one}} {{a:two}}")).toEqual([{ name: "a", def: "one" }]);
  });
  test("code braces and spaced slots are literal", () => {
    expect(placeholders("fn f() { if x { y } } {{ spaced }} {{1x}} {{a:b\nc}}")).toEqual([]);
  });
});

describe("fill", () => {
  test("values, then defaults, blank counts as missing", () => {
    const body = "Upgrade {{dependency}} to {{version:latest}}";
    expect(fill(body, { dependency: "react", version: "19" })).toBe("Upgrade react to 19");
    expect(fill(body, { dependency: "react", version: "  " })).toBe("Upgrade react to latest");
  });
  test("a missing value throws naming it", () => {
    expect(() => fill("Fix {{what}} in {{where}}", { what: "x" })).toThrow("where");
  });
  test("loose leaves unfilled blanks in place", () => {
    expect(fill("Fix {{what}} ({{how:safely}})", {}, true)).toBe("Fix {{what}} (safely)");
  });
  test("repeated names share one value; braces in code survive", () => {
    expect(fill("{{w}}, {{w}}! if (a) { b }", { w: "hi" })).toBe("hi, hi! if (a) { b }");
  });
});

describe("rankTemplates", () => {
  const t = (name: string): Template => ({ id: name, name, body: "", agent: null, model: null, profile: null, runAsGoal: false, goalChecks: [], createdAt: 0, updatedAt: 0 });
  const list = [t("Refactor {{area}}"), t("Add tests for {{path}}"), t("Fix a bug ({{what}})")];
  test("prefix first, then word prefix, then substring", () => {
    expect(rankTemplates(list, "f").map((x) => x.name)).toEqual(["Fix a bug ({{what}})", "Add tests for {{path}}", "Refactor {{area}}"]);
    expect(rankTemplates(list, "tests").map((x) => x.name)).toEqual(["Add tests for {{path}}"]);
    expect(rankTemplates(list, "").length).toBe(3);
    expect(rankTemplates(list, "zzz")).toEqual([]);
  });
});

test("text added to an open task keeps what was typed", () => {
  expect(appendPrompt("  ", "added")).toBe("added");
  expect(appendPrompt("same", "same")).toBe("same");
  expect(appendPrompt("typed", "added")).toBe("typed\n\nadded");
});

test("a required blank only blocks while it is still in the prompt", () => {
  const body = "Fix {{what}} ({{how:safely}})";
  expect(unfilled(body, fill(body, {}, true))).toEqual(["what"]);
  expect(unfilled(body, fill(body, { what: "login" }, true))).toEqual([]);
  expect(unfilled(body, "something else entirely")).toEqual([]);
});
