// Browser-only stand-in for src-tauri/src/toolbox: a library, project resolution and approval, and runs
// that move through their states on timers. `?toolbox` also seeds a run in every state.
import type { AgentEvent, HandoffAction, LaneRun, Repo, RunOptions, RunState, Severity, Toolbox, ToolboxFinding, ToolboxPlan, ToolboxResolution, ToolboxRun, Workspace } from "../ipc";
import { withOptions } from "./options";
import { laneName } from "./view";

export interface ToolboxMockHost {
  repos: Repo[];
  workspaces: Workspace[];
  addWorkspace: (repoId: string, name: string) => Workspace;
  emit: (name: string, payload: unknown) => void;
  chat: (workspaceId: string, event: AgentEvent) => void;
  setStatus: (workspaceId: string, status: Workspace["status"]) => void;
  /** The check command set or detected for a project. */
  checkCommand: (repoId: string) => string | null;
}

const LANES: [string, boolean, string][] = [
  ["correctness", true, "Check logic, null and bounds safety, concurrency, state invariants and edge cases."],
  ["security", true, "Audit for injection, authentication and authorisation flaws, open redirects, SSRF and secret exposure."],
  ["test_coverage", true, "Check that tests cover the happy path, regressions and key edge cases, and are not brittle."],
  ["codebase_standards", true, "Check the repository's conventions, registration patterns and formatting consistency."],
  ["architecture", false, "Check layer boundaries, dependency direction, modularity and coupling."],
  ["performance", false, "Look for unnecessary allocations, N+1 queries and blocking calls in async code."],
  ["maintainability", false, "Check readability, naming, duplication, dead code and complexity."],
  ["error_handling", false, "Check exception boundaries, retry and fallback safety and actionable logging."],
];

function template(id: string, name: string, setup: string[], test: string[], exclude: string[]): Toolbox {
  const stage = (instructions: string) => ({ agent: "claude" as const, model: null, instructions });
  return {
    id: `builtin:${id}`, name, version: 1, builtin: true, guidance: "",
    context: { includeFiles: ["AGENTS.md", "README.md"], excludeGlobs: exclude },
    planner: stage("Read the relevant code and list the affected files, the approach, the risks and how to test it."),
    implementer: stage("Implement the approved plan cleanly, with no unrelated changes."),
    environment: { setup, test, teardown: [], timeoutSeconds: 300, retryFailedOnce: true },
    lanes: LANES.map(([laneId, enabled, prompt]) => ({ id: laneId, enabled, prompt, agent: null, model: null })),
    loop: { stopThreshold: "low", maxIterations: 3, reReview: "targeted", maxTokens: 750_000, maxMinutes: 30 },
    onFailure: "pause",
    handoff: { actions: ["draftPr", "commitLocal", "fixRemaining", "followUp"], conventionalCommits: true },
    commandDenylist: ["git push --force", "rm -rf /"],
  };
}

export const mockTemplates = () => [
  template("dotnet", ".NET / C#", ["dotnet restore"], ["dotnet build --no-restore", "dotnet test --no-build"], ["**/bin/**", "**/obj/**"]),
  template("typescript", "TypeScript / JavaScript", ["bun install"], ["bun run typecheck", "bun run test"], ["**/node_modules/**", "**/dist/**"]),
  template("rust", "Rust", [], ["cargo test"], ["**/target/**"]),
  template("python", "Python", [], ["python -m pytest"], ["**/.venv/**", "**/__pycache__/**"]),
  template("generic", "Generic", [], [], ["**/node_modules/**"]),
];

export const mockPlan = (task: string): ToolboxPlan => {
  const summary = `Rotate the refresh token on every use and revoke the whole family when an old one is presented. Task: ${task.split("\n")[0]}`;
  const filesToModify = ["src/auth/tokenService.ts", "src/auth/routes.ts", "src/auth/tokenService.test.ts"];
  const steps = [
    "Add `rotateRefreshToken` to the token service, storing the token family.",
    "Expose `POST /auth/refresh` and return 401 for a reused token.",
    "Cover expired, reused and concurrent refreshes with tests.",
  ];
  const risks = ["Clock skew during expiry checks.", "Two tabs refreshing at once could look like reuse."];
  return { summary, filesToModify, steps, risks, markdown: renderPlan({ summary, filesToModify, steps, risks, markdown: "" }) };
};

