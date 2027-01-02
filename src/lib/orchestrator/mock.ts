import type { AgentEvent, OrchestrationPart, OrchestrationPartInput, OrchestrationView, Settings, Workspace } from "../ipc";

export const ORCHESTRATOR_COMMANDS = new Set(["orchestrate_plan", "orchestrate_edit", "orchestrate_start", "orchestrate_cancel", "orchestrate_retry_part", "orchestration_get", "orchestrations_list", "orchestration_for_workspace"]);

export function createOrchestratorMock(workspaces: Workspace[], settings: () => Settings, event: (workspace: string, event: AgentEvent) => void, emit: (name: string, payload: unknown) => void, archived: Workspace[] = [], demo?: { lead: string; tests: string }, paused = false) {
  let serial = 0;
  let seeding = true;
  const uid = () => `orch-mock-${++serial}`;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  function workspace(title: string, repoId: string, agent: Workspace["agent"], model: string | null, task?: string) {
    const base = workspaces.find(w => w.repoId === repoId) ?? workspaces[0];
    if (!base) throw "Repository not found";
    const w: Workspace = { ...structuredClone(base), id: uid(), repoId, name: title, branch: `orch/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${serial}`, path: `${base.path}/orchestrator-${serial}`, agent, model, status: "idle", agentSessionId: null, attemptGroup: null, routineId: null, seenSeq: 0, dismissedSeq: 0, createdAt: Date.now(), updatedAt: Date.now() };
    w.taskId = task ?? w.id;
    Object.assign(w, { issueNumber: null, linearIssue: null, linearUrl: null, targetId: null, profile: null, checksFailed: false, checksOutput: null, syncConflicts: [], behind: 0, ahead: 0, commentsNew: 0, commentsNote: null, afterWorkspaceId: null, afterMode: null, queuedPrompt: null });
    workspaces.push(w); if (!seeding) emit("workspace", structuredClone(w)); return w;
  }
  function make(prompt: string, repoId: string, existingLead?: Workspace): OrchestrationView {
    const s = settings();
    const agent = s.orchestratorAgents === "codex" ? "codex" : "claude";
    const lead = existingLead ?? workspace(prompt.slice(0, 60), repoId, agent, agent === "claude" ? s.orchestratorClaudeModel : s.orchestratorCodexModel);
    const id = uid();
    const parts: OrchestrationPart[] = ["claude", "codex", "claude"].map((a, idx) => ({ id: uid(), idx, title: ["Implement the API", "Cover the checks", "Integrate the result"][idx], brief: ["Implement the API in src/api. Add validation and document the result.", "Add independent tests in tests/api and run the test suite.", "Integrate the API and test results and update docs."][idx], agent: a as Workspace["agent"], model: a === "claude" ? s.orchestratorClaudeModel : s.orchestratorCodexModel, dependsOn: idx === 2 ? [0, 1] : [], files: [["src/api/**"], ["tests/api/**"], ["docs/**"]][idx], checks: ["bun test"], workspaceId: null, status: "waiting", reason: "Split into independent areas", mergedSha: null, attempts: 0, baseSha: null, reviewerWorkspaceId: null, reviewVerdict: null, reviewFindings: [], reviewRounds: 0, createdAt: Date.now(), updatedAt: Date.now() }));
    return { id, repoId, leadWorkspaceId: lead.id, prompt, summary: "Build the API and its checks in parallel, then integrate their results.", status: "proposed", parts, overlaps: [], error: null, createdAt: Date.now(), updatedAt: Date.now() };
  }
  const repo = workspaces[0]?.repoId ?? "r1";
  const proposed = make("Add a searchable activity history", repo);
  const running = make("Split auth into session and token modules without breaking existing sessions", repo, workspaces.find(w => w.id === demo?.lead));
  if (demo) {
    running.summary = "Claude extracts session handling while Codex covers token rotation and legacy cookies; integrate after both checks pass.";
    running.parts.forEach((p, i) => Object.assign(p, {
      title: ["Extract session handling", "Test token rotation", "Integrate auth modules"][i],
      brief: ["Extract session restore and expiry checks into src/auth/session.ts; preserve the existing cookie path.", "Add regression tests for refresh-token rotation, expired sessions, and legacy cookies.", "Move auth importers to the new modules and document the migration."][i],
      files: [["src/auth/session.ts"], ["src/auth/session.test.ts", "src/auth/token.test.ts"], ["src/auth/index.ts", "docs/auth.md"]][i],
      checks: ["bun test src/auth"],
    }));
  }
  running.status = "running";
  for (const idx of [0, 1]) {
    const p = running.parts[idx];
    const w = (idx === 1 && demo ? workspaces.find(w => w.id === demo.tests) : undefined) ?? workspace(p.title, repo, p.agent, p.model, running.leadWorkspaceId);
    w.taskId = running.leadWorkspaceId;
    w.name = p.title;
    p.workspaceId = w.id; p.attempts = 1;
    p.status = idx === 0 ? (demo ? "review" : "merged") : "running";
    w.status = idx === 0 ? "done" : "running";
    if (idx === 0 && !demo) p.mergedSha = "mock-merged-sha";
  }
  if (paused) {
    running.status = "paused";
    running.error = "Orbit restarted. Review the saved work before resuming. Resume can run agents and checks.";
    for (const w of workspaces) {
      if (running.parts.some((p) => p.workspaceId === w.id && p.status === "running")) w.status = "idle";
    }
  }
  const rows = demo ? [running] : [proposed, running];
  function archive(id: string) {
    const index = workspaces.findIndex(w => w.id === id);
    if (index >= 0) archived.push(...workspaces.splice(index, 1));
  }
  if (demo) workspaces.splice(workspaces.findIndex(w => w.id === proposed.leadWorkspaceId), 1);
  else archive(running.parts[0].workspaceId!);
  seeding = false;
  function publish(o: OrchestrationView, status: string, part: number | null = null, detail: string | null = null) {
    o.updatedAt = Date.now();
    event(o.leadWorkspaceId, { type: "orchestration", status, part, title: part === null ? null : o.parts[part].title, detail });
    emit("orchestration-changed", structuredClone(o));
  }
  function schedule(o: OrchestrationView, resume = false) {
    if (o.status !== "running") return;
    for (const p of o.parts) {
      const interrupted = resume && ["running", "review", "reviewing"].includes(p.status);
      if (!interrupted && (p.status !== "waiting" || p.dependsOn.some(d => o.parts[d]?.status !== "merged"))) continue;
      const s = settings();
      if (s.orchestratorAgents !== "both" && p.agent !== s.orchestratorAgents) { p.agent = s.orchestratorAgents; p.model = null; p.reason = `Restricted to ${p.agent} by settings`; }
      p.model ??= p.agent === "claude" ? s.orchestratorClaudeModel : s.orchestratorCodexModel;
      const w = interrupted ? workspaces.find(w => w.id === p.workspaceId) : workspace(p.title, o.repoId, p.agent, p.model, o.leadWorkspaceId);
      if (!w) {
        p.status = "failed";
        p.reason = "Restore the workspace from Library.";
        continue;
      }
      w.status = "running"; p.workspaceId = w.id; p.status = "running"; p.updatedAt = Date.now();
      if (!interrupted) p.attempts++;
      emit("workspace", structuredClone(w));
      publish(o, "running", p.idx, `Part started on ${p.agent} (${p.model})`);
      timers.set(p.id, setTimeout(() => {
        timers.delete(p.id);
        if (o.status !== "running" || p.status !== "running") return;
        p.status = "review"; publish(o, "review", p.idx);
        if (settings().orchestratorCrossReview && settings().orchestratorReviewRounds > 0) {
          p.reviewRounds++; p.reviewVerdict = "ok";
          const reviewer = settings().orchestratorAgents === "both" ? (p.agent === "claude" ? "codex" : "claude") : p.agent;
          publish(o, "reviewed", p.idx, `Part ${p.idx + 1} reviewed by ${reviewer}: approved`);
        }
        p.status = "merged"; p.mergedSha = `mock-sha-${p.id}`; p.updatedAt = Date.now(); w.status = "done";
        archive(w.id); emit("workspace-archived", w.id); publish(o, "merged", p.idx);
        schedule(o);
      }, 1200));
    }
    if (o.parts.length && o.parts.every(p => p.status === "merged")) { o.status = "done"; publish(o, "done"); }
  }
  function validate(o: OrchestrationView, input: OrchestrationPartInput[]) {
    const raw = input.slice(0, 6);
    const kept = raw.map((p, i) => ({ p, i })).filter(({ p }) => ["claude", "codex"].includes(p.agent) && p.brief.trim());
    if (!kept.length) throw "The plan has no valid parts";
    const remap = new Map(kept.map(({ i }, idx) => [i, idx]));
    const parts: OrchestrationPart[] = kept.map(({ p }, idx) => ({ ...structuredClone(o.parts[0]), ...structuredClone(p), id: uid(), idx, model: p.model ?? null, status: "waiting", workspaceId: null, mergedSha: null, attempts: 0, reason: p.why ?? null, dependsOn: [...new Set(p.dependsOn.map(d => remap.get(d)).filter((d): d is number => d !== undefined && d !== idx))], createdAt: Date.now(), updatedAt: Date.now() }));
    const visit = (i: number, seen: Set<number>) => { if (seen.has(i)) throw "The plan has a dependency cycle"; const next = new Set(seen).add(i); parts[i].dependsOn.forEach(d => visit(d, next)); };
    parts.forEach((_, i) => visit(i, new Set()));
    return parts;
  }
  return {
    command(cmd: string, args: unknown): unknown {
      const a = (args ?? {}) as { id?: string; repoId?: string; workspaceId?: string; prompt?: string; parts?: OrchestrationPartInput[]; partIdx?: number };
      if (cmd === "orchestrations_list") return structuredClone(rows.filter(o => !a.repoId || o.repoId === a.repoId));
      if (cmd === "orchestration_for_workspace") return structuredClone(rows.find(o => o.leadWorkspaceId === a.workspaceId || o.parts.some(p => p.workspaceId === a.workspaceId)) ?? null);
      if (cmd === "orchestrate_plan") {
        if (!a.prompt?.trim()) throw "Prompt is required";
        const o = make(a.prompt, a.repoId ?? repo); rows.unshift(o); publish(o, "proposed"); return structuredClone(o);
      }
      const o = rows.find(o => o.id === a.id);
      if (!o) throw "Orchestration not found";
      switch (cmd) {
        case "orchestration_get": break;
        case "orchestrate_edit":
          if (o.status !== "proposed") throw "Only proposed plans can be edited";
          o.parts = validate(o, a.parts ?? []); publish(o, "proposed"); break;
        case "orchestrate_start": {
          const resume = o.status === "paused";
          if (!resume && o.status !== "proposed") throw "Only a proposed or paused plan can start";
          o.status = "running"; o.error = null;
          publish(o, "running"); schedule(o, resume); break;
        }
        case "orchestrate_cancel":
          if (["done", "cancelled"].includes(o.status)) break;
          o.status = "cancelled"; o.error = null;
          for (const p of o.parts) { clearTimeout(timers.get(p.id)); timers.delete(p.id); if (p.status !== "merged") { p.status = "cancelled"; const w = workspaces.find(w => w.id === p.workspaceId); if (w) { w.status = "idle"; emit("workspace", structuredClone(w)); } } }
          publish(o, "cancelled"); break;
        case "orchestrate_retry_part": {
          const p = o.parts[a.partIdx ?? -1];
          if (o.status !== "running" || p?.status !== "failed") throw "Only a failed part in a running orchestration can be retried";
          p.status = "waiting"; p.reason = null; p.workspaceId = null; schedule(o); break;
        }
        default: throw `Unknown orchestration command: ${cmd}`;
      }
      return structuredClone(o);
    },
    dispose() { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); },
  };
}
