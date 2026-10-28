import { expect, test } from "bun:test";
import type { AgentEvent, OrchestrationView, Settings, Workspace } from "../ipc";
import { createOrchestratorMock } from "./mock";

function setup() {
  const workspaces = [{ id: "base", repoId: "repo", path: "repo", branch: "main", agent: "claude", model: null }] as Workspace[];
  const settings = { orchestratorAgents: "both", orchestratorClaudeModel: "haiku", orchestratorCodexModel: "small", orchestratorCrossReview: true, orchestratorReviewRounds: 1 } as Settings;
  const events: { workspace: string; event: AgentEvent }[] = [];
  const emitted: string[] = [];
  const mock = createOrchestratorMock(workspaces, () => settings, (workspace, event) => events.push({ workspace, event }), name => emitted.push(name));
  const command = (cmd: string, args?: unknown) => mock.command(cmd, args) as OrchestrationView;
  return { mock, command, events, workspaces, emitted };
}
test("orchestrator mock exposes seeded plans and finds both lead and part workspaces", () => {
  const { mock, command, emitted } = setup();
  try {
    expect(emitted).toEqual([]); // Seeding happens before mockIPC is installed.
    const rows = mock.command("orchestrations_list", {}) as OrchestrationView[];
    expect(rows.map(o => o.status)).toEqual(["proposed", "running"]);
    expect(rows[1].parts.map(p => p.agent)).toEqual(["claude", "codex", "claude"]);
    expect(rows[1].parts.map(p => p.status)).toEqual(["merged", "running", "waiting"]);
    for (const workspaceId of [rows[1].leadWorkspaceId, rows[1].parts[1].workspaceId]) expect(command("orchestration_for_workspace", { workspaceId }).id).toBe(rows[1].id);
    expect(mock.command("orchestration_for_workspace", { workspaceId: "missing" })).toBeNull();
  } finally { mock.dispose(); }
});
test("plan edits remap dependencies, reject cycles, and cancellation preserves worktrees", async () => {
  const { mock, command, workspaces } = setup();
  try {
    const o = command("orchestrate_plan", { repoId: "repo", prompt: "Do work" });
    expect(() => command("orchestrate_edit", { id: o.id, parts: [{ ...o.parts[0], dependsOn: [1] }, { ...o.parts[1], dependsOn: [0] }] })).toThrow("cycle");
    const edited = command("orchestrate_edit", { id: o.id, parts: [o.parts[0], { ...o.parts[1], brief: " " }, { ...o.parts[2], dependsOn: [0, 1] }] });
    expect(edited.parts).toHaveLength(2); expect(edited.parts[1].dependsOn).toEqual([0]);
    const running = command("orchestrate_start", { id: o.id });
    expect(running.parts.map(p => p.status)).toEqual(["running", "waiting"]);
    const childId = running.parts[0].workspaceId;
    command("orchestrate_cancel", { id: o.id });
    await new Promise(r => setTimeout(r, 1300));
    expect(command("orchestration_get", { id: o.id }).parts.map(p => p.status)).toEqual(["cancelled", "cancelled"]);
    expect(workspaces.some(w => w.id === childId)).toBe(true);
  } finally { mock.dispose(); }
});
test("mock runs independent parts before dependents and posts one result to the lead", async () => {
  const { mock, command, events } = setup();
  try {
    const o = command("orchestrate_plan", { repoId: "repo", prompt: "Build it" });
    const running = command("orchestrate_start", { id: o.id });
    expect(running.parts.map(p => p.status)).toEqual(["running", "running", "waiting"]);
    await new Promise(r => setTimeout(r, 2600));
    const done = command("orchestration_get", { id: o.id });
    expect(done.status).toBe("done"); expect(done.parts.every(p => p.status === "merged" && p.mergedSha)).toBe(true);
    expect(done.parts.every(p => p.reviewRounds === 1 && p.reviewVerdict === "ok")).toBe(true);
    expect(events.filter(e => e.event.type === "orchestration" && e.event.status === "reviewed")).toHaveLength(3);
    expect(events.filter(e => e.workspace === done.leadWorkspaceId && e.event.type === "orchestration" && e.event.status === "done")).toHaveLength(1);
    expect(() => command("orchestrate_retry_part", { id: o.id, partIdx: 0 })).toThrow();
  } finally { mock.dispose(); }
});
