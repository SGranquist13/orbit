import { invoke } from "@tauri-apps/api/core";
export interface OutcomeMetrics { runs: number; merged: number; mergeRate: number; medianTurns: number; tokensPerMerge: number; costPerMerge: number }
export interface InsightRun {
  id: string; name: string; repo: string; agent: string; model: string; profile: string;
  outcome: string; createdAt: number; activityAt: number; mergedAt: number | null;
  turns: number; tokens: number; cost: number; prompt: string;
  routine: boolean; goal: boolean; orchestration: boolean; attention: string | null;
  pr: { number?: number; state: string; url?: string } | null;
}
export interface OutcomesReport { totals: OutcomeMetrics; groups: { label: string; metrics: OutcomeMetrics }[]; prompts: InsightRun[]; runs: InsightRun[] }
export interface PostmortemResult { summary: string; causes: string[]; next_time: string[] }
export interface WeeklyDigest { title: string; generatedAt: number; merged: InsightRun[]; waiting: InsightRun[]; longest: InsightRun[]; usage: { label: string; tokens: number; cost: number }[]; summary?: string }
export interface OrbitServerStatus { token: string; address: string | null; error: string | null }
export const insightsApi = {
  report: (days: number) => invoke<OutcomesReport>("insights_report", { days }),
  postmortem: (workspaceId: string) => invoke<PostmortemResult | null>("run_postmortem", { workspaceId }),
  saveLesson: (workspaceId: string, index: number) => invoke<void>("postmortem_save", { workspaceId, index }),
  digest: () => invoke<WeeklyDigest | null>("weekly_digest_get"),
  dismissDigest: () => invoke<void>("weekly_digest_dismiss"),
  serverStatus: () => invoke<OrbitServerStatus>("mcp_server_status"),
  regenerate: () => invoke<OrbitServerStatus>("mcp_server_regenerate"),
};
