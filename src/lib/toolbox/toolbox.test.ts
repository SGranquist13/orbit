import { planDraft, planFrom } from "./plan";
import { afterSave } from "./draft";
import { asUser, NOT_SENT, TOOLBOX_BUSY } from "./takeover";
import { hasHidden, visible } from "./visible";
import { describe, expect, test } from "bun:test";
import hiddenCases from "./hidden-cases.json";
import { firstHidden } from "./visible";
import type { ToolboxRun } from "../ipc";
import { fromDraft, isDirty, sectionOf, toDraft, copyOf } from "./draft";
import { createToolboxMock, mockPlan, mockTemplates } from "./mock";
import { droppedByToolbox, findProfile, findRun, isToolboxCommand, parseToolbox } from "./slash";
import { activeSecondsNow, atWork, commitMessage, countsLabel, needsUser, openFindings, severityCounts, stages, tokenSplit, worstCase } from "./view";
import { optionsOf, toOptions, withOptions } from "./options";

const run = (patch: Partial<ToolboxRun> = {}): ToolboxRun => ({
  id: "aaaa1111-x", repoId: "r1", workspaceId: "w1", toolboxId: "builtin:rust", toolboxName: "Rust", task: "Add a thing", state: "planning",
  resumeFrom: null, iteration: 1, maxIterations: 5, plan: null, lanes: [], findings: [], tests: null, tokensUsed: 0, tokensByStep: { planning: 0, writing: 0, reviewing: 0, shipping: 0 }, calls: [], maxTokens: null,
  activeSeconds: 0, maxMinutes: null, additions: 0, deletions: 0, files: 0, reason: null, prUrl: null, createdAt: 1, updatedAt: 1,
  actions: [], canResume: false, markdownDiffers: false, shipping: false, ...patch,
});

describe("slash commands", () => {
  test("only /toolbox is taken", () => {
    expect(isToolboxCommand("/toolbox stop")).toBe(true);
    expect(isToolboxCommand("  /Toolbox")).toBe(true);
    for (const text of ["/toolboxes", "/compact", "run /toolbox plan x"]) expect(parseToolbox(text)).toBeNull();
  });
  test("plan takes leading flags and keeps the task as typed", () => {
    expect(parseToolbox("/toolbox plan Fix --verbose\nsecond line")).toEqual({ kind: "plan", profile: null, task: "Fix --verbose\nsecond line" });
    expect(parseToolbox('/toolbox plan --profile="Relay strict" add x')).toEqual({ kind: "plan", profile: "Relay strict", task: "add x" });
    expect(parseToolbox("/toolbox plan --profile=rust add x")).toEqual({ kind: "plan", profile: "rust", task: "add x" });
  });
  test("wrong use is explained", () => {
    for (const text of ["/toolbox", "/toolbox plan", "/toolbox plan --profile= x", "/toolbox plan --profile rust x", "/toolbox implement now", "/toolbox go"]) {
      expect(parseToolbox(text)?.kind).toBe("error");
    }
    expect(parseToolbox("/toolbox implement --run=ab12")).toEqual({ kind: "implement", run: "ab12" });
    expect(parseToolbox("/toolbox stop")).toEqual({ kind: "stop", run: null });
  });
  test("a profile is one toolbox, by exact name first", () => {
    const boxes = [{ id: "builtin:rust", name: "Rust" }, { id: "a", name: "Rust strict" }, { id: "b", name: "Web" }];
    expect(findProfile("rust", boxes)).toEqual({ id: "builtin:rust" });
    expect(findProfile("stri", boxes)).toEqual({ id: "a" });
    expect("error" in findProfile("us", boxes)).toBe(true);
    expect("error" in findProfile("go", boxes)).toBe(true);
    expect("error" in findProfile("web", [...boxes, { id: "c", name: "web" }])).toBe(true);
  });
  test("the run meant is the chat's own, else the only one", () => {
    const a = run({ state: "awaitingApproval" });
    const b = run({ id: "bbbb2222-x", workspaceId: "w2", state: "awaitingApproval" });
    const at = { repoId: "r1", workspaceId: "w9", run: null };
    expect(findRun("implement", [a], at)).toEqual({ run: a });
    expect("error" in findRun("implement", [], at)).toBe(true);
    expect("error" in findRun("implement", [a, b], at)).toBe(true);
    expect(findRun("implement", [a, b], { ...at, workspaceId: "w2" })).toEqual({ run: b });
    expect(findRun("implement", [a, b], { ...at, run: "bbbb" })).toEqual({ run: b });
    expect("error" in findRun("stop", [a], at)).toBe(true);
    expect("error" in findRun("implement", [a], { ...at, repoId: "r2" })).toBe(true);
  });
});