/** As `Plan::render` in runs.rs. */
function renderPlan(plan: ToolboxPlan) {
  let out = `# Plan\n\n${plan.summary.trim()}\n`;
  for (const [title, items, numbered] of [["Files", plan.filesToModify, false], ["Steps", plan.steps, true], ["Risks", plan.risks, false]] as const) {
    if (items.length) out += `\n## ${title}\n\n${items.map((item, i) => (numbered ? `${i + 1}. ${item}` : `- ${item}`)).join("\n")}\n`;
  }
  return out;
}

const counts = (findings: ToolboxFinding[], lane: string) => {
  const c = { critical: 0, high: 0, medium: 0, low: 0, nit: 0 };
  for (const f of findings) if (f.lane === lane && f.status === "open") c[f.severity] += 1;
  return c;
};

const finding = (lane: string, severity: Severity, file: string, line: number | null, title: string, description: string, suggestedFix: string | null = null): ToolboxFinding =>
  ({ signature: `${lane}:${file}:${title}`, lane, severity, file, line, title, description, suggestedFix, status: "open" });

const blocking = () => finding("security", "high", "src/auth/routes.ts", 42, "Reused token is accepted once", "The family is revoked **after** the new token is issued, so a stolen token still works one time.", "Revoke the family before issuing.");
const leftovers = () => [
  finding("test_coverage", "low", "src/auth/tokenService.test.ts", 18, "No test for two refreshes at once", "Concurrent refreshes are the likeliest way to hit the reuse path by accident."),
  finding("codebase_standards", "nit", "src/auth/tokenService.ts", 7, "Name differs from the other services", "Other services use `renew`, not `rotate`."),
];

const laneRun = (id: string, status: LaneRun["status"], findings: ToolboxFinding[], summary: string | null = null): LaneRun => ({ id, status, summary, counts: counts(findings, id) });
const doneLanes = (findings: ToolboxFinding[]) =>
  ["correctness", "security", "test_coverage", "codebase_standards"].map((id) =>
    laneRun(id, findings.some((f) => f.lane === id && f.status === "open") ? "findings" : "passed", findings,
      id === "correctness" ? "Logic and edge cases look consistent with the plan." : null));

const TEST_PASS = { ok: true, command: "bun run test", tail: "✓ tokenService rotates on use\n✓ tokenService revokes a reused family\n\n 14 pass\n 0 fail" };
const TEST_FAIL = { ok: false, command: "bun run test", tail: "✗ tokenService revokes a reused family\n  expected 401, received 200\n\n 13 pass\n 1 fail" };

interface Extra { toolbox: Toolbox; source: ToolboxResolution["source"] }

