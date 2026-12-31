import { describe, expect, test } from "bun:test";
import { chipLabel, completion, earlierPrompts } from "./completion";
import type { StoredEvent } from "./ipc";

const prompts = ["Fix the login test", "Fix the lint errors\nthen run the tests", "Add a {{thing}} to the sidebar"];

describe("completion", () => {
  test("offers the rest of the newest prompt that starts the same way", () => {
    expect(completion("Fix the l", prompts)).toBe("ogin test");
    expect(completion("fix the li", prompts)).toBe("nt errors");
  });
  test("needs three characters and a longer match", () => {
    expect(completion("Fi", prompts)).toBe("");
    expect(completion("   ", prompts)).toBe("");
    expect(completion("Fix the login test", prompts)).toBe("");
    expect(completion("Deploy", prompts)).toBe("");
  });
  test("line breaks must match, and nothing past the next one is offered", () => {
    expect(completion("Fix the login\n", prompts)).toBe("");
    expect(completion("Fix the lint errors\nthen", prompts)).toBe(" run the tests");
    expect(completion("Fix the lint errors", prompts)).toBe("");
  });
  test("stops before a template blank and stays out of commands", () => {
    expect(completion("Add a", prompts)).toBe("");
    expect(completion("/ship", ["/ship it now"])).toBe("");
    expect(completion("#rev", ["#review this"])).toBe("");
  });
  test("cuts a very long offer at a word", () => {
    const offer = completion("abc", [`abc ${"word ".repeat(100)}`]);
    expect(offer.length <= 160).toBe(true);
    expect(offer.endsWith("word")).toBe(true);
  });
});

test("earlier prompts are the user's own, newest first, once each", () => {
  const sent = (text: string, extra: object = {}) => ({ seq: 0, ts: 0, event: { type: "userMessage", text, ...extra } }) as StoredEvent;
  const events = [sent("first"), sent("args", { skill: "shipkit:ship" }), sent("from slack", { origin: "slack" }),
    sent("by orbit", { skill: "orbit:goal" }), sent("/compact"), sent("first")];
  expect(earlierPrompts(events)).toEqual(["first", "/shipkit:ship args"]);
  expect(earlierPrompts(events, 1)).toEqual(["first"]);
});

test("a chip never shows a template's blanks", () => {
  expect(chipLabel("Fix a bug ({{what}})")).toBe("Fix a bug");
  expect(chipLabel("Upgrade {{dependency}} to {{version}}")).toBe("Upgrade a dependency");
  expect(chipLabel("Write tests for {{module}}")).toBe("Write tests");
  expect(chipLabel("{{area}} review")).toBe("review");
  expect(chipLabel("{{x}}")).toBe("Template");
});
