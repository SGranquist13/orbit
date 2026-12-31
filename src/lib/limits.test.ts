import { expect, test } from "bun:test";
import { tightestLimit } from "./limits";

const now = 1_000_000;
const later = now / 1000 + 60;
const plan = (windows: [string, number, number | null][], status: string | null = null) =>
  ({ agent: "claude" as const, status, windows: windows.map(([kind, usedPercent, resetsAt]) => ({ kind, usedPercent, resetsAt })) });

test("the warning names the window closest to its limit", () => {
  expect(tightestLimit(plan([["fiveHour", 40, later], ["weekly", 89, later]]), now)).toEqual({ level: "warn", pct: 89, kind: "weekly" });
  expect(tightestLimit(plan([["fiveHour", 40, later]]), now)?.level).toBe("ok");
  expect(tightestLimit(plan([["weekly", 60, later]], "rejected"), now)).toEqual({ level: "bad", pct: 100, kind: "weekly" });
});

test("a window that has reset no longer warns", () => {
  expect(tightestLimit(plan([["fiveHour", 95, now / 1000 - 1], ["weekly", 30, later]]), now)).toEqual({ level: "ok", pct: 30, kind: "weekly" });
  expect(tightestLimit(plan([["fiveHour", 100, now / 1000 - 1]], "rejected"), now)).toBeNull();
});