export function createToolboxMock(host: ToolboxMockHost) {
  const saved: Toolbox[] = [];
  const bindings: Record<string, string> = {};
  const approved: Record<string, string> = {};
  const runs = new Map<string, ToolboxRun>();
  const extras = new Map<string, Extra>();
  const timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  let nextId = 1;
  let clock = Date.now();
  const tick = () => (clock = Math.max(Date.now(), clock + 1));
  const newId = () => `${(0x1a2b0000 + nextId++).toString(16)}-mock-run`;

  /** Projects the seed gives a particular resolution. */
  const special: Record<string, "project" | "problem"> = {};

  const projectToolbox = (): Toolbox => ({
    ...template("typescript", "Atlas pipeline", ["bun install", "docker compose up -d db"], ["bun run typecheck", "bun test"], ["**/node_modules/**", "src/generated/**"]),
    id: "project", builtin: false,
    guidance: "Keep handlers thin. Never log tokens or personal data.",
    planner: { agent: "claude", model: null, instructions: "Read the service and its tests before proposing changes." },
    implementer: { agent: "codex", model: null, instructions: "Small diffs. Update the OpenAPI file when a route changes." },
    environment: { setup: ["bun install", "docker compose up -d db"], test: ["bun run typecheck", "bun test"], teardown: ["docker compose down"], timeoutSeconds: 600, retryFailedOnce: true },
  });

  const all = () => [...mockTemplates(), ...saved.slice().sort((a, b) => a.name.localeCompare(b.name))];
  const find = (id: string) => {
    const found = id === "project" ? projectToolbox() : all().find((t) => t.id === id);
    if (!found) throw "That toolbox no longer exists.";
    return structuredClone(found);
  };
  const commandsOf = (t: Toolbox) => [...t.environment.setup, ...t.environment.test, ...t.environment.teardown];

  const gate = (repoId: string) => {
    const repo = host.repos.find((r) => r.id === repoId);
    if (!repo) throw "That project no longer exists.";
    if (!repo.trusted) throw `Blocked reading the project's toolbox: the project "${repo.name}" is not trusted. You can trust it from New chat or Settings.`;
    return repo;
  };

  function resolve(repoId: string, toolboxId?: string | null): ToolboxResolution {
    gate(repoId);
    let source: ToolboxResolution["source"] = "template";
    let toolbox = find("builtin:typescript");
    let problem: string | null = null;
    let warnings: string[] = [];
    if (toolboxId) [source, toolbox] = ["override", find(toolboxId)];
    else if (special[repoId] === "project") {
      [source, toolbox] = ["project", projectToolbox()];
      warnings = ['Unknown key "environment.test_comands" was ignored.'];
    } else if (bindings[repoId]) [source, toolbox] = ["binding", find(bindings[repoId])];
    if (!toolboxId && special[repoId] === "problem") {
      source = "project";
      toolbox = find("builtin:generic");
      problem = ".toolbox/config.yaml: This is not valid YAML: unexpected end of stream at line 4. Fix the file, or choose a toolbox.";
    }
    if (toolboxId === "project") source = "project";
    const hash = `hash-${toolbox.id}-${JSON.stringify(toolbox).length}`;
    return { toolbox, source, commands: commandsOf(toolbox), commandsHash: hash, commandsApproved: source !== "project" || approved[repoId] === hash, problem, warnings,
      testNotes: toolbox.builtin ? ["package.json has a typecheck script.", "package.json has a test script."] : [], checkCommand: host.checkCommand(repoId) };
  }

  function validate(t: Toolbox) {
    const out: string[] = [];
    if (!t.name.trim()) out.push("Give the toolbox a name.");
    for (const [what, list] of [["Setup", t.environment.setup], ["Test", t.environment.test], ["Teardown", t.environment.teardown]] as const) {
      for (const command of list) {
        const entry = t.commandDenylist.find((d) => command.includes(d));
        if (entry) out.push(`${what}: "${command}" is on the denylist ("${entry}").`);
      }
    }
    if (t.environment.timeoutSeconds < 1 || t.environment.timeoutSeconds > 3600) out.push("The command timeout must be between 1 and 3600 seconds.");
    for (const lane of t.lanes) {
      if (!/^[a-z0-9_-]{1,40}$/.test(lane.id)) out.push(`Lane id "${lane.id}" must use lower-case letters, digits, "_" or "-".`);
      if (lane.enabled && !lane.prompt.trim()) out.push(`Lane "${lane.id}" is on but has no prompt.`);
    }
    if (!t.environment.test.length && !t.lanes.some((l) => l.enabled)) out.push("Turn on at least one review lane or add a test command, or nothing would check the work.");
    if (t.loop.maxIterations < 1 || t.loop.maxIterations > 20) out.push("Maximum iterations must be between 1 and 20.");
    if (t.loop.maxTokens != null && t.loop.maxTokens < 1000) out.push("The token budget must be at least 1000, or empty for no limit.");
    if (t.loop.maxMinutes != null && (t.loop.maxMinutes < 1 || t.loop.maxMinutes > 1440)) out.push("The time budget must be between 1 and 1440 minutes, or empty for no limit.");
    return out;
  }

  function save(t: Toolbox) {
    const problems = validate(t);
    if (problems.length) throw problems.join("\n");
    const toolbox = structuredClone(t);
    if (!toolbox.id || toolbox.id === "project" || toolbox.id.startsWith("builtin:")) toolbox.id = `saved-${nextId++}`;
    toolbox.builtin = false;
    const i = saved.findIndex((x) => x.id === toolbox.id);
    if (i < 0) saved.push(toolbox);
    else saved[i] = toolbox;
    return structuredClone(toolbox);
  }

  /** The engine's rules for what a run offers right now. */
  function offers(run: ToolboxRun): Pick<ToolboxRun, "actions" | "canResume" | "markdownDiffers"> {
    const toolbox = extras.get(run.id)?.toolbox ?? mockTemplates()[1];
    const rolledBack = run.state === "escaped" && toolbox.onFailure === "rollback";
    const busy = run.shipping;
    const kept = run.state === "handoff" || run.state === "complete" || (run.state === "escaped" && !rolledBack);
    const allowed: HandoffAction[] = busy ? [] : toolbox.handoff.actions.filter((a) =>
      a === "draftPr" ? kept && !run.prUrl : a === "commitLocal" ? kept && run.state !== "complete"
        : a === "fixRemaining" ? run.state === "handoff" && run.findings.some((f) => f.status === "open")
          : kept || ["stopped", "failed", "escaped"].includes(run.state));
    return { actions: allowed, markdownDiffers: !!run.plan && run.plan.markdown.trim() !== renderPlan(run.plan).trim(), canResume: ["interrupted", "stopped", "failed"].includes(run.state) || (run.state === "escaped" && !rolledBack) };
  }

  function publish(run: ToolboxRun) {
    run.updatedAt = tick();
    Object.assign(run, offers(run));
    runs.set(run.id, run);
    host.emit("toolbox-run", structuredClone(run));
  }
  const output = (runId: string, line: string) => host.emit("toolbox-output", { runId, line });
  const get = (id: string) => {
    const run = runs.get(id);
    if (!run) throw "That run no longer exists";
    return run;
  };
  const clear = (id: string) => {
    for (const t of timers.get(id) ?? []) clearTimeout(t);
    timers.delete(id);
  };
  const script = (id: string, steps: [number, () => void][]) => {
    clear(id);
    let at = 0;
    timers.set(id, steps.map(([wait, step]) => setTimeout(() => {
      if (runs.has(id)) step();
    }, (at += wait))));
  };
  const step = (run: ToolboxRun, patch: Partial<ToolboxRun>, ...lines: string[]) => {
    Object.assign(run, patch, { activeSeconds: run.activeSeconds + 3 });
    for (const line of lines) output(run.id, line);
    publish(run);
  };
  const say = (run: ToolboxRun, text: string) => run.workspaceId && host.chat(run.workspaceId, { type: "message", text });
  const busyWorkspace = (run: ToolboxRun, busy: boolean) => run.workspaceId && host.setStatus(run.workspaceId, busy ? "running" : "done");

  const spend = (run: ToolboxRun, step: keyof ToolboxRun["tokensByStep"], n: number) => ({
    tokensUsed: run.tokensUsed + n,
    tokensByStep: { ...run.tokensByStep, [step]: run.tokensByStep[step] + n },
  });

  function planScript(run: ToolboxRun) {
    script(run.id, [
      [200, () => output(run.id, "Planning (read-only)...")],
      [1400, () => step(run, { state: "awaitingApproval", plan: mockPlan(run.task), ...spend(run, "planning", 8_420), reason: "Read the plan, edit it if you like, then implement it. Nothing has been changed yet." })],
    ]);
  }

  function runScript(run: ToolboxRun, polish = false) {
    const toolbox = extras.get(run.id)!.toolbox;
    const enabled = toolbox.lanes.filter((l) => l.enabled).map((l) => l.id);
    const running = enabled.map((id) => laneRun(id, "running", []));
    const first = blocking();
    const minor = leftovers();
    const pass = run.iteration;
    Object.assign(run, { state: "preflight" as RunState, reason: null, resumeFrom: null });
    publish(run);
    script(run.id, [
      [900, () => {
        if (run.workspaceId) host.chat(run.workspaceId, { type: "userMessage", text: polish ? "Polish pass: fix the remaining findings" : `Implement the plan: ${run.task}` });
        busyWorkspace(run, true);
        step(run, { state: "implementing", iteration: Math.max(1, pass) }, ...toolbox.environment.setup.map((c) => `$ ${c}`));
      }],
      [1800, () => {
        say(run, "Added `rotateRefreshToken` and the `/auth/refresh` route, with tests.");
        busyWorkspace(run, false);
        step(run, { state: "testing", tests: null, additions: 148, deletions: 22, files: 3, ...spend(run, "writing", 41_200) }, `$ ${TEST_PASS.command}`, ...TEST_PASS.tail.split("\n"));
      }],
      [1500, () => step(run, { state: "reviewing", tests: TEST_PASS, lanes: running })],
      [2200, () => {
        const findings = polish ? [] : [first, ...minor];
        step(run, { findings: polish ? run.findings.map((f) => ({ ...f, status: "fixed" as const })) : findings, lanes: doneLanes(findings), ...spend(run, "reviewing", 52_800) },
          ...enabled.map((id) => {
            const found = findings.filter((f) => f.lane === id).length;
            return `${laneName(id)} review: ${found} ${found === 1 ? "finding" : "findings"}`;
          }));
      }],
      ...(polish ? [] : [
        [900, () => { busyWorkspace(run, true); step(run, { state: "implementing" as const, iteration: run.iteration + 1 }, "Fix pass for 1 blocking finding."); }],
        [1600, () => { busyWorkspace(run, false); step(run, { state: "testing" as const, additions: 171, deletions: 29, ...spend(run, "writing", 24_600) }, `$ ${TEST_PASS.command}`, ...TEST_PASS.tail.split("\n")); }],
        [1400, () => step(run, { state: "reviewing" as const, lanes: doneLanes([first, ...minor]).map((l) => (l.id === "security" || l.id === "correctness" ? { ...l, status: "running" as const } : { ...l, summary: "Not run again after the last fix: it had found nothing blocking." })) })],
      ] as [number, () => void][]),
      [1600, () => {
        const findings = polish ? run.findings : [{ ...first, status: "fixed" as const }, ...minor];
        const left = findings.filter((f) => f.status === "open").length;
        step(run, {
          state: "handoff", findings,
          lanes: doneLanes(findings).map((l) => (l.id === "test_coverage" || l.id === "codebase_standards" ? { ...l, summary: "Not run again after the last fix: it had found nothing blocking." } : l)),
          ...spend(run, "reviewing", 18_300),
          reason: `Tests passed on pass ${run.iteration} of ${run.maxIterations}. Reviewers: ${enabled.map((id) => laneName(id).toLowerCase()).join(", ")}. ${left ? `${left} minor findings remain. ` : ""}A clean pass is not proof of correctness: read the diff, then choose what to do next.`,
        });
      }],
    ]);
  }

  function create(repoId: string, task: string, toolbox: Toolbox, source: ToolboxResolution["source"], state: RunState): ToolboxRun {
    const ws = host.addWorkspace(repoId, `Toolbox: ${task.split("\n")[0].slice(0, 48)}`);
    const at = tick();
    const run: ToolboxRun = {
      id: newId(), repoId, workspaceId: ws.id, toolboxId: toolbox.id, toolboxName: toolbox.name, task, state, resumeFrom: null,
      iteration: 0, maxIterations: toolbox.loop.maxIterations, plan: null, lanes: [], findings: [], tests: null,
      tokensUsed: 0, tokensByStep: { planning: 0, writing: 0, reviewing: 0, shipping: 0 }, calls: [], maxTokens: toolbox.loop.maxTokens, activeSeconds: 0, maxMinutes: toolbox.loop.maxMinutes,
      additions: 0, deletions: 0, files: 0, reason: null, prUrl: null, createdAt: at, updatedAt: at, actions: [], canResume: false, markdownDiffers: false, shipping: false,
    };
    extras.set(run.id, { toolbox: structuredClone(toolbox), source });
    return run;
  }

  function endShipping(run: ToolboxRun, reason: string) {
    clear(run.id);
    busyWorkspace(run, false);
    Object.assign(run, { shipping: false, reason });
    publish(run);
  }

  function stop(run: ToolboxRun, reason: string) {
    clear(run.id);
    busyWorkspace(run, false);
    step(run, {
      state: "stopped", resumeFrom: run.resumeFrom ?? run.state, reason,
      lanes: run.lanes.map((l) => (l.status === "queued" || l.status === "running" ? { ...l, status: "skipped" as const, summary: "The run ended before this lane finished." } : l)),
    });
  }

  function seed(signedOut?: "claude" | "codex") {
    const atlas: Repo = { id: "r-atlas", name: "atlas", path: "C:/code/atlas", baseBranch: "main", trusted: true };
    const legacy: Repo = { id: "r-legacy", name: "legacy-billing", path: "C:/code/legacy-billing", baseBranch: "main", trusted: false };
    const broken: Repo = { id: "r-broken", name: "scratch", path: "C:/code/scratch", baseBranch: "main", trusted: true };
    host.repos.push(atlas, legacy, broken);
    special[atlas.id] = "project";
    special[broken.id] = "problem";
    const team = save({ ...template("typescript", "Relay strict", ["bun install"], ["bun run typecheck", "bun test"], ["**/node_modules/**"]), id: "", guidance: "No new dependencies." });
    save({ ...template("dotnet", "DOTNET-CSharp-Strict", ["dotnet restore"], ["dotnet test"], ["**/bin/**"]), id: "" });
    bindings.r1 = team.id;

    const toolbox = find(team.id);
    const open = [blocking(), ...leftovers()];
    const fixed = [{ ...open[0], status: "fixed" as const }, ...open.slice(1)];
    const plan = mockPlan("Add refresh token rotation");
    const base = { plan, iteration: 1, tokensUsed: 61_300, activeSeconds: 214, additions: 148, deletions: 22, files: 3 };
    const rows: [RunState, string, Partial<ToolboxRun>][] = [
      ["complete", "Return 404 for unknown invoices", { ...base, tests: TEST_PASS, lanes: doneLanes([]), prUrl: "https://github.com/acme/relay/pull/841", reason: "Draft PR opened: https://github.com/acme/relay/pull/841" }],
      ["stopped", "Move sync cursors to the new table", { ...base, plan, resumeFrom: "implementing", reason: "You stopped the run. Its changes are in the run's workspace. Resume to continue." }],
      ["interrupted", "Add rate limits to the invite endpoint", { ...base, resumeFrom: "testing", reason: "Orbit closed while this run was working. Resume to continue from the same stage." }],
      ["failed", "Upgrade the queue client", { ...base, resumeFrom: "reviewing", tests: TEST_PASS, lanes: doneLanes([]).map((l) => (l.id === "security" ? { ...l, status: "failed" as const, summary: "The reply could not be used, twice: findings must be a list." } : l.id === "test_coverage" ? { ...l, status: "skipped" as const, summary: "Not run: the token budget ran out." } : l)), reason: "These review lanes gave no usable result, so the change is not fully reviewed: security. Resume to run them again." }],
      ["escaped", "Fix the flaky webhook retry test", { ...base, iteration: 5, tests: TEST_FAIL, findings: open, lanes: doneLanes(open).map((l) => ({ ...l, status: "skipped" as const, summary: "Skipped because the tests failed." })), reason: "All 5 passes are used and \"bun run test\" still fails. The changes are kept in the run's workspace: resume, carry on in its chat, or commit them." }],
      ["handoff", "Add refresh token rotation", { ...base, iteration: 2, tests: TEST_PASS, findings: fixed, lanes: doneLanes(fixed), tokensUsed: 145_320, reason: "Tests passed on pass 2 of 5. Reviewers: correctness, security, test coverage, codebase standards. Not run: architecture, performance, maintainability, error handling. 2 minor findings remain. A clean pass is not proof of correctness: read the diff, then choose what to do next." }],
      ["reviewing", "Cache the plan lookup per request", { ...base, iteration: 2, tests: TEST_PASS, findings: [open[0]], lanes: [laneRun("correctness", "passed", [], "No problems found."), laneRun("security", "findings", [open[0]], "1 high finding."), laneRun("test_coverage", "running", []), laneRun("codebase_standards", "queued", [])] }],
      ["testing", "Validate webhook signatures", { ...base }],
      ["implementing", "Add CSV export to the usage report", { ...base, iteration: 1, additions: 0, deletions: 0, files: 0, tokensUsed: 9_100 }],
      ["preflight", "Delete the unused feature flags", { ...base, iteration: 0, additions: 0, deletions: 0, files: 0, tokensUsed: 7_600 }],
      ["awaitingApproval", "Add refresh token rotation to the auth service", { plan, tokensUsed: 8_420, activeSeconds: 41, reason: "Read the plan, edit it if you like, then implement it. Nothing has been changed yet." }],
      ["planning", "TICKET-482: paginate the audit log so that the settings page stops timing out for large organisations with years of history", {}],
    ];
    // Seeded runs: planning first, then about half each to the change and the reviews.
    const split = (total: number) => {
      const planning = Math.min(total, 8_420);
      const writing = Math.round((total - planning) * 0.45);
      return { planning, writing, reviewing: total - planning - writing, shipping: 0 };
    };
    for (const [state, task, patch] of rows) {
      const run = create("r1", task, toolbox, "binding", state);
      Object.assign(run, patch, { state });
      if (signedOut && state === "failed") Object.assign(run, { signIn: signedOut, reason: "Failed to authenticate: OAuth session expired and could not be refreshed. Resume to try that stage again." });
      run.tokensByStep = split(run.tokensUsed);
      const reviewers = Math.max(1, run.lanes.length);
      run.calls = (["planning", "writing", "reviewing"] as const).flatMap((step) => {
        const n = step === "reviewing" ? reviewers : 1;
        const tokens = Math.round(run.tokensByStep[step] / n);
        return tokens ? Array.from({ length: n }, () => ({ step, agent: "claude" as const, tokens })) : [];
      });
      publish(run);
      output(run.id, "Planning (read-only)...");
      if (run.tests) for (const line of [`$ ${run.tests.command}`, ...run.tests.tail.split("\n")]) output(run.id, line);
    }
  }

  function command(cmd: string, args: Record<string, unknown>): unknown {
    const a = args as { id: string; workspaceId: string; repoId: string; runId: string; toolboxId?: string | null; options?: RunOptions | null; toolbox: Toolbox; yaml: string; task: string; hash: string; plan: ToolboxPlan; action: HandoffAction; text: string | null };
    switch (cmd) {
      case "toolbox_take_over": return void takeover(a.workspaceId);
      case "toolbox_list": return structuredClone(all());
      case "toolbox_validate": return validate(a.toolbox);
      case "toolbox_save": return save(a.toolbox);
      case "toolbox_delete": {
        if (a.id.startsWith("builtin:")) throw "Built-in toolboxes cannot be deleted.";
        const i = saved.findIndex((t) => t.id === a.id);
        if (i >= 0) saved.splice(i, 1);
        for (const [repo, id] of Object.entries(bindings)) if (id === a.id) delete bindings[repo];
        return null;
      }
      case "toolbox_import": {
        const name = /^name:\s*["']?(.+?)["']?\s*$/m.exec(a.yaml)?.[1];
        if (!name) throw 'This is not a toolbox: expected keys such as "name" and "review_lanes".';
        const list = (key: string) => [...(new RegExp(`${key}:\\s*\\[(.*?)\\]`).exec(a.yaml)?.[1] ?? "").matchAll(/"([^"]*)"/g)].map((m) => m[1]);
        const t = template("generic", name, list("setup_commands"), list("test_commands"), list("exclude_globs"));
        const warnings = /^git:/m.test(a.yaml) ? ['"git" is not used: every run works in its own worktree.'] : [];
        return { ...save({ ...t, id: "" }), warnings };
      }
      case "toolbox_open_text": return 'name: "From a file"\nversion: 1\nenvironment:\n  test_commands: ["cargo test"]\n';
      case "toolbox_export": {
        const t = find(a.id);
        const q = (list: string[]) => JSON.stringify(list);
        return `name: ${JSON.stringify(t.name)}\nversion: 1\nglobal_guidance: ${JSON.stringify(t.guidance)}\nenvironment:\n  setup_commands: ${q(t.environment.setup)}\n  test_commands: ${q(t.environment.test)}\n  teardown_commands: ${q(t.environment.teardown)}\nreview_lanes:\n${t.lanes.map((l) => `  - id: ${l.id}\n    enabled: ${l.enabled}\n    prompt: ${JSON.stringify(l.prompt)}`).join("\n")}\n`;
      }
      case "toolbox_bind": {
        gate(a.repoId);
        if (a.toolboxId) bindings[a.repoId] = find(a.toolboxId).id;
        else delete bindings[a.repoId];
        return null;
      }
      case "toolbox_resolve": return resolve(a.repoId, a.toolboxId);
      case "toolbox_approve_commands": {
        const found = resolve(a.repoId);
        if (found.problem) throw found.problem;
        if (found.source !== "project" || found.commandsHash !== a.hash) throw "The project's commands changed since you saw them. Review them again.";
        approved[a.repoId] = a.hash;
        return resolve(a.repoId);
      }
      case "toolbox_plan": {
        const task = a.task.trim();
        if (!task) throw "Describe the task to plan.";
        const found = resolve(a.repoId, a.toolboxId);
        if (found.problem) throw found.problem;
        if (!found.commandsApproved) throw "Approve the project's toolbox and its commands first.";
        if (a.options) found.toolbox = withOptions(found.toolbox, a.options);
        const problems = validate(found.toolbox);
        if (problems.length) throw problems.join("\n");
        const run = create(a.repoId, task, found.toolbox, found.source, "planning");
        publish(run);
        planScript(run);
        return structuredClone(run);
      }
      case "toolbox_runs": return structuredClone([...runs.values()].filter((r) => !a.repoId || r.repoId === a.repoId).reverse());
      case "toolbox_plan_save": {
        const run = get(a.runId);
        if (run.state !== "awaitingApproval") throw "A plan can only be edited while it waits for your approval.";
        const plan = structuredClone(a.plan);
        if (!plan.summary.trim() && !plan.steps.length && !plan.markdown.trim()) throw "The plan is empty.";
        if (!plan.markdown.trim() || plan.markdown === run.plan?.markdown) plan.markdown = renderPlan(plan);
        run.plan = plan;
        publish(run);
        return structuredClone(run);
      }
      case "toolbox_implement": {
        const run = get(a.runId);
        if (run.state !== "awaitingApproval" || !run.plan) throw "There is no plan waiting for approval in this run.";
        runScript(run);
        return null;
      }
      case "toolbox_stop": {
        const run = get(a.runId);
        if (run.shipping) endShipping(run, "You stopped opening the draft PR. The branch or the PR may already exist: check GitHub before trying again.");
        else if (["planning", "preflight", "implementing", "testing", "reviewing", "awaitingApproval", "interrupted"].includes(run.state)) {
          stop(run, "You stopped the run. Its changes are in the run's workspace. Resume to continue.");
        }
        return null;
      }
      case "toolbox_resume": {
        const run = get(a.runId);
        if (!offers(run).canResume) throw "This run cannot be resumed. Plan the task again.";
        if (!run.plan) {
          Object.assign(run, { state: "planning" as const, reason: null, resumeFrom: null });
          publish(run);
          planScript(run);
        } else {
          if (run.state === "escaped") run.maxIterations = run.iteration + (extras.get(run.id)?.toolbox.loop.maxIterations ?? 5);
          runScript(run);
        }
        return null;
      }
      case "toolbox_finish": {
        const run = get(a.runId);
        if (!offers(run).actions.includes(a.action)) throw "That action is not available for this run as it stands.";
        if (a.action === "commitLocal") {
          run.state = "complete";
          run.reason = `Committed locally: 4f2c9ab ${a.text || `feat: ${run.task.split("\n")[0]}`}. Nothing was pushed; open a PR when you are ready.`;
          publish(run);
        } else if (a.action === "draftPr") {
          run.shipping = true;
          run.reason = "Opening a draft PR...";
          publish(run);
          script(run.id, [[1600, () => {
            const url = "https://github.com/acme/relay/pull/842";
            Object.assign(run, { state: "complete", shipping: false, prUrl: url, reason: `Draft PR opened: ${url}` });
            publish(run);
          }]]);
        } else if (a.action === "fixRemaining") {
          run.iteration += 1;
          run.maxIterations = Math.max(run.maxIterations, run.iteration);
          runScript(run, true);
        } else {
          if (!a.text?.trim()) throw "Write the follow-up first.";
          if (run.workspaceId) host.chat(run.workspaceId, { type: "userMessage", text: a.text });
          run.state = "complete";
          run.reason = "Your follow-up was sent to the run's workspace; carry on there.";
          publish(run);
        }
        return structuredClone(run);
      }
      case "toolbox_plan_size":
        return { toolbox: structuredClone(extras.get(get(a.runId).id)!.toolbox), bytes: 14_000, newFiles: 1 };
      case "toolbox_dismiss": {
        const run = get(a.runId);
        if (timers.has(run.id) && !["awaitingApproval", "handoff", "complete", "stopped", "failed", "escaped"].includes(run.state)) throw "This run is busy. Wait for it, or stop it first.";
        clear(run.id);
        runs.delete(run.id);
        return null;
      }
      default: throw `Unknown toolbox command ${cmd}`;
    }
  }

  /** A run is at work in this chat, so others' messages are refused. */
  const WORKING = ["planning", "preflight", "implementing", "testing", "reviewing"];
  const atWork = (run: ToolboxRun) => WORKING.includes(run.state) || run.shipping;
  const working = (workspaceId: string) => [...runs.values()].some((run) => run.workspaceId === workspaceId && atWork(run));

  function takeover(workspaceId: string) {
    for (const run of runs.values()) {
      if (run.workspaceId === workspaceId && atWork(run)) {
        if (run.shipping) endShipping(run, "You took the chat over while the draft PR was being opened. The branch or the PR may already exist: check GitHub before trying again.");
        else stop(run, "You sent a message to the run's workspace or started a new session in it, so the run stopped and left it to you. Resume to continue the run.");
      }
    }
  }

  return {
    command,
    seed,
    working,
    takeover,
  };
}
