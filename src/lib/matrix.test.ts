import { expect, test } from "bun:test";
import { dotStrength, elapsed, phaseFor, progressFor } from "./matrix";

test("history without a plan, checks or parts does not invent a progress indicator", () => {
  expect(progressFor([], [], [])).toBe(undefined);
  expect(progressFor(undefined, undefined, [
    { text: "prior", status: "done" }, { text: "next", status: "inProgress" },
  ])).toEqual({ done: 1, total: 2, label: "steps done" });
  expect(progressFor([], [{ command: "test", ok: false, tail: "" }])).toEqual({ done: 0, total: 1, label: "checks passed" });
  expect(progressFor([{ status: "review" }, { status: "merged" }])).toEqual({ done: 1, total: 2, label: "parts merged" });
});

test("elapsed time is based on the recorded start and cannot go negative", () => {
  expect(elapsed(200, 100)).toBe("00:00");
  expect(elapsed(100, 72300)).toBe("01:12");
  expect(elapsed(100, 3830100)).toBe("1h 03m");
});

test("signal phases are stable by workspace and static signals do not animate", () => {
  const phase = phaseFor("w1");
  expect(phaseFor("w1")).toBe(phase);
  expect(new Set(["w1", "w2", "w3", "w4"].map(phaseFor)).size).toBe(4);
  for (const state of ["queued", "ready", "failed", "waiting", "running"] as const) {
    const sample = (time: number) => dotStrength(state, 0.3, 0.5, time, phase, 1);
    expect(sample(0) !== sample(2)).toBe(state === "running" || state === "waiting");
    for (let i = 0; i <= 50; i++) {
      const light = dotStrength(state, i / 50, 0.5, 0, phase, 1);
      expect(light >= 0 && light <= 1).toBe(true);
    }
  }
  expect(dotStrength("running", 0.5, 0.5, 0, phase, 1) > dotStrength("running", 0.5, 0.5, 0, phase, 0)).toBe(true);
});
