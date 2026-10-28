// Isolated Wave 4.6B fixtures. The orchestrator wires mockInsightsCommand into mock.ts.
// Mock settings defaults: weeklyDigest=false, weeklyDigestDay=1, weeklyDigestTime="09:00",
// modelPostmortem="default", modelDigest="off", mcpServer=false, mcpServerPort=4399.
import type { InsightRun, OutcomesReport, WeeklyDigest, OrbitServerStatus } from "./api";
const now = Date.now(), day = 86_400_000;
const run: InsightRun = { id: "insights-merged", name: "Fix token refresh", repo: "orbit", agent: "claude", model: "haiku", profile: "builder", outcome: "merged", createdAt: now - 5 * day, activityAt: now - day, mergedAt: now - day, turns: 4, tokens: 18400, cost: 0.12, prompt: "Fix token refresh after sleep. Add a regression test for an expired session.", routine: false, goal: false, orchestration: false, attention: null, pr: { number: 42, state: "MERGED", url: "https://github.com/example/orbit/pull/42" } };
const waiting: InsightRun = { ...run, id: "w3", name: "Resolve failing checks", outcome: "active", mergedAt: null, attention: "Checks failed", pr: null };
const totals = { runs: 12, merged: 8, mergeRate: 8 / 12, medianTurns: 4.5, tokensPerMerge: 21340, costPerMerge: 0.18 };
const report: OutcomesReport = { totals, runs: [run, waiting], groups: [
  { label: "agent: claude", metrics: { ...totals, runs: 8, merged: 6, mergeRate: 0.75 } },
  { label: "agent: codex", metrics: { ...totals, runs: 4, merged: 2, mergeRate: 0.5, costPerMerge: 0 } },
  ...["model: haiku", "model: gpt-6.1-sol", "profile: builder", "profile: reviewer", "source: routine", "source: manual", "mode: goal", "mode: normal", "orchestration: part", "orchestration: normal"].map(label => ({ label, metrics: totals })),
], prompts: [run, { ...run, id: "insights-second", name: "Improve retry handling", agent: "codex", model: "gpt-6.1-sol", mergedAt: now - 2 * day, prompt: "Add bounded retries to the sync request. Keep the existing API and test the timeout case.", turns: 6, tokens: 24300 }] };
let dismissed = false, tokenGeneration = 0;
let status: OrbitServerStatus = { token: "orbit_mock_FAKE_TOKEN_for_settings_preview_only", address: null, error: null };
const digest: WeeklyDigest = { title: "Weekly digest", generatedAt: now, merged: [run], waiting: [waiting], longest: [waiting], usage: [{ label: "repo: orbit", tokens: 142800, cost: 1.44 }, { label: "agent: claude", tokens: 92800, cost: 1.44 }, { label: "agent: codex", tokens: 50000, cost: 0 }] };
export function mockInsightsCommand(cmd: string, args: unknown): unknown | undefined {
  const a = (args ?? {}) as Record<string, unknown>;
  switch (cmd) {
    case "insights_report": return report;
    case "run_postmortem": return { summary: "The run kept changing code before checking the failing test.", causes: ["The first request did not name an acceptance check.", "Repeated retries reproduced the same failure."], next_time: ["Run the failing test before editing, then use that test as the acceptance check.", "Stop repeated retries when the error is unchanged and inspect the first failure."] };
    case "postmortem_save": return null;
    case "weekly_digest_get": return dismissed ? null : digest;
    case "weekly_digest_dismiss": dismissed = true; return null;
    case "mcp_server_status": return status;
    case "mcp_server_regenerate": status = { ...status, token: `orbit_mock_FAKE_TOKEN_${++tokenGeneration}` }; return status;
    default: void a; return undefined;
  }
}
