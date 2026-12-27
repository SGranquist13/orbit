import { expect, test } from "bun:test";
import type { AgentEvent, OrchestrationView, Settings, Workspace } from "../ipc";
import { createOrchestratorMock } from "./mock";

function setup(paused = false) {
  const workspaces = [{ id: "base", repoId: "repo", path: "repo", branch: "main", agent: "claude", model: null }] as Workspace[];
  const settings = { orchestratorAgents: "both", orchestratorClaudeModel: "haiku", orchestratorCodexModel: "small", orchestratorCrossReview: true, orchestratorReviewRounds: 1 } as Settings;
  const events: { workspace: string; event: AgentEvent }[] = [];
  const emitted: string[] = [];
  const mock = createOrchestratorMock(workspaces, () => settings, (workspace, event) => events.push({ workspace, event }), name => emitted.push(name), [], undefined, paused);
  const command = (cmd: string, args?: unknown) => mock.command(cmd, args) as OrchestrationView;
  return { mock, command, events, workspaces, emitted };
}
test("restart waits for explicit resume, preserves the original worktree and blocks double start", () => {
  const { mock, command, workspaces, events } = setup(true);
  try {
    const rows = mock.command("orchestrations_list", {}) as OrchestrationView[];
    const o = rows[1];
    expect(o.status).toBe("paused");
    const id = o.parts[1].workspaceId;
    expect(workspaces.find((w) => w.id === id)?.status).toBe("idle");
    expect(events).toEqual([]);
    const resumed = command("orchestrate_start", { id: o.id });
    expect(resumed.parts[0].mergedSha).toBe("mock-merged-sha");
    expect(resumed.parts[1].workspaceId).toBe(id);
    expect(resumed.parts[1].attempts).toBe(1);
    expect(resumed.parts[2].status).toBe("waiting");
    expect(() => command("orchestrate_start", { id: o.id })).toThrow("paused");
    command("orchestrate_cancel", { id: o.id });
    expect(workspaces.find((w) => w.id === id)?.status).toBe("idle");
  } finally { mock.dispose(); }
});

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
