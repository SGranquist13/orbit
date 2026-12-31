import { describe, expect, test } from "bun:test";
import type { Toolbox, ToolboxRun } from "../ipc";
import { basis, CONNECTED_APPS, estimate, limitNote, NEW_FILE, range, rough, START } from "./estimate";
import { mockTemplates } from "./mock";

const base = mockTemplates()[2];
const box = (patch: Partial<Toolbox["loop"]> = {}, lanes = 4): Toolbox => ({
  ...base,
  loop: { ...base.loop, maxIterations: 3, reReview: "targeted", ...patch },
  lanes: base.lanes.map((l, i) => ({ ...l, enabled: i < lanes })),
});
const call = (step: "planning" | "writing" | "reviewing", tokens: number, agent: "claude" | "codex" = "claude") => ({ step, agent, tokens });
const run = (createdAt: number, patch: Partial<ToolboxRun> = {}) =>
  ({ repoId: "r", createdAt, state: "complete", calls: [call("planning", 10_000), call("writing", 40_000), call("reviewing", 5_000)], ...patch }) as ToolboxRun;
const [p, w, v] = [START.planning, START.writing, START.reviewing];

describe("the token estimate", () => {
  test("low is one clean pass, high every pass with some reviewers again", () => {
    const e = estimate(box(), "r", []);
    expect([e.low, e.high, e.runs]).toEqual([p[0] + w[0] + 4 * v[0], p[1] + 3 * w[1] + 4 * v[1] * 2, 0]);
    expect(estimate(box({ reReview: "full" }), "r", []).high).toBe(p[1] + 3 * w[1] + 12 * v[1]);
    expect(estimate(box({ maxIterations: 1 }, 0), "r", []).high).toBe(p[1] + w[1]);
    expect(basis(e)).toBe("A rough guess until you have run a few here.");
  });

  test("connected apps add to each writing turn of a Claude implementer only", () => {
    const apps = { ...box(), useConnectedApps: true };
    expect(estimate(apps, "r", []).high - estimate(box(), "r", []).high).toBe(3 * CONNECTED_APPS[1]);
    const codex = { ...apps, implementer: { ...apps.implementer, agent: "codex" as const } };
    expect(estimate(codex, "r", []).high).toBe(estimate(box(), "r", []).high);
  });

  test("three finished runs here replace the starting values, per agent", () => {
    const runs = [run(1), run(2), run(3)];
    const e = estimate(box({ maxIterations: 1 }), "r", runs);
    expect([e.low, e.high, e.runs]).toEqual([70_000, 70_000, 3]);
    expect(basis(e)).toBe("Based on your last 3 runs here.");
    expect(estimate(box(), "r", runs.slice(1)).runs).toBe(0);
    expect(estimate(box(), "elsewhere", runs).runs).toBe(0);
    const codex = { ...box(), implementer: { ...box().implementer, agent: "codex" as const } };
    expect(estimate(codex, "r", runs).runs).toBe(0);
  });

  test("old runs and unfinished ones do not count, but their completed calls do", () => {
    const old = [run(1, { calls: [] }), run(2, { calls: [] }), run(3)];
    expect(estimate(box(), "r", old).runs).toBe(0);
    const stopped = run(4, { state: "stopped", calls: [call("writing", 80_000), call("writing", 80_000), call("writing", 80_000)] });
    expect(estimate(box(), "r", [run(1), run(2), stopped]).runs).toBe(0);
    const e = estimate(box({ maxIterations: 1 }, 0), "r", [run(1), run(2), run(3), stopped]);
    expect([e.low, e.high, e.runs]).toEqual([10_000 + 40_000, 10_000 + 80_000, 3]);
  });

  test("once planned, planning is left out and the named files are added", () => {
    const e = estimate(box({ maxIterations: 1 }, 1), "r", [], { bytes: 4_000, newFiles: 2 });
    const extra = 1_000 + 2 * NEW_FILE;
    expect([e.low, e.high]).toEqual([w[0] + extra + v[0], w[1] + extra + v[1] + 1_000]);
  });

  test("is rounded to two figures", () => {
    expect([rough(62_400), rough(151_000), rough(1_234_567), rough(8_420), rough(0)]).toEqual([62_000, 150_000, 1_200_000, 8_400, 0]);
  });

  test("says what each end of the range means", () => {
    const e = { low: 62_400, high: 409_000, runs: 0 };
    expect(range(e, 3)).toBe("about 62,000 tokens if the first pass is clean, up to 410,000 if every pass is needed");
    expect(range(e, 1)).toBe("62,000 to 410,000 tokens");
  });

  test("warns about a limit and never more than that", () => {
    const e = { low: 100, high: 300, runs: 0 };
    expect([limitNote(e, null), limitNote(e, 300)]).toEqual([null, null]);
    expect(limitNote(e, 200)!.warn).toBe(false);
    expect(limitNote(e, 99)!.warn).toBe(true);
    expect(limitNote(e, 350, 260)!.warn).toBe(true);
  });
});