describe("run view", () => {
  test("only some states need the user", () => {
    expect(["awaitingApproval", "handoff", "escaped", "failed", "interrupted"].every((s) => needsUser(s as ToolboxRun["state"]))).toBe(true);
    expect(["planning", "reviewing", "stopped", "complete"].some((s) => needsUser(s as ToolboxRun["state"]))).toBe(false);
  });
  test("the stepper follows the run", () => {
    const status = (r: ToolboxRun) => stages(r).map((s) => s.status);
    expect(status(run({ state: "awaitingApproval" }))).toEqual(["waiting", "queued", "queued", "queued", "queued", "queued"]);
    expect(status(run({ state: "testing" }))).toEqual(["passed", "passed", "passed", "running", "queued", "queued"]);
    expect(status(run({ state: "failed", resumeFrom: "preflight" }))).toEqual(["passed", "failed", "queued", "queued", "queued", "queued"]);
    expect(status(run({ state: "stopped", resumeFrom: "implementing" }))[2]).toBe("stopped");
    const escaped = run({ state: "escaped", tests: { ok: false, command: "t", tail: "" }, lanes: [{ id: "security", status: "skipped", summary: null, counts: severityCounts([]) }] });
    expect(status(escaped)).toEqual(["passed", "passed", "passed", "failed", "skipped", "failed"]);
    expect(stages(run({ state: "implementing", iteration: 2 }))[2].note).toBe("Pass 2 of 5");
    // An earlier pass's results are not shown as this pass's.
    const fixing = run({ state: "implementing", iteration: 2, tests: { ok: true, command: "t", tail: "" }, lanes: [{ id: "security", status: "findings", summary: null, counts: severityCounts([]) }] });
    expect(status(fixing).slice(3, 5)).toEqual(["queued", "queued"]);
  });
  test("a lane with no result is not a pass", () => {
    const r = run({ state: "handoff", iteration: 1, lanes: [{ id: "security", status: "failed", summary: null, counts: severityCounts([]) }] });
    expect(stages(r)[4].status).toBe("failed");
  });
  test("only open findings are counted and grouped", () => {
    const f = { signature: "s", lane: "l", file: "f", line: 1, title: "t", description: "d", suggestedFix: null };
    const findings = [{ ...f, severity: "low" as const, status: "open" as const }, { ...f, severity: "high" as const, status: "open" as const }, { ...f, severity: "high" as const, status: "fixed" as const }];
    expect(openFindings(findings).map((g) => [g.severity, g.items.length])).toEqual([["high", 1], ["low", 1]]);
    expect(countsLabel(severityCounts(findings))).toBe("0C · 1H · 0M · 1L · 0N");
  });
  test("time runs on only while working", () => {
    expect(activeSecondsNow(run({ state: "testing", activeSeconds: 10, updatedAt: 1000 }), 6000)).toBe(15);
    expect(activeSecondsNow(run({ state: "handoff", activeSeconds: 10, updatedAt: 1000 }), 6000)).toBe(10);
  });
  test("commit messages match the engine's", () => {
    for (const [task, want] of [["Add token refresh.\nMore detail", "feat: add token refresh"], ["Fix the login loop", "fix: fix the login loop"], ["OAuth support", "feat: OAuth support"], ["docs: explain it", "docs: explain it"], ["feat(api)!: x", "feat(api)!: x"]]) {
      expect(commitMessage(task, true)).toBe(want);
    }
    expect(commitMessage("Add x.", false)).toBe("Add x");
  });
  test("the worst case is one plan plus every pass", () => {
    expect(worstCase(mockTemplates()[2]).calls).toBe(1 + 3 * (1 + 4));
  });
});

