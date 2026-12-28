import { describe, expect, test } from "bun:test";
import { mockTemplates } from "./mock";
import { optionsOf, preset, presetOf, toOptions, withOptions } from "./options";

const base = mockTemplates()[2];

describe("options for one run", () => {
  test("unchanged options are the toolbox itself", () => {
    const { options, problems } = toOptions(optionsOf(base));
    expect(problems).toEqual([]);
    expect(withOptions(base, options)).toEqual(base);
    expect(presetOf(base, optionsOf(base))).toBe("standard");
  });

  test("presets change passes and reviewers and keep the rest", () => {
    const mine = { ...optionsOf(base), tokens: "5000", test: "make test" };
    const quick = preset(base, "quick", mine);
    expect([quick.passes, quick.lanes, quick.tokens, quick.test]).toEqual(["1", ["correctness"], "5000", "make test"]);
    expect(presetOf(base, quick)).toBe("quick");
    const thorough = preset(base, "thorough", mine);
    expect(thorough.lanes).toHaveLength(base.lanes.length);
    expect(presetOf(base, { ...thorough, passes: "7" })).toBeNull();
  });

  test("an own check becomes one more reviewer", () => {
    const { options } = toOptions({ ...optionsOf(base), lanes: [], extraCheck: " Check the wording. " });
    expect(withOptions(base, options).lanes.filter((l) => l.enabled).map((l) => [l.id, l.prompt])).toEqual([["your_check", "Check the wording."]]);
  });

  test("limits can be left out and bad numbers are refused", () => {
    const none = toOptions({ ...optionsOf(base), tokens: "", minutes: " " });
    expect([none.options.maxTokens, none.options.maxMinutes, none.problems]).toEqual([null, null, []]);
    expect(toOptions({ ...optionsOf(base), tokens: "250,000" }).options.maxTokens).toBe(250000);
    expect(toOptions({ ...optionsOf(base), passes: "0", tokens: "lots", minutes: "1.5" }).problems).toHaveLength(3);
  });
});
