import { expect, test } from "bun:test";
import { mockInsightsCommand } from "./mock";
import type { OutcomesReport, OrbitServerStatus, WeeklyDigest } from "./api";
import { fold } from "../transcript";
test("insights mock is isolated and only handles its own commands", () => {
  expect(mockInsightsCommand("list_workspaces", {})).toBe(undefined);
  const r = mockInsightsCommand("insights_report", { days: 7 }) as OutcomesReport;
  expect(r.totals.merged).toBe(8);
  expect(r.prompts.length).toBeGreaterThan(0);
  expect(r.groups.some(g => g.label.startsWith("orchestration:"))).toBe(true);
  expect(r.runs.some(r => r.attention)).toBe(true);
});
test("MCP origin survives folding into the transcript", () => {
  const blocks = fold([{ seq: 1, ts: 0, event: { type: "userMessage", text: "orbit", origin: "mcp" } }]);
  expect(blocks[0].kind).toBe("user");
  if (blocks[0].kind === "user") { expect(blocks[0].text).toBe("orbit"); expect(blocks[0].origin).toBe("mcp"); }
});
test("mock token regenerates and digest dismisses", () => {
  const before = mockInsightsCommand("mcp_server_status", {}) as OrbitServerStatus;
  const after = mockInsightsCommand("mcp_server_regenerate", {}) as OrbitServerStatus;
  expect(before.token).not.toBe(after.token);
  expect((mockInsightsCommand("weekly_digest_get", {}) as WeeklyDigest).merged.length).toBeGreaterThan(0);
  mockInsightsCommand("weekly_digest_dismiss", {});
  expect(mockInsightsCommand("weekly_digest_get", {})).toBeNull();
});
