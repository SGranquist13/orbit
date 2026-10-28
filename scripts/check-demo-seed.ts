// Run manually with bun scripts/check-demo-seed.ts [launch]. No desktop runtime required.
import { strict as assert } from "node:assert";
import type { Approval, BacklogItem, Goal, LinearIssue, MemoryProposal, OrchestrationView, PairForecast, PrStatus, ReleaseInfo, Repo, Stack, StoredEvent, Target, Template, Workspace } from "../src/lib/ipc";

const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: { addEventListener() {} },
  location: { search: process.argv[2] === "launch" ? "?seed=launch" : "" },
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
});
const { installMockBackend } = await import("../src/lib/mock");
const { invoke } = await import("@tauri-apps/api/core");
const { turns_with_commits } = await import("../src/lib/transcript");
installMockBackend();
const repos = await invoke<Repo[]>("list_repos");
assert.deepEqual(repos.map(r => r.name), ["relay"]);
assert((await invoke<unknown[]>("list_issues", { repoId: "r1" })).length > 0);
const fleet = await invoke<Workspace[]>("list_workspaces");
assert.equal(fleet.length, 8);
assert(fleet.every(w => w.repoId === repos[0].id));
const teammates = fleet.flatMap(w => w.teammate ? [w.teammate] : []);
assert.equal(new Set(teammates).size, teammates.length);
const plans = await invoke<OrchestrationView[]>("orchestrations_list");
const running = plans.find(o => o.status === "running")!;
assert(running.parts.filter(p => fleet.some(w => w.id === p.workspaceId)).some(p => p.agent === "claude"));
assert(running.parts.filter(p => fleet.some(w => w.id === p.workspaceId)).some(p => p.agent === "codex"));
const goal = await invoke<Goal>("goal_get", { workspaceId: "w1" });
assert.equal(goal.checks.length, 3);
assert.equal(goal.lastCheck?.filter(c => c.ok).length, 2);
const history = await invoke<StoredEvent[]>("load_events", { id: "w1" });
assert.equal(turns_with_commits(history).filter(t => t.sha).length, 9);
assert(history.some(e => e.event.type === "pairNotes" && e.event.notes.some(n => n.severity === "warn")));
const stack = await invoke<Stack>("stack_status", { workspaceId: "w2" });
assert.equal(stack.layers.length, 3);
assert.equal(stack.layers[1].baseBranch, stack.layers[0].branch);
assert.equal(stack.layers[2].baseBranch, stack.layers[1].branch);
assert.equal(fleet.find(w => w.id === "w2")?.commentsNote, "Addressed 3 of 3 comments");
const notes = await invoke<MemoryProposal[]>("memory_proposals", { repoId: "r1" });
assert.equal(notes.length, 1);
assert.equal(notes[0].status, "pending");
const ssh = fleet.find(w => w.targetId);
assert.equal(ssh?.id, "w7");
const targets = await invoke<Target[]>("list_targets");
assert.deepEqual(targets.map(t => t.kind), ["ssh", "docker"]);
assert(targets.some(t => t.id === ssh?.targetId));
const approvals = await invoke<Approval[]>("approvals_list");
assert(approvals.some(a => a.status === "pending" && a.summary.includes("--force-with-lease")));
const forecast = await invoke<PairForecast[]>("conflict_forecast");
assert(forecast.some(p => p.conflict && p.exact));
for (const id of ["w1", "w3"]) assert.equal((await invoke<PrStatus>("pr_status", { id })).state, "OPEN");
const release = await invoke<ReleaseInfo>("release_plan", { repoId: "r1" });
assert.equal(release.source, "prs");
assert.equal(release.prs, 3);
assert(release.notes.includes("#823"));
assert.equal((await invoke<BacklogItem[]>("backlog_list", { repoId: "r1" })).filter(i => i.status === "queued").length, 3);
assert((await invoke<Template[]>("template_list")).length >= 2);
assert((await invoke<LinearIssue[]>("linear_list_issues", { filter: {} })).some(i => i.identifier === "ENG-87" && i.repoId === "r1"));
await invoke("start_run", { workspaceId: "w1" });
assert.equal((await invoke<{ status: string }>("run_status", { workspaceId: "w1" })).status, "running");
const slack = await invoke<StoredEvent[]>("load_events", { id: "w4" });
assert(slack.some(e => e.event.type === "userMessage" && e.event.text.includes("Slack #relay-support")));
const revision = await invoke<string>("code_file_at_commit", { root: fleet[0].path, rel: "src/onboarding/submit.ts", sha: "7".repeat(40) });
assert(revision.includes("generatedSlug()"));
assert(!revision.includes("length >= 7"));
console.log(`${process.argv[2] ?? "default"} demo: fleet, orchestration, goal, memory, history, stack, remote, Slack and saved revision verified`);