describe("editor draft", () => {
  test("a toolbox survives the form unchanged", () => {
    for (const t of mockTemplates()) expect(fromDraft(toDraft(t))).toEqual(t);
  });
  test("lines, empty limits and bad numbers", () => {
    const d = { ...toDraft(mockTemplates()[0]), test: " a \n\n b ", maxTokens: "", maxMinutes: "abc", maxIterations: "-2" };
    const t = fromDraft(d);
    expect(t.environment.test).toEqual(["a", "b"]);
    expect([t.loop.maxTokens, t.loop.maxMinutes, t.loop.maxIterations]).toEqual([null, 0, 0]);
  });
  test("dirty means new or changed", () => {
    const saved = { ...mockTemplates()[0], id: "x", builtin: false };
    expect(isDirty(toDraft(saved))).toBe(false);
    expect(isDirty({ ...toDraft(saved), name: "other" })).toBe(true);
    expect(isDirty(toDraft(copyOf(saved)))).toBe(true);
  });
  test("problems point at their section", () => {
    expect(sectionOf('Test: "rm -rf /" is on the denylist ("rm -rf /").')).toBe("environment");
    expect(sectionOf('Lane "x" is on but has no prompt.')).toBe("lanes");
    expect(sectionOf("Maximum iterations must be between 1 and 20.")).toBe("loop");
    expect(sectionOf("Give the toolbox a name.")).toBe("name");
  });
});

describe("mock engine", () => {
  const host = () => {
    const events: ToolboxRun[] = [];
    let n = 0;
    const mock = createToolboxMock({
      checkCommand: () => null,
      repos: [{ id: "r1", name: "relay", path: "p", baseBranch: "main", trusted: true }],
      workspaces: [],
      addWorkspace: () => ({ id: `w${++n}` }) as never,
      emit: (name, payload) => void (name === "toolbox-run" && events.push(payload as ToolboxRun)),
      chat: () => {},
      setStatus: () => {},
    });
    return { mock, events };
  };
  test("seeds every state, with actions only where the engine allows", () => {
    const { mock } = host();
    mock.seed();
    const runs = mock.command("toolbox_runs", {}) as ToolboxRun[];
    expect(new Set(runs.map((r) => r.state)).size).toBe(12);
    expect(runs.find((r) => r.state === "handoff")!.actions).toContain("fixRemaining");
    expect(runs.find((r) => r.state === "awaitingApproval")!.actions).toEqual([]);
    expect(runs.find((r) => r.state === "interrupted")!.canResume).toBe(true);
  });
  test("a message takes a working run over, and updates only move forward", () => {
    const { mock, events } = host();
    const planned = mock.command("toolbox_plan", { repoId: "r1", task: "x" }) as ToolboxRun;
    mock.takeover(planned.workspaceId!);
    const last = events.at(-1)!;
    expect(last.state).toBe("stopped");
    expect(last.canResume).toBe(true);
    expect(last.updatedAt).toBeGreaterThan(events[0].updatedAt);
    mock.command("toolbox_dismiss", { runId: planned.id });
  });
  test("a project file needs approval by hash", () => {
    const { mock } = host();
    mock.seed();
    expect(() => mock.command("toolbox_plan", { repoId: "r-atlas", task: "x" })).toThrow();
    expect(() => mock.command("toolbox_approve_commands", { repoId: "r-atlas", hash: "stale" })).toThrow();
    const found = mock.command("toolbox_resolve", { repoId: "r-atlas" }) as { commandsHash: string };
    expect((mock.command("toolbox_approve_commands", { repoId: "r-atlas", hash: found.commandsHash }) as { commandsApproved: boolean }).commandsApproved).toBe(true);
  });
  test("the plan reads as the engine renders it", () => {
    expect(mockPlan("t").markdown).toContain("## Steps\n\n1. ");
  });
});

describe("hidden characters", () => {
  test("are shown by their code, and ordinary text is left alone", () => {
    expect(visible("rm \u202Egpj.exe\u200B")).toBe("rm ⟨U+202E⟩gpj.exe⟨U+200B⟩");
    expect(visible("tag\u{E0041}s")).toBe("tag⟨U+E0041⟩s");
    expect(visible("a\nb\tc é 漢")).toBe("a\nb\tc é 漢");
    expect(hasHidden({ a: ["x\u2066"] })).toBe(true);
    expect(hasHidden({ a: ["x"] })).toBe(false);
  });
});

describe("taking a run over", () => {
  const busy = () => {
    let taken = false;
    const sent: string[] = [];
    const send = async () => {
      if (!taken) throw `${TOOLBOX_BUSY} Stop it first, or take it over.`;
      sent.push("hi");
    };
    return { sent, send, take: async () => void (taken = true) };
  };
  test("asks, takes over and sends again", async () => {
    const b = busy();
    await asUser(b.send, async () => true, b.take);
    expect(b.sent).toEqual(["hi"]);
  });
  test("declining sends nothing and takes nothing over", async () => {
    const b = busy();
    let took = false;
    expect(await asUser(b.send, async () => false, async () => void (took = true)).catch((e) => e)).toBe(NOT_SENT);
    expect([b.sent, took]).toEqual([[], false]);
  });
  test("other failures pass through without asking", async () => {
    expect(await asUser(async () => { throw "no agent"; }, async () => { throw "asked"; }, async () => {}).catch((e) => e)).toBe("no agent");
  });
});

describe("plan editor", () => {
  const plan = { summary: "s", filesToModify: ["a.ts"], steps: ["one\n  still one", "two"], risks: ["r\n- nested"], markdown: "m" };
  test("editing one part leaves the others exactly as they were", () => {
    const saved = planFrom({ ...planDraft(plan), summary: "new" }, plan);
    expect(saved).toEqual({ ...plan, summary: "new" });
  });
  test("a step of several lines stays one step when another is edited or added", () => {
    const draft = planDraft(plan);
    draft.steps = [draft.steps[0], "two, changed", "three", "  "];
    expect(planFrom(draft, plan).steps).toEqual(["one\n  still one", "two, changed", "three"]);
  });
});

describe("saving while typing", () => {
  const sent = toDraft(mockTemplates()[0]);
  const saved = { ...mockTemplates()[0], id: "new", builtin: false, name: "Saved name" };
  test("untouched form takes the saved toolbox", () => {
    expect(afterSave(sent, sent, saved)!.name).toBe("Saved name");
  });
  test("what was typed during the save stays, now against the saved toolbox", () => {
    const now = { ...sent, guidance: "typed meanwhile" };
    const after = afterSave(now, sent, saved)!;
    expect([after.guidance, after.base.id, isDirty(after)]).toEqual(["typed meanwhile", "new", true]);
  });
  test("another toolbox opened meanwhile is left alone", () => {
    const other = toDraft(mockTemplates()[1]);
    expect(afterSave(other, sent, saved)).toBe(other);
  });
});

test("a run opening its draft PR is at work whatever its state says", () => {
  expect(atWork({ state: "handoff", shipping: true })).toBe(true);
  expect(atWork({ state: "handoff", shipping: false })).toBe(false);
});

test("New chat refuses a /toolbox command that would drop something chosen", () => {
  const none = { image: false, remote: false, attempts: 1, after: false, goal: false, orchestrate: false };
  expect(droppedByToolbox(none)).toBeNull();
  expect(droppedByToolbox({ ...none, image: true })).toContain("the pasted image");
  expect(droppedByToolbox({ ...none, remote: true, attempts: 3, after: true })).toContain("the remote target, several attempts, \"start after\"");
});

test("the window marks the same hidden characters the backend refuses", () => {
  for (const c of hiddenCases) expect([c.name, firstHidden(c.text)]).toEqual([c.name, c.hidden]);
});

describe("where a run's tokens went", () => {
  const by = (planning: number, writing: number, reviewing: number, shipping: number) => ({ planning, writing, reviewing, shipping });
  test("lists the steps that used any, and they add up to the total", () => {
    expect(tokenSplit({ tokensUsed: 60, tokensByStep: by(10, 20, 30, 0) })).toEqual([["Planning", 10], ["Writing and fixes", 20], ["Reviewing", 30]]);
  });
  test("says what an older run never recorded", () => {
    expect(tokenSplit({ tokensUsed: 100, tokensByStep: by(0, 0, 0, 0) })).toEqual([]);
    expect(tokenSplit({ tokensUsed: 100, tokensByStep: by(0, 40, 0, 0) })).toEqual([["Writing and fixes", 40], ["Not recorded by step", 60]]);
  });
});

test("connected apps stay off unless ticked, in the editor and for one run", () => {
  const base = mockTemplates()[0];
  expect(fromDraft(toDraft(base)).useConnectedApps).toBe(undefined);
  expect(fromDraft({ ...toDraft(base), useConnectedApps: true }).useConnectedApps).toBe(true);
  expect(toOptions(optionsOf(base)).options.useConnectedApps).toBe(false);
  expect(withOptions(base, toOptions({ ...optionsOf(base), useConnectedApps: true }).options).useConnectedApps).toBe(true);
});
