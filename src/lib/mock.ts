import { createOrchestratorMock, ORCHESTRATOR_COMMANDS } from "./orchestrator/mock";
import { createToolboxMock } from "./toolbox/mock";
import { patchSettings, publicSettings, redactMcp, resolveMcp } from "./secrets";
import { mockCodeCommand, mockHistoricalFile, simulateCodeTurn } from "./code/mock";
import { mockReviewCommand } from "./review/mock";
import { mockInsightsCommand } from "./insights/mock";
import { BUILTIN_MODELS } from "./settings";
import { commentsSummary } from "./comments";
import { trustRefusal } from "./trust";
// Browser-only mock backend: `bun run dev` + open http://localhost:1420 to iterate on UI
// without building the Rust app. Never loaded inside Tauri.
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { previewTimes } from "./routines";
import { LAUNCH, applyLaunchSeed, launchIssueName, launchMerge, launchSetHero, launchChanges, launchEvents, launchPr, launchSend, launchSuggestions } from "./mock-launch";
import { fill as fillTemplate } from "./templates";
import { AGENT_KINDS, agentLabel, agentTitle, isCore } from "./agents";
import type { ChatNews, TaskRow, AgentEntry, AgentKind, Target, TargetInput, Approval, ApprovalDecision, ApprovalRule, BacklogInput, BacklogItem, Template, TemplateInput, Goal, MemoryProposal, ReleaseInfo, ReleaseOptions, ReleaseResult, Stack, StackLayer, StackPlan, StackPlanLayer, VoiceModel, VoiceModelId, VoiceResult, RepoScripts, WorkspaceRunStatus, AgentEvent, Attachment, FileRef, ImageRef, CleanupCandidate, EnvironmentInfo, FileChange, Issue, Pack, PrStatus, Profile, Related, RemoteDevice, Repo, Routine, RoutineInput, RoutineRun, Settings, SimplifyCandidate, SimplifyRow, SimplifyState, Skill, StoredEvent, Summary, UsageReport, UsageTotals, Workspace, WorkspaceUsage, McpServer, Review, AttemptGroup, StartAttemptsArgs, LinearIssue, LinearTeam, LinearFilter, SecretKind, IntegrationsStatus, UpdateStatus, ModelInfo, ChangeRecord } from "./ipc";

const mockTasks = new Map<string, TaskRow>();
const mockNews = new Map<string, ChatNews>();
const mockReviews = new Map<string, Review>();
function fakeReview(workspaceId: string): Review {
  return {
    workspaceId, prNumber: 827, headSha: "abc123mockhead", createdAt: Date.now(),
    summary: "Found one bug, one risk, and one small cleanup.",
    findings: [
      { path: "src/auth/session.ts", line: 24, severity: "bug", title: "Handle expired sessions", body: "An expired session currently passes the guard and fails on the next request." },
      { path: "src/lib/slug.ts", line: 12, severity: "risk", title: "Keep the fallback unique", body: "Two empty names produce the same slug and may overwrite an existing entry." },
      { path: "src/lib/slug.ts", line: 18, severity: "nit", title: "Name the fallback", body: "A named constant would explain the fallback value." },
    ],
  };
}

const repoScripts: Record<string, RepoScripts> = { r1: { setupScript: "bun install", runScript: "bun run dev -- --port $PORT", copyGlobs: [".env*"] } };
const workspaceRuns: Record<string, WorkspaceRunStatus> = {};
const mockPreviewTargets: Record<string, { path: string; width: number }> = {};
const now = Date.now();
const repos: Repo[] = [
  { id: "r1", name: "relay", path: "C:/code/relay", baseBranch: "main", trusted: true },
  { id: "r2", name: "orbit_market", path: "C:/code/orbit_market", baseBranch: "main", trusted: true },
  { id: "r3", name: "patient-portal-web", path: "C:/code/patient-portal-web", baseBranch: "develop", trusted: true },
];

/** What `agent_catalog` finds: everything installed, unless `?missing=` names it. */
function mockCatalog(prefs: Settings["agentPrefs"], missing: string[]): AgentEntry[] {
  const more: Record<AgentKind, [command: string, url: string]> = {
    claude: ["claude auth login", "https://claude.com/claude-code"], codex: ["codex login", "https://developers.openai.com/codex/cli"],
    antigravity: ["agy login", "https://antigravity.google/docs/cli/install"], grok: ["grok login", "https://docs.grok.com/build/overview"],
  };
  return AGENT_KINDS.map((id) => {
    const core = isCore(id), limit = core ? "enforced" : "unavailable";
    return {
      id, label: agentLabel[id], name: agentTitle[id], enabled: prefs[id]?.enabled ?? id !== "grok", onByDefault: id !== "grok",
      path: missing.includes(id) ? null : `C:\\Users\\you\\bin\\${more[id][0].split(" ")[0]}.exe`, error: null, loginCommand: more[id][0], installUrl: more[id][1], apiKey: null,
      caution: id === "grok" ? "SpaceXSI's terms bar using Grok to build products that compete with SpaceXSI. Check that your work is allowed before you turn it on." : null,
      can: { approvals: core ? "enforced" : "promise", readOnly: limit, planLimits: limit, plugins: id === "claude", extraFolders: id === "claude", toolbox: core, splitTasks: core, localModels: core, remote: core },
    };
  });
}

/** Shaped like the agents' own catalogs. */
function mockModels(agent: AgentKind): ModelInfo[] {
  if (!isCore(agent)) return [["Gemini 3 Pro (High)", "Gemini 3 Pro"], ["Gemini 3 Flash", "Gemini 3 Flash"]].filter(() => agent === "antigravity")
    .map(([id, label], i) => ({ id, label, description: "", isDefault: i === 0, efforts: [], defaultEffort: null }));
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  const claude: Record<string, [string, string]> = {
    opus: ["Opus 5.6", "For complex work and everyday tasks"],
    fable: ["Fable 5.2", "For your toughest challenges"],
    sonnet: ["Sonnet 5.6", "Most efficient for simpler tasks"],
    haiku: ["Haiku 5.5", "Fastest for quick answers"],
  };
  return BUILTIN_MODELS[agent].map((id, i) => ({
    id, label: agent === "claude" ? claude[id][0] : id, description: agent === "claude" ? claude[id][1] : "Model for coding work.",
    isDefault: i === 0, efforts: agent === "claude" ? efforts : [...efforts, "ultra"], defaultEffort: agent === "claude" ? null : "low",
  }));
}

const ws = (id: string, repoId: string, name: string, agent: AgentKind, status: Workspace["status"]): Workspace => ({
  id,
  repoId,
  name,
  branch: `you/${name.toLowerCase().replace(/\W+/g, "-").replace(/-$/, "")}`,
  path: `C:/Users/you/.orbit/worktrees/${id}`,
  agent,
  model: agent === "claude" ? "opus" : null,
  status,
  agentSessionId: null,
  issueNumber: null,
  createdAt: now,
  updatedAt: now,
  seenSeq: 0,
  dismissedSeq: 0,
  profile: null,
  disabledPacks: [],
  disabledMcpServers: [],
  snoozedUntil: 0,
  checksFailed: false,
  checksCommand: null,
  checksOutput: null,
  syncConflicts: [],
  behind: 0,
  ahead: 0,
  routineId: null,
  attemptGroup: null,
  commentsNew: 0,
  commentsNote: null,
  stackStuck: false,
  afterWorkspaceId: null,
  afterMode: null,
  queuedPrompt: null,
  linearIssue: null,
  linearUrl: null,
  targetId: null,
  taskId: id,
  seenAt: now - 3 * 3_600_000,
});

const workspaces: Workspace[] = [
  ws("w1", "r1", "Fix onboarding crash", "claude", "idle"),
  ws("w2", "r1", "Billing webhooks", "codex", "done"),
  ws("w3", "r1", "Refactor auth flow", "claude", "idle"),
  ws("w4", "r1", "Slack: repair invite expiry", "claude", "error"),
  ws("w5", "r1", "Migrate billing schema", "claude", "idle"),
  ws("w6", "r1", "Test token rotation", "codex", "running"),
  ws("w7", "r1", "Profile the sync worker", "claude", "idle"),
];
// Remote targets (Preview): one ssh host and one Docker sandbox; w7 runs on the ssh host.
let mockTargets: Target[] = [
  { id: "t-ssh", kind: "ssh", name: "relay-dev", sshHost: "relay-dev.internal", sshPort: 22, dockerImage: null, remoteRoot: "~/relay", createdAt: now },
  { id: "t-docker", kind: "docker", name: "relay-sandbox", sshHost: null, sshPort: null, dockerImage: "oven/bun:1.3", remoteRoot: "/work", createdAt: now },
];
Object.assign(workspaces.find((w) => w.id === "w7")!, { targetId: "t-ssh", path: "~/orbit/.orbit-worktrees/relay/profile-the-sync-worker-3f2a" });
// w2's PR has two unresolved reviewer threads that Orbit has not handed to the agent yet.
const mockCommentsPr: PrStatus = { number: 829, title: "feat(billing): idempotent Stripe webhooks", url: "https://github.com/acme/relay/pull/829", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: "", reviewers: [], checks: { passed: 4, failed: 0, pending: 0, failing: [] } };
Object.assign(workspaces.find((w) => w.id === "w2")!, { commentsNew: 0, commentsNote: "Addressed 3 of 3 comments" });
// w6 has a green PR you have already looked at, so Tasks shows it as ready to review.
const mockReadyPr: PrStatus = { number: 832, title: "perf(sync): batch conversation cursor reads", url: "https://github.com/acme/relay/pull/832", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: "REVIEW_REQUIRED", reviewers: [], checks: { passed: 6, failed: 0, pending: 0, failing: [] } };
workspaces.find((w) => w.id === "w6")!.seenSeq = 21;
workspaces.find((w) => w.id === "w3")!.behind = 2;
// w5 waits for w2's PR to merge before it starts.
Object.assign(workspaces.find((w) => w.id === "w5")!, { afterWorkspaceId: "w2", afterMode: "merged", queuedPrompt: "Migrate the billing schema to the new invoices table." });
const repoAutoAddress: Record<string, "off" | "suggest" | "auto" | null> = {};

// A completed Best of N group is available through attempt_group("attempt-demo").
const attemptGroups: AttemptGroup[] = [{
  id: "attempt-demo", prompt: "Add retry handling", repoId: "r1", createdAt: now - 600_000,
  status: "running", winnerWorkspaceId: null,
  workspaceIds: ["attempt-a", "attempt-b", "attempt-c"],
  attempts: ["attempt-a", "attempt-b", "attempt-c"].map((id, i) => {
    const w = ws(id, "r1", `add-retry-handling · ${"ABC"[i]}`, i === 1 ? "codex" : "claude", "done");
    w.attemptGroup = w.taskId = "attempt-demo";
    w.branch = `you/add-retry-handling-${"abc"[i]}`;
    // Attempts stay available through attempt_group without crowding the demo fleet.
    return { workspaceId: id, finished: true, durationMs: 60_000 + i * 10_000, costUsd: 0.1 + i * 0.05,
      summary: { checks: i === 2 ? "fail" : "pass", filesChanged: i + 1, additions: 12 + i * 8, deletions: 3 + i, durationMs: 60_000 + i * 10_000, costUsd: 0.1 + i * 0.05 } };
  }),
}];

// w1 running (seen), w2 finished unseen, w3 asked a question unseen, w4 failed unseen, w1's PR has failing checks.
const seenSeq: Record<string, number> = { w1: 40, w2: 6, w3: 5, w4: 3 };
workspaces[2].profile = null;
workspaces[0].issueNumber = 398;
for (const w of workspaces) w.seenSeq = seenSeq[w.id] ?? 0;
// Trunk handling: w2's ship gate failed, w5's auto-sync hit conflicts, w6 is old and far behind base.
Object.assign(workspaces[1], {
  checksFailed: false,
  checksCommand: "bun run typecheck",
  checksOutput: "Typecheck passed. All 41 billing tests pass.",
});
Object.assign(workspaces[4], { behind: 4, ahead: 3, syncConflicts: ["src/db/schema.ts", "src/billing/invoice.ts"] });
Object.assign(workspaces[5], { behind: 0, ahead: 2, createdAt: now - 18 * 60_000 });
workspaces[4].seenSeq = 20;
workspaces[5].seenSeq = 21;

const min = 60_000;
const sum = (id: string, ageMin: number, p: Partial<Summary>): Summary => ({
  workspaceId: id,
  lastSeq: 0,
  lastActivityTs: now - ageMin * min,
  lastTurnSeq: 0,
  lastTurnError: null,
  lastTurnInterrupted: false,
  lastAssistantText: null,
  lastUserText: null,
  routineName: null,
  firstUserText: p.lastUserText ?? null,
  ...p,
});
const summaries: Summary[] = [
  sum("w1", 0, { lastSeq: 40, lastTurnSeq: 30, lastAssistantText: "Pushed the branch. Opening a draft PR with the template now.", lastUserText: "/shipkit:ship mention the slug fallback" }),
  sum("w2", 4, { lastSeq: 12, lastTurnSeq: 12, lastAssistantText: "Webhook retries now back off exponentially and the handler is idempotent. Added tests for duplicate delivery.", lastUserText: "Make the Stripe webhook handler idempotent" }),
  sum("w3", 55, { lastSeq: 9, lastTurnSeq: 9, lastAssistantText: "I can split the auth flow into session and token modules.\n\nDo you want me to keep the legacy cookie path working during the migration?", lastUserText: "Refactor the auth flow" }),
  sum("w5", 70, { lastSeq: 20, lastTurnSeq: 20, lastAssistantText: "Schema migration written and tested locally.", lastUserText: "Migrate the billing schema to the new invoice tables" }),
  sum("w6", 600, { lastSeq: 21, lastTurnSeq: 21, lastAssistantText: "Pricing layout prototype is ready for a look.", lastUserText: "Try a three-column pricing layout" }),
  sum("w4", 3, { lastSeq: 8, lastTurnSeq: 8, lastTurnError: "Invite expiry regression: expected 7 days, received 1 hour", lastAssistantText: "Slack mention from Maya Chen in #relay-support: invited teammates are locked out after one hour. Reproduced the expiry regression; the failing test is ready.", lastUserText: "Maya Chen · #relay-support: @orbit Fix invite links expiring after one hour; they should last seven days." }),
];

// Images and files saved through the mock `save_image` / `save_file`, keyed by their fake path.
// The two seeded screenshots are real PNGs rendered from HTML and served from public/mock.
const mockImages = new Map<string, string>([
  ["C:/mock/images/signup-error.png", "/mock/signup-error.png"],
  ["C:/mock/images/crash-console.png", "/mock/crash-console.png"],
]);
let mockImageSeq = 0;
let mockFileSeq = 0;

let seq = 0;
const e = (event: AgentEvent): StoredEvent => ({ seq: ++seq, ts: now, event });
const transcript: StoredEvent[] = [
  e({
    type: "userMessage",
    text: "The onboarding flow crashes when the org name is empty. Find the cause and fix it, with a test.",
    images: [
      { path: "C:/mock/images/signup-error.png", mediaType: "image/png" },
      { path: "C:/mock/images/crash-console.png", mediaType: "image/png" },
    ],
    files: [{ path: "C:/mock/files/1/report.pdf", name: "report.pdf", mediaType: "application/pdf", size: 482_300 }],
  }),
  e({ type: "message", text: "I'll trace the onboarding submit path and find where an empty org name blows up." }),
  e({ type: "toolCall", id: "t1", name: "Grep", input: { pattern: "createOrganization" } }),
  e({ type: "toolResult", id: "t1", output: "src/onboarding/submit.ts:42\nsrc/api/org.ts:17", isError: false }),
  e({ type: "toolCall", id: "t2", name: "Read", input: { file_path: "src/onboarding/submit.ts" } }),
  e({ type: "toolResult", id: "t2", output: "…", isError: false }),
  e({ type: "toolCall", id: "t3", name: "Bash", input: { command: "bun test src/onboarding" } }),
  e({ type: "toolResult", id: "t3", output: "1 fail: slugify(undefined)", isError: true }),
  e({
    type: "message",
    text: "Found it: `slugify(org.name)` runs before validation, so an empty name reaches `name.trim()` as `undefined`.\n\n**Fix**\n- Validate the org name before slugging\n- Fall back to a generated slug\n- Added `submit.test.ts` covering the empty case",
  }),
  e({ type: "toolCall", id: "t4", name: "Edit", input: { file_path: "src/onboarding/submit.ts" } }),
  e({ type: "toolResult", id: "t4", output: "ok", isError: false }),
  e({
    type: "usage", inputTokens: 38, outputTokens: 3400, cacheReadTokens: 252_000, cacheWriteTokens: 16_000,
    contextTokens: 170_000, contextWindow: 200_000, costUsd: 0.214, model: "claude-opus-4",
  }),
  e({ type: "turnCompleted", durationMs: 74000, costUsd: 0.214, isError: false, error: null }),
  e({ type: "userMessage", text: "mention the slug fallback", skill: "shipkit:ship" }),
  e({ type: "toolCall", id: "t5", name: "Bash", input: { command: "git push -u origin HEAD" } }),
];

const historyTranscript: StoredEvent[] = [
  ...transcript.map(row => row.event.type === "turnCompleted" ? { ...row, commitSha: "1".repeat(40) } : row),
  { ...e({ type: "turnCompleted", durationMs: 2000, costUsd: 0.01, isError: false, error: null }), commitSha: "2".repeat(40) },
  e({ type: "userMessage", text: "Add onboarding validation" }),
  e({ type: "message", text: "Added validation to src/onboarding/submit.ts." }),
  { ...e({ type: "turnCompleted", durationMs: 3000, costUsd: 0.02, isError: false, error: null }), commitSha: "3".repeat(40) },
  e({ type: "userMessage", text: "Cover the onboarding edge case" }),
  e({ type: "message", text: "The onboarding test now covers empty names." }),
  { ...e({ type: "turnCompleted", durationMs: 4000, costUsd: 0.02, isError: false, error: null }), commitSha: "4".repeat(40) },
];

// Preserve the original four checkpoints and continue the same onboarding investigation.
for (const [i, [request, reply]] of [
  ["Reject whitespace-only organization names", "Trim the name before validating; whitespace now returns the same field error as an empty name."],
  ["Validate the work email before creating an organization", "Missing and malformed email addresses are rejected before the API call."],
  ["Keep punctuation-only organization names working", "Names such as !!! use a generated org slug when slugify returns an empty string."],
  ["Test the generated slug fallback", "Added regression coverage for punctuation-only names and verified the org- prefix."],
  ["Run the onboarding checks before review", "All 7 onboarding tests and the typecheck pass. The browser signup smoke test still needs verification."],
].entries()) {
  historyTranscript.push(e({ type: "userMessage", text: request }), e({ type: "message", text: reply }), {
    ...e({ type: "turnCompleted", durationMs: 32_000 + i * 7_000, costUsd: 0.04 + i * 0.01, isError: false, error: null }), commitSha: String(i + 5).repeat(40),
  });
}
historyTranscript.push(e({ type: "pairNotes", notes: [{ path: "src/lib/slug.ts", line: 9, severity: "warn", text: "The short random slug can collide. Retry organization creation on a unique-slug conflict before shipping." }] }));

const changes: FileChange[] = [
  { path: "src/onboarding/submit.ts", additions: 18, deletions: 4, untracked: false },
  { path: "src/onboarding/submit.test.ts", additions: 46, deletions: 0, untracked: true },
  { path: "src/lib/slug.ts", additions: 3, deletions: 1, untracked: false },
];

// w3 carries a 600-line change so the Ship panel offers "Split into stack" in the mock.
const bigChanges: FileChange[] = [
  { path: "src/lib/slug.ts", additions: 6, deletions: 3, untracked: false },
  { path: "src/types/auth.ts", additions: 60, deletions: 5, untracked: false },
  { path: "src/types/session.ts", additions: 40, deletions: 0, untracked: true },
  { path: "src/auth/login.ts", additions: 150, deletions: 40, untracked: false },
  { path: "src/auth/refresh.ts", additions: 90, deletions: 10, untracked: true },
  { path: "src/ui/LoginForm.tsx", additions: 120, deletions: 30, untracked: false },
  { path: "src/ui/LoginForm.test.tsx", additions: 55, deletions: 0, untracked: true },
];
/** Release helper: repos that already got a release this session (the next plan starts from it). */
const mockReleased: Record<string, string> = {};
function mockReleasePlan(repoId: string): ReleaseInfo {
  const repo = repos.find((r) => r.id === repoId);
  const last = mockReleased[repoId] ?? "1.2.0";
  const fresh = !mockReleased[repoId];
  return {
    repoId, repoName: repo?.name ?? "repo", base: repo?.baseBranch ?? "main", lastTag: `v${last}`, currentVersion: last,
    files: [{ path: "package.json", kind: "package.json", version: last }],
    commits: fresh ? 3 : 0, prs: fresh ? 3 : 0, source: fresh ? "prs" : "none",
    notes: fresh ? "### Features\n\n- Stream billing history as CSV for large accounts (#823) by @maya-chen\n- Add saved views for the shared inbox (#824) by @jonah-patel\n\n### Fixes\n\n- Preserve the archived filter when searching conversations (#825) by @elena-ruiz" : "",
    bump: fresh ? "minor" : "patch",
    version: fresh ? "1.3.0" : (() => { const [a, b, c] = last.split(".").map(Number); return `${a}.${b}.${c + 1}`; })(),
    clean: true, hasRemote: true,
  };
}
const mockStacks: Record<string, Stack> = {
  w2: { workspaceId: "w2", base: "main", state: "ok", note: null, createdAt: now - 45 * 60_000,
    layers: [
      { title: "Store processed Stripe event IDs", files: ["src/db/migrations/0042_webhook_events.sql"] },
      { title: "Make webhook delivery idempotent", files: ["src/billing/webhook.ts", "src/billing/retry.ts"] },
      { title: "Cover duplicate delivery and retry limits", files: ["src/billing/webhook.test.ts"] },
    ].map((l, i): StackLayer => ({ ...l, body: "Billing webhook reliability: schema, handler, and regression coverage reviewed in order.", branch: `you/billing-webhooks-stack-${i + 1}`, baseBranch: i === 0 ? "main" : `you/billing-webhooks-stack-${i}`, prNumber: 828 + i, url: `https://github.com/acme/relay/pull/${828 + i}`, state: "OPEN", isDraft: false, checksPassed: 7, checksFailed: 0, checksPending: 0, reviewDecision: i < 2 ? "APPROVED" : "REVIEW_REQUIRED", tip: `${i + 1}a7d92e`.padEnd(40, "0") })),
  },
};
let mockStackPr = 200;

function mockStackPlan(id: string): StackPlan {
  const files = id === "w3" ? bigChanges : changes;
  const lines = (f: FileChange) => f.additions + f.deletions;
  const names = files.map((f) => f.path);
  const take = (re: RegExp) => names.filter((n) => re.test(n));
  const groups: StackPlanLayer[] = [
    { title: "Add the shared types", body: "Types and schema the rest builds on.", files: take(/\/types\//) },
    { title: "Implement the logic", body: "Behaviour on top of the new types.", files: take(/\/(auth|onboarding|lib)\/(?!.*test)/) },
    { title: "Wire up the UI and tests", body: "Components and the tests that need everything above.", files: names.filter((n) => /\/ui\/|test/.test(n)) },
  ].filter((g) => g.files.length > 0);
  const used = new Set(groups.flatMap((g) => g.files));
  const rest = names.filter((n) => !used.has(n));
  if (rest.length) groups[groups.length - 1].files.push(...rest);
  const layers = groups.length >= 2 ? groups : [{ ...groups[0], files: names.slice(0, 1) }, { title: "The rest", body: "", files: names.slice(1) }];
  return { files: files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions })), totalLines: files.reduce((n, f) => n + lines(f), 0), layers, fallback: false, suggested: files.reduce((n, f) => n + lines(f), 0) > 400 };
}

const mcpServers: McpServer[] = [
  { id: "mcp-files", name: "files", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:/code"], env: { API_TOKEN: "mock-value" }, url: null, headers: {}, enabled: true },
  { id: "mcp-docs", name: "docs", transport: "http", command: "", args: [], env: {}, url: "https://docs.acme.dev/mcp", headers: {}, enabled: true },
];

let mcpImports: McpServer[] = [];

function validateMcpServer(server: McpServer) {
  if (!/^[a-z0-9_-]+$/.test(server.name)) throw "MCP server name must match [a-z0-9_-]+";
  if (server.transport === "stdio" && !server.command.trim()) throw "stdio MCP servers need a command";
  if (server.transport === "http" && !server.url?.trim()) throw "HTTP MCP servers need a URL";
  if (!["stdio", "http"].includes(server.transport)) throw "MCP transport must be stdio or http";
}

const packs: Pack[] = [
  { name: "shipkit", plugin: "shipkit", description: "Ship work from an Orbit chat.", path: "", source: null, builtin: true, enabled: true, skillCount: 0, commandCount: 6 },
  { name: "team-skills", plugin: "team", description: "Team conventions: TDD, release notes and build fixes.", path: "", source: "https://github.com/acme/team-skills.git", builtin: false, enabled: true, skillCount: 2, commandCount: 1 },
];
const sk = (id: string, kind: Skill["kind"], description: string, argumentHint: string | null = null): Skill => ({
  id, kind, description, argumentHint, pack: id.split(":")[0], name: id.split(":")[1], path: "",
});
const skills: Skill[] = [
  sk("shipkit:ship", "command", "Commit everything, push the branch, and open (or update) a draft PR.", "[notes]"),
  sk("shipkit:fix-ci", "command", "Find failing CI checks on this branch's PR, fix them, and push."),
  sk("shipkit:address-comments", "command", "Address unresolved review comments on this branch's PR and push the fixes."),
  sk("shipkit:rebase", "command", "Rebase this branch onto the latest base branch, resolve conflicts, and push."),
  sk("shipkit:write-ticket", "command", "Turn rough notes into a well-formed GitHub issue and file it.", "<notes>"),
  sk("team:build-fix", "command", "Detect the build system and incrementally fix build/type errors."),
  sk("team:tdd", "skill", "Test-driven development: write failing tests first, then implement."),
  sk("team:release-notes", "skill", "Draft release notes from merged PRs since the last tag."),
];
const prof = (name: string, description: string, p: Partial<Profile> = {}): Profile => ({
  id: `shipkit:${name}`, pack: "shipkit", description, model: null, agent: null, readonly: false, skills: [], instructions: "", path: "",
  name: (name[0].toUpperCase() + name.slice(1)).replace("-", " "), ...p,
});
const profiles: Profile[] = [
  prof("builder", "Default generalist. Implements the task end to end with tests and a short summary."),
  prof("debugger", "Reproduces the bug, finds the root cause, and makes the smallest correct fix with a regression test."),
  prof("planner", "Read-only. Explores the code and writes an implementation plan; changes nothing.", { readonly: true }),
  prof("reviewer", "Read-only adversarial pre-ship review by a second model. Findings ranked by severity.", { agent: "codex", readonly: true }),
  prof("shipper", "Gets the branch green, reviewed, and merged with minimal new code.", {
    skills: ["shipkit:preflight", "shipkit:ship", "shipkit:fix-ci", "shipkit:address-comments", "shipkit:rebase"],
  }),
  prof("ticket-writer", "Read-only. Turns rough notes into well-formed GitHub issues, checking the code first.", {
    readonly: true, skills: ["shipkit:write-ticket"],
  }),
];
const pr: PrStatus = {
  number: 827, title: "fix(onboarding): handle empty org name", url: "https://github.com/acme/relay/pull/827", state: "OPEN",
  isDraft: false, mergeable: "MERGEABLE", reviewDecision: "CHANGES_REQUESTED", reviewers: [{ login: "maya", state: "changes" }],
  checks: { passed: 5, failed: 1, pending: 1, failing: ["test (ubuntu)"] },
};

// What the Ship panel's own actions did to the mock pull requests.
const mockReadied = new Set<number>();
const mockAsked: Record<number, string[]> = {};
function mockPr(id: string): PrStatus | null {
  if (id.startsWith("control-")) return null;
  if (id === "w7") return mockReadyPr;
  if (id === "w2") return mockCommentsPr;
  if (id === "w3") return { number: 833, title: "refactor(auth): split session and token modules", url: "https://github.com/acme/relay/pull/833", state: "OPEN", isDraft: true, mergeable: "MERGEABLE", reviewDecision: "REVIEW_REQUIRED", reviewers: [], checks: { passed: 7, failed: 0, pending: 0, failing: [] } } satisfies PrStatus;
  if (LAUNCH) return launchPr(id);
  return id === "w1" ? pr : null;
}

const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();
const issue = (number: number, title: string, labels: string[], author: string, hoursAgo: number, comments: number): Issue => ({
  number, title, labels, author, comments, state: "OPEN", url: `https://github.com/acme/relay/issues/${number}`, updatedAt: ago(hoursAgo),
});
const issues: Issue[] = [
  issue(412, "Dark mode flashes white on first paint", ["bug", "ui"], "ada", 2, 3),
  issue(409, "Support SSO login via SAML", ["feature", "auth", "enterprise"], "grace", 20, 11),
  issue(398, "Onboarding crashes when the org name is empty", ["bug", "p1"], "linus", 30, 5),
  issue(391, "Export billing history as CSV", ["feature"], "ada", 96, 0),
  issue(377, "Webhook retries should back off exponentially", ["enhancement", "billing"], "margaret", 200, 2),
  issue(352, "Docs: document the self-hosting env vars", ["documentation", "good first issue"], "dennis", 600, 1),
];


const linearIssues: LinearIssue[] = [
  { id: "li1", identifier: "ENG-123", title: "Flaky login test on CI", description: "The `login.spec` test fails about 1 in 10 runs. Repro: run it in a loop.", state: "In Progress", stateType: "started", priority: 2, priorityLabel: "High", labels: ["bug", "ci"], url: "https://linear.app/acme/issue/ENG-123/flaky-login-test-on-ci", updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), teamKey: "ENG", project: "Web app", repoId: "r1" },
  { id: "li2", identifier: "ENG-87", title: "Preserve inbox filters when switching teams", description: "Save the selected inbox view per team so switching back restores the unread and assigned filters.", state: "Todo", stateType: "unstarted", priority: 3, priorityLabel: "Normal", labels: ["inbox", "ux"], url: "https://linear.app/acme/issue/ENG-87/preserve-inbox-filters", updatedAt: new Date(Date.now() - 30 * 3_600_000).toISOString(), teamKey: "ENG", project: "Shared inbox", repoId: "r1" },
  { id: "li3", identifier: "MKT-9", title: "Refresh the pricing page hero", description: "Swap the screenshot and tighten the copy.", state: "Backlog", stateType: "backlog", priority: 4, priorityLabel: "Low", labels: ["design"], url: "https://linear.app/acme/issue/MKT-9/refresh-the-pricing-page-hero", updatedAt: new Date(Date.now() - 200 * 3_600_000).toISOString(), teamKey: "MKT", project: "Brand", repoId: "r1" },
];
const linearTeams: LinearTeam[] = [{ id: "t1", key: "ENG", name: "Engineering" }, { id: "t2", key: "MKT", name: "Marketing" }];
// Tokens live only in the backend; the mock keeps them here and, like it, only ever reports set / last four.
const mockSecrets: Record<SecretKind, string> = { linear: "lin_api_mock0000000000abcd", slackBot: "xoxb-mock-0000-0000-wxyz", slackApp: "xapp-mock-0000-0000-1234" };
const secretStatus = (kind: SecretKind) => ({ set: !!mockSecrets[kind], last4: mockSecrets[kind].length >= 12 ? mockSecrets[kind].slice(-4) : "" });
const integrationsStatus = (): IntegrationsStatus => ({
  linear: secretStatus("linear"),
  slackBot: secretStatus("slackBot"),
  slackApp: secretStatus("slackApp"),
  slack: settings.slackEnabled && mockSecrets.slackBot && mockSecrets.slackApp ? "connected" : "off",
});

const attachments: Attachment[] = [];
const suggested: Related[] = [];
const relatedDefaults: Record<string, string[]> = { r1: [] };
if (LAUNCH) applyLaunchSeed({ ws, sum, repos, workspaces, summaries, issues, suggested });
// Common screenshot fixtures for both the default demo and the scripted launch seed.
Object.assign(workspaces.find(w => w.id === "w2")!, { commentsNew: 0, commentsNote: "Addressed 3 of 3 comments" });
Object.assign(workspaces.find(w => w.id === "w5")!, { afterWorkspaceId: "w2", afterMode: "merged", queuedPrompt: "Apply the invoice migration after the webhook event schema merges." });
Object.assign(workspaces.find(w => w.id === "w7")!, { targetId: "t-ssh", path: "~/relay/.orbit-worktrees/profile-sync-worker", status: "done", seenSeq: 32 });
for (const s of summaries) {
  if (s.workspaceId === "w1") Object.assign(s, { lastAssistantText: "Seven onboarding tests and the typecheck pass. The browser check caught a generated-slug collision; paused for review at turn 9 of 12.", lastUserText: "Run the onboarding checks before review" });
  if (s.workspaceId === "w3") Object.assign(s, { lastAssistantText: "Claude extracted session handling; Codex is testing token rotation and legacy cookies before integration.", lastUserText: "Split auth into session and token modules without breaking existing sessions" });
  if (s.workspaceId === "w4") Object.assign(s, { lastSeq: 8, lastTurnSeq: 8, lastTurnError: "Invite expiry regression: expected 7 days, received 1 hour", lastAssistantText: "Slack mention from Maya Chen in #relay-support: invited teammates are locked out after one hour. Reproduced the expiry regression; the failing test is ready." });
  if (s.workspaceId === "w6") Object.assign(s, { lastAssistantText: "Covering refresh-token rotation and legacy cookie sessions; 18 of 21 cases pass." });
}
// Running chats say how long their turn has been going.
for (const s of summaries) if (workspaces.find(w => w.id === s.workspaceId)?.status === "running") s.turnStartedAt = now - (s.workspaceId === "w6" ? 72_000 : 6 * 60_000);
const syncSummary = sum("w7", 2, { lastSeq: 32, lastTurnSeq: 32, lastAssistantText: "Reduced sync-worker p95 from 840 ms to 310 ms by batching cursor reads. Should I keep the benchmark report?", lastUserText: "Profile the sync worker on relay-dev" });
const syncSummaryIndex = summaries.findIndex(s => s.workspaceId === "w7");
if (syncSummaryIndex < 0) summaries.push(syncSummary);
else summaries[syncSummaryIndex] = syncSummary;

const demoTranscripts = new Map<string, StoredEvent[]>();
function demoEvents(id: string): StoredEvent[] {
  if (demoTranscripts.has(id)) return demoTranscripts.get(id)!;
  const stories: Record<string, [string, string]> = {
    a1: ["Add a CSV export for invoices.", "Added the CSV export with a header row and escaped commas. All export tests passed."],
    a2: ["Repair the footer links.", "The footer now links to the current help pages."],
    w3: ["Split auth into session and token modules without breaking existing sessions. Run the implementation and regression coverage in parallel.", "The plan assigns session extraction to Claude and token-rotation tests to Codex. Claude's change is in cross-review; Codex is finishing the concurrent-refresh cases. Integration waits for both parts."],
    w4: ["Maya Chen · Slack #relay-support · @orbit: Invite links expire after one hour. Fix the expiry to seven days and cover it with a regression test.", "Reproduced the bug in src/invites/expiry.ts. The stored TTL is 3,600 seconds; the contract is 604,800 seconds. The regression test fails as expected; next I will update the TTL and rerun the invite suite."],
    w6: ["Cover token rotation, expired sessions, and legacy cookies while Claude extracts session handling.", "18 of 21 auth cases pass. Adding concurrent refresh coverage to ensure a rotated token cannot be reused."],
    w7: ["Profile the sync worker on relay-dev using a 50,000-conversation account.", "Batched cursor reads eliminate repeated database round trips. Across 200 samples, sync-worker p95 dropped from 840 ms to 310 ms; all 14 sync tests pass. Should I keep the benchmark report?"],
  };
  const story = stories[id];
  const rows = story ? [e({ type: "userMessage", text: story[0] }), e({ type: "message", text: story[1] }), e({ type: "turnCompleted", durationMs: 126000, costUsd: 0.18, isError: id === "w4", error: id === "w4" ? "Invite expiry regression: expected 7 days, received 1 hour" : null })] : launchEvents(id, []);
  if (id === "w7") {
    const samples = Array.from({ length: 24 }, (_, index) => {
      const id = "sample-" + index;
      return [
        e({ type: "toolCall", id, name: "Read", input: { file_path: "benchmarks/run-" + index + ".json" } }),
        e({ type: "toolResult", id, output: "Cursor batch " + index, isError: false }),
      ];
    });
    rows.splice(1, 0, ...samples.flat());
  }
  if (id === "w6") {
    const plan = { ...mockPlan(2), items: ["Read the session code", "Cover expired sessions and old cookies", "Cover concurrent refresh", "Run the tests"].map((text, index) => ({ text, status: index < 2 ? "done" as const : index === 2 ? "inProgress" as const : "pending" as const })) };
    latestPlans.set(id, plan);
    // Still working: no end of turn, and one edit in progress.
    rows.splice(1, 2, e(plan), e({ type: "thinking", text: "A refresh token that was already rotated must be refused. I should send two refreshes at once and expect exactly one to win." }),
      e({ type: "toolCall", id: "w6-read", name: "Read", input: { file_path: "src/session/token.ts" } }), e({ type: "toolResult", id: "w6-read", output: "export function rotate(token: string) {", isError: false }),
      e({ type: "toolCall", id: "w6-test", name: "Bash", input: { command: "bun run test auth" } }), e({ type: "toolResult", id: "w6-test", output: "18 pass\n3 fail", isError: true }),
      e({ type: "message", text: story![1] }), e({ type: "toolCall", id: "w6-edit", name: "Edit", input: { file_path: "src/session/token.test.ts", old_string: "", new_string: "it('refuses a rotated token')" } }));
  }
  if (id === "w2") rows.push(e({ type: "commentsAddressed", total: 3, resolved: 3, repliedOnly: 0, prNumber: 829 }), e({ type: "info", message: "Addressed 3 of 3 comments: event-id uniqueness, out-of-order delivery, and capped retry delays. All threads resolved." }));
  demoTranscripts.set(id, rows);
  return rows;
}

const totals = (inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number, costUsd: number, turns: number): UsageTotals => ({
  inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, turns,
});
// w1 sits at 85% of its window (warn state); w2 is Codex (no cost); w4 has never reported usage.
const usageByWs: Record<string, WorkspaceUsage> = {
  w1: { workspaceId: "w1", total: totals(180, 21_400, 1_450_000, 96_000, 1.42, 7), session: totals(180, 21_400, 1_450_000, 96_000, 1.42, 7), contextTokens: 170_000, contextWindow: 200_000, model: "claude-opus-4" },
  w2: { workspaceId: "w2", total: totals(61_000, 9_800, 410_000, 0, 0, 4), session: totals(61_000, 9_800, 410_000, 0, 0, 4), contextTokens: 98_000, contextWindow: 258_400, model: "gpt-6.1-sol" },
  w3: { workspaceId: "w3", total: totals(90, 6_100, 380_000, 41_000, 0.61, 3), session: totals(90, 6_100, 380_000, 41_000, 0.61, 3), contextTokens: 44_000, contextWindow: 200_000, model: "claude-opus-4" },
};
const sumTokens = (t: UsageTotals) => t.inputTokens + t.outputTokens + t.cacheWriteTokens;

function mockReport(sinceMs: number | null): UsageReport {
  const span = sinceMs === null ? 1 : Math.min(1, Math.max(0.1, (now - sinceMs) / (30 * 86_400_000)) * 3);
  const scale = (t: UsageTotals): UsageTotals => totals(
    Math.round(t.inputTokens * span), Math.round(t.outputTokens * span), Math.round(t.cacheReadTokens * span),
    Math.round(t.cacheWriteTokens * span), t.costUsd * span, Math.max(1, Math.round(t.turns * span)),
  );
  const rows = Object.values(usageByWs).map((u) => {
    const w = workspaces.find((x) => x.id === u.workspaceId)!;
    return { workspaceId: w.id, name: w.name, agent: w.agent, total: scale(u.total), contextTokens: u.contextTokens, contextWindow: u.contextWindow };
  });
  const sum = (list: UsageTotals[]) => list.reduce((a, t) => totals(
    a.inputTokens + t.inputTokens, a.outputTokens + t.outputTokens, a.cacheReadTokens + t.cacheReadTokens,
    a.cacheWriteTokens + t.cacheWriteTokens, a.costUsd + t.costUsd, a.turns + t.turns,
  ), totals(0, 0, 0, 0, 0, 0));
  const agents = (["claude", "codex"] as const).map((agent) => ({ agent, total: sum(rows.filter((r) => r.agent === agent).map((r) => r.total)) }));
  const shape = [0.2, 0.5, 0.9, 0.3, 0, 0, 0.6, 1, 0.7, 0.4, 0.85, 0.5, 0.35, 0.8];
  const grand = sumTokens(sum(Object.values(usageByWs).map((u) => u.total)));
  const byDay = shape.map((f, i) => {
    const d = new Date(now - (13 - i) * 86_400_000);
    return { day: d.toISOString().slice(0, 10), tokens: Math.round((grand / 7) * f), costUsd: Math.round(f * 20) / 10 };
  });
  return { totals: sum(rows.map((r) => r.total)), byWorkspace: rows.sort((a, b) => sumTokens(b.total) - sumTokens(a.total)), byAgent: agents, byDay };
}

function setLaunchStatus(id: string, status: Workspace["status"]) {
  const w = workspaces.find((x) => x.id === id);
  if (w) { w.status = status; void emit("workspace", { ...w }); }
}

/** A short fake setup log for a new workspace, so the mock shows the chat's setup row. */
function mockSetup(workspaceId: string) {
  const lines = ["$ bun install", "Resolving dependencies", "Installed 412 packages in 1.8s", "Copied .env.local"];
  const send = (status: string, line?: string) => void emit("workspace-setup", { workspaceId, status, ...(line ? { line } : {}) });
  setTimeout(() => send("running"), 50);
  lines.forEach((l, i) => setTimeout(() => send("running", l), 300 + i * 500));
  setTimeout(() => send("done"), 300 + lines.length * 500);
}
const pairHistory = new Map<string, StoredEvent[]>();
const mockCheckTurns = new Map<string, boolean>();
const mockCheckPending = new Set<string>();
const latestPlans = new Map<string, Extract<AgentEvent, { type: "plan" }> | null>();
const planTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
const mockPlan = (done: number): Extract<AgentEvent, { type: "plan" }> => ({
  type: "plan", explanation: "Working through the requested change.",
  items: ["Inspect the code", "Make the change", "Check the result", "Summarize the work"].map((text, i) => ({
    text, status: i < done ? "done" : i === done ? "inProgress" : "pending",
  })),
});

function emitAgentEvent(workspaceId: string, event: AgentEvent) {
  if (event.type === "turnStarted" || event.type === "sessionReset" || event.type === "turnCompleted" || event.type === "exited") {
    for (const timer of planTimers.get(workspaceId) ?? []) clearTimeout(timer);
    planTimers.delete(workspaceId);
  }
  if (event.type === "turnStarted" || event.type === "sessionReset") latestPlans.set(workspaceId, null);
  if (event.type === "plan") latestPlans.set(workspaceId, event);
  if (event.type === "turnCompleted" && !event.isError && !event.interrupted && latestPlans.get(workspaceId)) emitAgentEvent(workspaceId, mockPlan(4));
  const eventSeq = ++seq;
  if (["turnStarted", "sessionReset", "pairNotes"].includes(event.type)) pairHistory.set(workspaceId, [...(pairHistory.get(workspaceId) ?? []), { seq: eventSeq, ts: Date.now(), event }]);
  void emit("agent-event", { workspaceId, seq: eventSeq, ts: Date.now(), event });
  if (event.type === "turnCompleted" && (settings.pairWorkspaces[workspaceId] ?? settings.pairDefault) && settings.modelPairReview !== "off" && settings.pairMaxPerTurn > 0) {
    emitAgentEvent(workspaceId, { type: "pairNotes", notes: [
      { path: "src/lib/slug.ts", line: 3, severity: "warn", text: "slugify returns an empty string for names with no letters; callers need a fallback." },
      { path: "src/lib/slug.ts", line: 3, severity: "info", text: "Trim before matching so a leading space does not become a hyphen." },
    ] });
  }
  if (event.type === "turnCompleted" && settings.previewScreenshots !== "off" && workspaceRuns[workspaceId]?.status === "running") {
    const path = `mock-preview-${workspaceId}.svg`;
    mockImages.set(path, "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="white"/><text x="40" y="80" font-size="28">Mock app preview</text></svg>'));
    const turnSeq = eventSeq;
    const target = mockPreviewTargets[workspaceId] ?? { path: "/", width: 1280 };
    setTimeout(() => emitAgentEvent(workspaceId, { type: "preview", turnSeq, image: { path, mediaType: "image/svg+xml" }, url: `http://localhost:${workspaceRuns[workspaceId]?.port}${target.path}`, width: target.width }), settings.previewSettleMs);
  }
  if (event.type === "turnCompleted" && mockCheckPending.delete(workspaceId) && !event.isError && !event.interrupted && !mockGoals.some(g => g.workspaceId === workspaceId && g.status === "running") && settings.turnChecks !== "off") {
    const failed = !mockCheckTurns.get(workspaceId);
    mockCheckTurns.set(workspaceId, failed);
    setTimeout(() => emitAgentEvent(workspaceId, { type: "checks", status: failed ? "failed" : "passed", command: "npm test", tail: failed ? "Example test failed: expected true, received false" : null, attempt: 0, max: settings.turnCheckRetries, durationMs: 12000 }), 0);
  }
  if (event.type === "turnStarted") {
    emitAgentEvent(workspaceId, mockPlan(0));
    planTimers.set(workspaceId, [1, 2, 3].map((done) => setTimeout(() => emitAgentEvent(workspaceId, mockPlan(done)), done * 150)));
  }
}

/** Compaction drops the context to a summary; the mock reports it as a quick turn. */
function mockCompact(id: string) {
  emitAgentEvent(id, { type: "userMessage", text: "/compact" });
  emitAgentEvent(id, { type: "turnStarted" });
  setTimeout(() => {
    const u = usageByWs[id];
    emitAgentEvent(id, {
      type: "usage", inputTokens: 12, outputTokens: 1800, cacheReadTokens: 160_000, cacheWriteTokens: 3_000,
      contextTokens: 9_000, contextWindow: u?.contextWindow ?? 200_000, costUsd: u?.total.costUsd ? 0.09 : null, model: u?.model ?? "claude-opus-4",
    });
    emitAgentEvent(id, { type: "turnCompleted", durationMs: 9000, costUsd: u?.total.costUsd ? 0.09 : null, isError: false, error: null });
    if (u) {
      u.contextTokens = 9_000;
      u.total = totals(u.total.inputTokens + 12, u.total.outputTokens + 1800, u.total.cacheReadTokens + 160_000, u.total.cacheWriteTokens + 3_000, u.total.costUsd + 0.09, u.total.turns + 1);
      u.session = u.total;
    }
  }, 900);
}

let remoteDevices: RemoteDevice[] = [
  { id: "dev-1", name: "Alex's iPhone", publicKey: "mock", pushToken: "ExponentPushToken[mock]", pairedAt: Date.now() - 3 * 86_400_000, lastSeenAt: Date.now() - 4 * 60_000 },
  { id: "dev-2", name: "Old iPad", publicKey: "mock2", pushToken: null, pairedAt: Date.now() - 40 * 86_400_000, lastSeenAt: Date.now() - 9 * 86_400_000,
    pushError: { at: Date.now() - 2 * 3_600_000, message: "This phone no longer accepts notifications. Open Orbit on the phone and turn notifications on again." } },
];

/** A fake, non-scannable QR-like grid so the pairing panel has something to show in the mock. */
function mockQr(): string {
  const n = 25;
  let cells = "";
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const finder = (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
      const on = finder ? x % 6 === 0 || y % 6 === 0 || ((x % 7) > 1 && (x % 7) < 5 && (y % 7) > 1 && (y % 7) < 5) : ((x * 7 + y * 13 + x * y) % 5 < 2);
      if (on) cells += `<rect x="${x + 2}" y="${y + 2}" width="1" height="1"/>`;
    }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${cells}</g></svg>`;
}

// `?updates=ready|found|error` mocks a build with an update key; without it there is none.
function mockUpdates(): string | null {
  return typeof location === "undefined" ? null : new URLSearchParams(location.search).get("updates");
}

function mockUpdateStatus(checked: boolean): UpdateStatus {
  const mode = mockUpdates();
  const available = mode === "ready" || mode === "found" || mode === "error";
  const found = mode === "found" && checked
    ? { version: "9.0.0", notes: "- Faster startup\n- <b>Notes are shown as plain text</b>", date: "2026-12-20T12:00:00Z" }
    : null;
  return {
    currentVersion: "0.4.0",
    available,
    enabled: settings.updateChecks,
    found: available && settings.updateChecks ? found : null,
    releasesUrl: "https://github.com/SGranquist13/orbit/releases",
  };
}

let settings: Settings = {
  allowAutomationFullAccess: false,
  accessPending: typeof location !== 'undefined' && new URLSearchParams(location.search).has('firstRun'),
  branchPrefix: "you/",
  defaultAgent: "claude",
  agentPrefs: {},
  defaultModelClaude: "",
  defaultModelCodex: "",
  defaultEffortClaude: "",
  defaultEffortCodex: "",
  defaultProfile: "",
  notifications: true,
  notifyOnlyUnfocused: true,
  updateChecks: ["ready", "found", "error"].includes(mockUpdates() ?? ""),
  claudePermissionMode: "bypassPermissions",
  codexSandbox: "danger-full-access",
  approvalsMode: "rules",
  approvalRules: [{ kind: "gitForce", pattern: "", action: "ask" }, { kind: "outsideWorktree", pattern: "", action: "ask" }, { kind: "command", pattern: String.raw`\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b`, action: "ask" }],
  approvalTimeoutMinutes: 0,
  extraModelsClaude: [],
  extraModelsCodex: [],
  mergeMethod: "squash",
  deleteBranchOnMerge: false,
  autoAddressComments: "suggest",
  aiSuggestions: true,
  suggestionModel: "haiku",
  previewReloadOnTurn: true,
  previewScreenshots: "changed",
  previewSettleMs: 1500,
  saveCommits: true,
  squashWip: true,
  commitMessages: "prompt",
  checksMode: "block",
  turnChecks: "off",
  turnCheckRetries: 2,
  checkTimeoutMinutes: 10,
  setupTimeoutMinutes: 10,
  installBeforeChecks: true,
  syncMode: "auto",
  reviewOnShip: "off",
  reviewModel: "sonnet",
  reviewMaxFindings: 8,
  simplifyModel: "sonnet",
  simplifyMaxCandidates: 12,
  simplifyLowRiskButton: true,
  editorFontSize: 13,
  editorTabSize: 2,
  keybindings: {},
  editorWordWrap: false,
  editorAutosave: "off",
  editorFollowAgent: true,
  editorLiveTyping: "stream",
  terminalShell: "",
  editorCommand: null,
  reviewDiffLayout: "unified",
  reviewContextLines: 3,
  reviewWrapLines: false,
  reviewQueueSources: ["requested", "mine"],
  reviewMarkViewedOnNext: false,
  reviewHideWhitespace: false,
  syncIntervalMinutes: 10,
  staleDays: 3,
  staleBehind: 20,
  archiveOnMerge: true,
  deleteLocalBranch: true,
  localProvider: "ollama",
  localUrl: "",
  localApiKey: "",
  localApiKeySet: false,
  localTimeoutSecs: 60,
  localDefaultModel: "",
  modelSuggestions: "default",
  modelWorkspaceName: "off",
  modelImprovePrompt: "default",
  modelCommitMessage: "default",
  modelRoutineSummary: "default",
  modelPrDescription: "default",
  modelTurnReport: "default",
  modelOrchestratePlan: "default",
  orchestratorAgents: "both",
  orchestratorLimitShare: 85,
  orchestratorClaudeModel: "sonnet",
  orchestratorCodexModel: "gpt-6.1-sol",
  orchestratorPartTurns: 8,
  orchestratorCrossReview: true,
  orchestratorReviewRounds: 1,
  orchestratorReviewClaudeModel: "sonnet",
  orchestratorReviewCodexModel: "gpt-6.1-terra",
  orchestratorFallback: true,
  handoffBrief: true,
  handoffSuggestAt: 80,
  modelHandoffBrief: "default",
  memoryEnabled: true,
  memorySuggest: "suggest",
  modelMemorySuggest: "default",
  modelPostmortem: "default",
  modelDigest: "off",
  weeklyDigest: false,
  weeklyDigestDay: 1,
  weeklyDigestTime: "09:00",
  mcpServer: false,
  mcpServerPort: 4399,
  modelGoalJudge: "default",
  modelStackPlan: "default",
  modelReleaseNotes: "off",
  stackSuggestLines: 400,
  modelPairReview: "default",
  pairDefault: false,
  pairMaxPerTurn: 4,
  pairWorkspaces: { w1: true },
  testGlobs: ["**/*test*", "**/*spec*", "**/tests/**", "**/__tests__/**", "**/test/**"],
  goalDefaultTurns: 20,
  goalDefaultMinutes: 120,
  modelVoiceTidy: "off",
  voiceModel: "base.en",
  voiceDevice: "",
  voiceAutoSend: false,
  voiceSilenceMs: 1500,
  voiceTtsEngine: "kokoro",
  voiceKokoroVoice: "af_heart",
  voiceBargeIn: true,
  voiceMinSpeechMs: 400,
  voiceReadAloud: "handsfree",
  voiceTtsVoice: "",
  voiceTtsRate: 1,
  localAgents: false,
  remoteEnabled: false,
  remotePort: 47821,
  remotePush: true,
  linearDefaultTeam: "",
  linearRepoMap: { eng: "relay", mkt: "relay" },
  linearReportBack: true,
  linearAutoComplete: false,
  slackEnabled: true,
  slackChannels: ["C0ORBIT", "dm"],
  slackUsers: [],
  routineConcurrency: 2,
  attentionLimit: 5,
  backlogAutoStart: false,
  backlogIdleMinutes: 20,
  backlogConcurrency: 1,
};
const MOCK_LOCAL_MODELS = [
  { name: "llama3.2:3b", sizeBytes: 2_019_393_189, family: "llama", parameterSize: "3.2B", quantization: "Q4_K_M" },
  { name: "qwen2.5-coder:7b", sizeBytes: 4_683_087_332, family: "qwen2", parameterSize: "7.6B", quantization: "Q4_K_M" },
  { name: "gpt-oss:20b", sizeBytes: 13_780_173_839, family: "gptoss", parameterSize: "20.9B", quantization: "MXFP4" },
];
const memoryNotes: Record<string, string> = {
  user: "- Prefer concise reports with test results.\n",
  "repo:r1": "## Relay conventions\n- Run bun test and bun run typecheck before pushing.\n- Validate onboarding fields before calling createOrganization; punctuation-only names need a generated slug.\n- Stripe webhook handlers must deduplicate on event.id before applying billing changes.\n- Database backfills must be resumable and process at most 5,000 rows per batch.\n",
};
const memoryProposals: MemoryProposal[] = [
  { id: "memory-1", scope: "repo", repoId: "r1", workspaceId: "w2", text: "A duplicate Stripe event must return HTTP 200 without sending a second invoice email.", reason: "Confirmed by the duplicate-delivery regression test while implementing billing webhooks.", status: "pending", createdAt: now - 60_000, decidedAt: null },
];
const memoryKey = (scope: string, repoId?: string) => {
  if (scope === "user") return "user";
  if (scope === "repo" && repoId && /^[a-zA-Z0-9_-]+$/.test(repoId)) return `repo:${repoId}`;
  throw "invalid memory scope or repoId";
};
const normalizeMemory = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const ENUMS: Record<string, string[]> = {
  localProvider: ["ollama", "openai"],
  claudePermissionMode: ["bypassPermissions", "acceptEdits"],
  codexSandbox: ["danger-full-access", "workspace-write"],
  approvalsMode: ["off", "rules"],
  mergeMethod: ["squash", "merge", "rebase"],
  suggestionModel: ["haiku", "sonnet"],
  defaultAgent: AGENT_KINDS,
  checksMode: ["off", "warn", "block"],
  turnChecks: ["off", "report", "fix"],
  orchestratorAgents: ["both", "claude", "codex"],
  commitMessages: ["prompt", "model"],
  syncMode: ["off", "suggest", "auto"],
  memorySuggest: ["off", "suggest", "auto"],
  reviewOnShip: ["off", "draft", "post"],
  reviewModel: ["haiku", "sonnet", "opus"],
  simplifyModel: ["haiku", "sonnet", "opus"],
};
const checkOverrides: Record<string, string | null> = {};
let pins = ["shipkit:ship", "shipkit:fix-ci", "shipkit:address-comments", "shipkit:rebase"];
const environment: EnvironmentInfo = {
  claude: { path: "C:\\Users\\you\\AppData\\Roaming\\npm\\claude.cmd", version: "2.1.4", ok: true },
  codex: { path: "C:\\Users\\maya\\AppData\\Roaming\\npm\\codex.cmd", version: "0.160.0", loggedIn: true },
  gh: { path: "C:\\Program Files\\GitHub CLI\\gh.exe", version: "2.62.0", user: "you", scopes: ["gist", "read:org", "repo"] },
  git: { path: "C:\\Program Files\\Git\\cmd\\git.exe", version: "2.47.1.windows.1" },
  orbitHome: "C:\\Users\\you\\.orbit",
  dbSizeBytes: 1_482_752,
  worktreeCount: 8,
};
// The change record's three looks: w2 is finished, w5 has nothing yet, every other chat has gaps.
function mockChangeRecord(id: string): ChangeRecord {
  const chat = workspaces.find((w) => w.id === id)?.name ?? "chat";
  const row = (key: ChangeRecord["rows"][number]["key"], state: ChangeRecord["rows"][number]["state"], text: string) => ({ key, state, text });
  const record = (rows: ChangeRecord["rows"], open: string[], empty = false): ChangeRecord =>
    ({ chat, rows, open, empty, prText: `## Change record\n\n${rows.map((r) => `- ${r.text}`).join("\n")}\n` });
  if (id === "w5") return record([], [], true);
  if (id === "w2") return record([
    row("plan", "check", "A plan was approved on 2026-12-29 20:10 UTC."),
    row("tested", "check", "2 commands run by Orbit passed on the current change."),
    row("reviewed", "check", "Reviewed on the current change by a different agent."),
    row("decisions", "check", "2 requests: 1 allowed, 1 refused."),
    row("approved", "none", "No approval by another person is recorded."),
  ], ["Orbit has no record of another person approving it."]);
  return record([
    row("plan", "none", "No approved plan is recorded."),
    row("tested", "bad", "1 command failed the last time Orbit ran it."),
    row("reviewed", "none", "The change moved after it was reviewed."),
    row("decisions", "none", "No approval requests are recorded."),
    row("approved", "none", "No approval by another person is recorded."),
  ], [
    "“bun run test auth” failed the last time Orbit ran it.",
    "No test Orbit ran covers the current change.",
    "No review Orbit ran covers the current change.",
    "There are uncommitted changes.",
    "No approved plan is recorded.",
    "The agent had full access, so its commands were not held for approval.",
    "Orbit has no record of another person approving it.",
    "Reported by the agent, not checked by Orbit: 1 test command.",
  ]);
}

const archived: Workspace[] = [
  { ...ws("a1", "r1", "Add CSV export", "claude", "done"), branch: "you/add-csv-export-1a2b", updatedAt: now - 3 * 86_400_000 },
  { ...ws("a2", "r1", "Fix footer links", "codex", "idle"), branch: "you/fix-footer-links-9c4d", updatedAt: now - 9 * 86_400_000 },
];
let cleanup: CleanupCandidate[] = [
  { workspaceId: "w3", name: "Refactor auth flow", branch: "you/refactor-auth-flow", reason: "PR #801 merged" },
];

// ---- routines: a recurring triage, a nightly check that found nothing, a failing weekly one, a finished one-off
const hr = 3_600_000;
const day = 24 * hr;
const atToday = (h: number, m = 0) => {
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
const nextAt = (r: Routine) => previewTimes(r.schedule, 1)[0] ?? null;
const rt = (id: string, repoId: string, name: string, schedule: Routine["schedule"], text: string, p: Partial<Routine> = {}): Routine => {
  const r: Routine = {
    id, repoId, name, schedule, action: { kind: "prompt", text }, agent: "claude", model: null, profile: null, mode: "fresh",
    standingWorkspaceId: null, enabled: true, createdAt: now - 20 * day, lastRunAt: null, nextRunAt: null, lastStatus: null, ...p,
  };
  r.nextRunAt = r.enabled ? nextAt(r) : null;
  return r;
};
let routines: Routine[] = [
  rt("rt1", "r1", "Triage new issues", { kind: "weekdays", time: "09:00" }, "Look at the GitHub issues opened since yesterday, label them, and flag duplicates. Don't change code.", {
    lastRunAt: atToday(9), lastStatus: "done",
  }),
  rt("rt2", "r1", "Nightly checks", { kind: "daily", time: "02:00" }, "Run the project's checks and fix anything failing. Open a draft PR if something changed.", {
    lastRunAt: atToday(2), lastStatus: "quiet",
  }),
  rt("rt3", "r1", "Friday dependency check", { kind: "weekly", weekday: 5, time: "16:00" }, "/team:build-fix", {
    action: { kind: "skill", skillId: "team:build-fix", args: "" }, lastRunAt: now - 3 * day, lastStatus: "error",
  }),
  rt("rt4", "r1", "Ship the hero update", { kind: "once", at: new Date(now - day).toISOString().slice(0, 16) }, "Finish the homepage hero and open a draft PR.", {
    enabled: false, mode: "standing", standingWorkspaceId: "w4", lastRunAt: now - day, lastStatus: "done",
  }),
  rt("rt5", "r1", "Weekly simplify", { kind: "weekly", weekday: 5, time: "16:00" }, "", {
    action: { kind: "simplify" }, lastRunAt: now - 6 * day, lastStatus: "done",
  }),
  rt("rt6", "r1", "Dependency bump check", { kind: "weekly", weekday: 1, time: "08:00" }, "Check for outdated dependencies and open a draft PR with the safe bumps. Note anything risky in the PR description.", {
    model: "sonnet", lastRunAt: now - 2 * day, lastStatus: "done",
  }),
];
const run = (id: string, routineId: string, ageMin: number, status: RoutineRun["status"], summary: string | null, workspaceId: string | null = null): RoutineRun => ({
  id, routineId, workspaceId, startedAt: now - ageMin * min, finishedAt: status === "running" ? null : now - ageMin * min + 4 * min, status, summary,
});
let routineRuns: RoutineRun[] = [
  run("ru1", "rt1", 60, "done", "Labelled 4 new issues (2 bug, 1 feature, 1 docs). #405 (invite links expire early) is a p1 and needs a human; the rest can wait.", "w2"),
  run("ru2", "rt1", 60 + 24 * 60, "quiet", "No new issues since yesterday."),
  run("ru3", "rt1", 60 + 48 * 60, "done", "Triaged 7 issues; #391 and #377 look like quick wins.", "w3"),
  run("ru4", "rt2", 9 * 60, "quiet", "All checks pass; nothing to fix."),
  run("ru5", "rt2", 33 * 60, "skipped", "The previous run was still going"),
  run("ru6", "rt3", 3 * 24 * 60, "error", "Build failed: cannot resolve ./hero.png", "w4"),
  run("ru7", "rt4", 24 * 60, "done", "Hero updated; opened draft PR #826.", "w4"),
  run("ru8", "rt5", 6 * 24 * 60, "done", "Simplified 3 spots in the slug and session code and opened draft PR #824. One candidate was skipped because the checks failed.", "w2"),
  run("ru9", "rt5", 13 * 24 * 60, "quiet", "Looked at 4 files changed in the last 7 days and found 2 candidates (0 low-risk)."),
  run("ru10", "rt6", 2 * 24 * 60, "done", "Bumped 5 dev dependencies; 2 majors left for you. Draft PR #821.", "w6"),
];

function saveMockRoutine(input: RoutineInput): Routine {
  if (input.action.kind === "prompt" && !input.action.text.trim()) throw "write the message to send";
  const first = input.action.kind === "prompt" ? input.action.text.trim().split("\n")[0] : input.action.kind === "simplify" ? "Simplify recent changes" : `/${input.action.skillId}`;
  const name = input.name.trim() || (first.length > 48 ? `${first.slice(0, 47)}…` : first) || "Routine";
  const times = previewTimes(input.schedule, 1);
  if (input.enabled && !times.length) throw input.schedule.kind === "once" ? "that time has already passed" : "this schedule never fires";
  const existing = routines.find((r) => r.id === input.id);
  const r: Routine = {
    id: existing?.id ?? `rt${routines.length + 1}-${Date.now() % 10000}`,
    repoId: input.repoId, name, schedule: input.schedule, action: input.action, agent: input.agent, model: input.model ?? null,
    profile: input.profile ?? null, mode: input.mode, standingWorkspaceId: input.standingWorkspaceId ?? existing?.standingWorkspaceId ?? null,
    enabled: input.enabled, createdAt: existing?.createdAt ?? Date.now(), lastRunAt: existing?.lastRunAt ?? null,
    nextRunAt: input.enabled ? (times[0] ?? null) : null, lastStatus: existing?.lastStatus ?? null,
  };
  routines = existing ? routines.map((x) => (x.id === r.id ? r : x)) : [...routines, r];
  return r;
}

/** A manual run: appears as running, then finishes with a summary a couple of seconds later. */
function mockRunNow(id: string): RoutineRun {
  const r = routines.find((x) => x.id === id)!;
  const started: RoutineRun = { id: `ru-${Date.now()}`, routineId: id, workspaceId: null, startedAt: Date.now(), finishedAt: null, status: "running", summary: null };
  routineRuns.unshift(started);
  r.lastStatus = "running";
  r.lastRunAt = started.startedAt;
  setTimeout(() => {
    started.status = "done";
    started.finishedAt = Date.now();
    started.summary = "Finished. Nothing needed changing.";
    r.lastStatus = "done";
    void emit("routines-changed");
  }, 2000);
  return { ...started };
}

// ---- Approvals (mirrors src-tauri/src/approvals.rs): the migration waits for a safe force push ----

const MOCK_DEFAULT_APPROVAL_RULES: ApprovalRule[] = [
  { kind: "gitForce", pattern: "", action: "ask" },
  { kind: "outsideWorktree", pattern: "", action: "ask" },
  { kind: "command", pattern: String.raw`\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b`, action: "ask" },
];
let mockApprovals: Approval[] = [{
  id: "ap1", workspaceId: "w5", agent: "claude", kind: "command", summary: "git push --force-with-lease origin you/migrate-billing-schema",
  detail: { tool: "Bash", why: "Rewrites the migration branch after rebasing onto the webhook schema. Confirm that nobody else has pushed to this branch.", suggestedPattern: String.raw`^git push --force-with-lease\s+origin\s+you/migrate-billing-schema$` },
  rule: "gitForce", status: "pending", note: null, createdAt: now - 60_000, decidedAt: null,
}];

function mockApprovalDecide(id: string, decision: ApprovalDecision, note?: string, pattern?: string) {
  const row = mockApprovals.find((a) => a.id === id);
  if (!row) throw `approval ${id} not found`;
  if (row.status !== "pending") throw "This approval was already answered";
  if (!["allow", "deny", "always"].includes(decision)) throw `invalid decision "${decision}" (expected allow, deny or always)`;
  if (decision === "always") {
    const p = (pattern ?? "").trim() || row.detail.suggestedPattern || "";
    if (!p) throw "a command rule needs a pattern";
    if (row.kind === "command") {
      try { new RegExp(p, "i"); } catch { throw `invalid command pattern "${p}"`; }
    }
    settings = { ...settings, approvalRules: [...settings.approvalRules, { kind: row.kind === "write" ? "path" : "command", pattern: p, action: "allow" }] };
  }
  row.status = decision === "deny" ? "denied" : "allowed";
  row.note = decision === "deny" ? (note?.trim() || null) : null;
  row.decidedAt = Date.now();
  void emit("approval-resolved", { ...row });
  // The paused agent carries on (or is told no) after the answer.
  const ws = workspaces.find((w) => w.id === row.workspaceId);
  if (!ws) return;
  setTimeout(() => emitAgentEvent(ws.id, { type: "message", text: decision === "deny" ? `Understood, I will not do that. ${row.note ?? ""}`.trim() : `Done. \`${row.summary}\` finished without errors. This is a mock reply.` }), 1500);
  setTimeout(() => { setLaunchStatus(ws.id, "done"); emitAgentEvent(ws.id, { type: "turnCompleted", durationMs: 9000, costUsd: 0.04, isError: false, error: null }); }, 1900);
}

// ---- Templates and backlog (mirrors src-tauri/src/backlog.rs) ----

let mockTemplates: Template[] = [
  { id: "tp1", name: "Fix a bug ({{what}})", body: "Fix this bug: {{what}}\n\nFind the root cause first, add a test that fails without the fix, then make the smallest change that fixes it.", agent: null, model: null, profile: null, runAsGoal: false, goalChecks: [], createdAt: now - 3000, updatedAt: now - 3000 },
  { id: "tp2", name: "Upgrade {{dependency}} to {{version:latest}}", body: "Upgrade {{dependency}} to {{version:latest}}. Read its changelog for breaking changes, update the code that needs it, and run the checks.", agent: "codex", model: null, profile: null, runAsGoal: true, goalChecks: ["bun run typecheck", "bun test"], createdAt: now - 2000, updatedAt: now - 2000 },
];
const bl = (id: string, text: string, priority: number, status: BacklogItem["status"] = "queued", extra: Partial<BacklogItem> = {}): BacklogItem => ({
  id, repoId: "r1", text, templateId: null, values: {}, agent: null, model: null, runAsGoal: false, priority, status, workspaceId: null, createdAt: now - 100_000 + priority, startedAt: null, ...extra,
});
let mockBacklog: BacklogItem[] = [
  bl("bl1", "Keep the archived filter when searching inbox conversations; add a regression test", 0, "queued", { templateId: "tp1", values: { what: "Search drops the archived conversation filter" } }),
  bl("bl2", "Upgrade Stripe SDK to 18.5.0 and verify webhook signature compatibility", 1, "queued", { templateId: "tp2", values: { dependency: "stripe", version: "18.5.0" }, agent: "codex", runAsGoal: true }),
  bl("bl3", "Paginate the member picker for accounts with more than 200 members", 2),
];

function mockBacklogAdd(input: BacklogInput): BacklogItem {
  const tpl = input.templateId ? mockTemplates.find((t) => t.id === input.templateId) : undefined;
  if (input.templateId && !tpl) throw "template not found";
  const text = (tpl ? fillTemplate(tpl.body, input.values ?? {}) : input.text ?? "").trim();
  if (!text) throw "A backlog item needs some text (up to 12000 characters)";
  const priority = Math.max(-1, ...mockBacklog.filter((i) => i.status === "queued").map((i) => i.priority)) + 1;
  const item = bl(`bl-${Date.now()}`, text, priority, "queued", {
    repoId: input.repoId, templateId: tpl?.id ?? null, values: input.values ?? {},
    agent: input.agent || tpl?.agent || null, model: input.model || tpl?.model || null,
    runAsGoal: input.runAsGoal ?? tpl?.runAsGoal ?? false, createdAt: Date.now(),
  });
  mockBacklog.push(item);
  void emit("backlog-changed");
  return { ...item };
}

// ---- Simplify (mirrors src-tauri/src/simplify.rs closely enough to show the whole flow) ----

const simplifyStates: Record<string, SimplifyState> = {};
const mockSimplifyCancelled = new Set<string>();
const mockSimplifyFinding = new Set<string>();

function mockSimplify(workspaceId: string): SimplifyState {
  return (simplifyStates[workspaceId] ??= {
    workspaceId, phase: "idle", candidates: [], rows: [], error: null, scopeFiles: 0, scopeNote: null, checkCommand: null, cancelled: false,
  });
}

function setMockSimplify(st: SimplifyState) {
  simplifyStates[st.workspaceId] = st;
  void emit("simplify", st);
}

const mockCandidates: SimplifyCandidate[] = [
  { id: "c1", file: "src/auth/session.ts", startLine: 42, endLine: 88, signal: "nesting", title: "Flatten refreshSession with early returns", risk: "low",
    rationale: "Five levels of nested ifs hide the one path that matters; the error cases sit at the bottom, far from the checks that cause them.",
    proposedChange: "Invert each condition into a guard clause that returns (or throws) early, keeping the same checks in the same order." },
  { id: "c2", file: "src/lib/slug.ts", startLine: 10, endLine: 31, signal: "duplication", title: "Share one trimDashes helper", risk: "low",
    rationale: "slugify and branchName both strip leading and trailing dashes with the same three-line loop.",
    proposedChange: "Extract trimDashes(s) in slug.ts and call it from both; no change to their outputs." },
  { id: "c3", file: "src/components/Sidebar.tsx", startLine: 120, endLine: 141, signal: "nestedTernary", title: "Replace nested ternary in statusLabel", risk: "medium",
    rationale: "A three-way nested ternary picks the label, and a fourth case was bolted on last week.",
    proposedChange: "Use a lookup object keyed by status, keeping the existing fallback label." },
  { id: "c4", file: "src/lib/api.ts", startLine: 5, endLine: 19, signal: "needlessWrapper", title: "Drop the fetchJson wrapper around fetch", risk: "medium",
    rationale: "fetchJson only forwards its arguments and parses JSON; both callers could use the shared client directly.",
    proposedChange: "Inline the two call sites and delete the wrapper, preserving their error handling." },
  { id: "c5", file: "src/stores/app.ts", startLine: 300, endLine: 352, signal: "booleanFlags", title: "Split select(id, quiet) into two functions", risk: "high",
    rationale: "The quiet flag switches off half the body; callers pass literals.",
    proposedChange: "Create selectQuietly() for the quiet path and have select() call shared helpers." },
];

function mockSimplifyFind(workspaceId: string): SimplifyState {
  const finding: SimplifyState = { ...mockSimplify(workspaceId), phase: "finding", candidates: [], rows: [], error: null, cancelled: false };
  setMockSimplify(finding);
  mockSimplifyFinding.add(workspaceId);
  setTimeout(() => {
    if (!mockSimplifyFinding.delete(workspaceId) || mockSimplify(workspaceId).phase !== "finding") return;
    // The second workspace in the mock has nothing to simplify, so that state can be seen too.
    const empty = workspaceId === "w2";
    const candidates = empty ? [] : mockCandidates;
    setMockSimplify({
      ...mockSimplify(workspaceId),
      phase: "ready",
      candidates,
      rows: candidates.map((c) => ({ candidateId: c.id, status: "queued", detail: null, commit: null, linesRemoved: 0, unchecked: false })),
      scopeFiles: empty ? 2 : 7,
      scopeNote: null,
      checkCommand: "bun run typecheck",
    });
  }, 2200);
  return finding;
}

function mockSimplifyApply(workspaceId: string, ids: string[]): SimplifyState {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const start: SimplifyState = { ...mockSimplify(workspaceId), phase: "applying", cancelled: false };
  mockSimplifyCancelled.delete(workspaceId);
  const ordered = start.candidates.filter((c) => ids.includes(c.id)).map((c) => c.id);
  start.rows = start.rows.map((r) => (ordered.includes(r.candidateId) ? { ...r, status: "queued", detail: null, commit: null, linesRemoved: 0, unchecked: false } : r));
  setMockSimplify(start);
  void (async () => {
    const patch = (cid: string, p: Partial<SimplifyRow>) => {
      const cur = mockSimplify(workspaceId);
      setMockSimplify({ ...cur, rows: cur.rows.map((r) => (r.candidateId === cid ? { ...r, ...p } : r)) });
    };
    let n = 0;
    for (const cid of ordered) {
      const title = mockSimplify(workspaceId).candidates.find((c) => c.id === cid)!.title;
      if (mockSimplifyCancelled.delete(workspaceId)) {
        patch(cid, { status: "skipped", detail: "cancelled" });
        setMockSimplify({ ...mockSimplify(workspaceId), cancelled: true });
        continue;
      }
      patch(cid, { status: "editing" });
      emitAgentEvent(workspaceId, { type: "userMessage", text: `Simplify: ${title}` });
      emitAgentEvent(workspaceId, { type: "turnStarted" });
      await wait(1100);
      emitAgentEvent(workspaceId, { type: "turnCompleted", durationMs: 1100, costUsd: 0.02, isError: false, error: null });
      patch(cid, { status: "checking" });
      await wait(900);
      n += 1;
      const checked = mockSimplify(workspaceId).checkCommand !== null;
      if (cid === "c3") patch(cid, { status: "skipped", detail: "checks failed\nsrc/components/Sidebar.tsx(131,9): error TS2322: Type 'string | undefined' is not assignable to type 'string'." });
      else if (cid === "c4") patch(cid, { status: "skipped", detail: "touched tests (src/lib/api.test.ts)" });
      else if (cid === "c5") patch(cid, { status: "noop", detail: "the agent made no change" });
      else patch(cid, { status: "applied", commit: (0xa1b2c3 + n * 0x1357).toString(16).padStart(7, "0"), linesRemoved: 6 + n * 3, unchecked: !checked });
    }
    setMockSimplify({ ...mockSimplify(workspaceId), phase: "done" });
  })();
  return start;
}

const rewoundMockEvents = new Map<string, StoredEvent[]>();

function mockTurnPoints(id: string) {
  const rows = rewoundMockEvents.get(id) ?? (LAUNCH ? launchEvents(id, transcript) : transcript);
  let userTextPreview = "";
  let turnIndex = 0;
  return rows.flatMap((r) => {
    if (r.event.type === "userMessage") userTextPreview = r.event.text.replace(/\s+/g, " ").slice(0, 160);
    if (r.event.type !== "turnCompleted") return [];
    return [{ seq: r.seq, turnIndex: ++turnIndex, sha: r.commitSha ?? r.seq.toString(16).padStart(40, "0"), userTextPreview }];
  });
}

// ── Voice (mock): model downloads, canned transcripts. Capture and speech run in the page, not here. ──
const voiceModels: VoiceModel[] = [
  { id: "tiny.en", kind: "stt", sizeBytes: 77_704_715, installed: false },
  { id: "base.en", kind: "stt", sizeBytes: 147_964_211, installed: false },
  { id: "small.en", kind: "stt", sizeBytes: 487_614_201, installed: false },
  { id: "kokoro", kind: "tts", sizeBytes: 102_639_022, installed: false },
];
const MOCK_TRANSCRIPTS = [
  "Add a loading spinner to the sidebar while workspaces load",
  "Um so like fix the flaky test in the routines file",
  "Rename the helper in the lib folder and update its callers",
];
let voiceUtterance = 0;
const voiceSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** voice_transcribe: audio is base64 of f32 samples; under half a second is "not a message" like the real filter. */
async function mockTranscribe(workspaceId: string, audio: string, mode: "dictate" | "handsfree"): Promise<VoiceResult> {
  const model = voiceModels.find((x) => x.id === settings.voiceModel);
  if (!model?.installed) throw `no model: download ${settings.voiceModel} in Settings > Voice`;
  await voiceSleep(600);
  const samples = Math.floor((audio.length * 3) / 4 / 4);
  if (samples < 8000) return { workspaceId, text: "", raw: "Thank you.", dropped: true };
  const raw = MOCK_TRANSCRIPTS[voiceUtterance++ % MOCK_TRANSCRIPTS.length];
  const text = mode === "dictate" && settings.modelVoiceTidy !== "off" ? raw.replace(/^Um so like /, "").replace(/^./, (c) => c.toUpperCase()) : raw;
  return { workspaceId, text, raw, dropped: false };
}
const voiceCancelled = new Set<string>();
async function mockVoiceDownload(id: VoiceModelId) {
  const m = voiceModels.find((x) => x.id === id);
  if (!m) throw `unknown model ${id}`;
  const steps = 30;
  voiceCancelled.delete(id);
  for (let i = 1; i <= steps; i++) {
    await voiceSleep(100);
    if (voiceCancelled.delete(id)) {
      void emit("voice-download", { id, received: 0, total: m.sizeBytes, done: true });
      return;
    }
    if (i === steps) m.installed = true;
    void emit("voice-download", { id, received: Math.round((m.sizeBytes * i) / steps), total: m.sizeBytes, ...(i === steps ? { done: true } : {}) });
  }
}

const mockGoals: Goal[] = [{ testFirst: true, phase: "implement", startSha: "1".repeat(40), redSha: "2".repeat(40), redTail: "Missing organization name reaches slugify", redFiles: ["src/onboarding/submit.test.ts"], testWarningSent: false, id: "goal-demo", workspaceId: "w1", objective: "Prevent onboarding crashes and preserve signup for organization names that need a generated slug.", checks: ["bun test src/onboarding", "bun run typecheck", "bun run test:e2e -- signup.spec.ts"], maxTurns: 12, maxTokens: 180000, maxMinutes: 45, status: "paused", reason: "Review the browser signup check before the next turn", turnsUsed: 9, tokensUsed: 68400, startedAt: now - 18 * 60_000, updatedAt: now, lastCheck: [{ command: "bun test src/onboarding", ok: true, tail: "7 pass, 0 fail" }, { command: "bun run typecheck", ok: true, tail: "No type errors" }, { command: "bun run test:e2e -- signup.spec.ts", ok: false, tail: "Signup > punctuation-only name: expected organization dashboard, received duplicate slug response (409)" }], history: [] }];
function mockGoalChanged(g: Goal) {
  g.updatedAt = Date.now();
  emitAgentEvent(g.workspaceId, { type: "goal", status: g.status, reason: `${g.phase === "test" ? "Writing a failing test" : "Implementing"}${g.reason ? `: ${g.reason}` : ""}`, turn: g.turnsUsed, maxTurns: g.maxTurns });
  void emit("goal-changed", { ...g });
}
const mockGoalTimers = new Map<string, ReturnType<typeof setTimeout>>();
function mockGoalCancel(g: Goal) {
  clearTimeout(mockGoalTimers.get(g.id));
  mockGoalTimers.delete(g.id);
}
function mockGoalRun(g: Goal) {
  mockGoalCancel(g);
  setLaunchStatus(g.workspaceId, "running");
  emitAgentEvent(g.workspaceId, { type: "userMessage", text: `Objective: ${g.objective}`, skill: "orbit:goal" });
  emitAgentEvent(g.workspaceId, { type: "turnStarted" });
  mockGoalTimers.set(g.id, setTimeout(() => {
    mockGoalTimers.delete(g.id);
    if (g.status !== "running") return;
    g.turnsUsed++; g.tokensUsed += 1000;
    const writingTest = g.phase === "test";
    const ok = !writingTest && !g.checks.some(c => /impossible|exit\(1\)/.test(c));
    g.lastCheck = g.checks.map(command => ({ command, ok, tail: ok ? "" : "Acceptance check failed" }));
    g.history.push({ failingHash: ok ? null : 1, tools: [], toolSequence: [], changedFiles: ok, error: false });
    g.history = g.history.slice(-50);
    const budget = g.turnsUsed >= g.maxTurns ? "turns" : g.maxTokens !== null && g.tokensUsed >= g.maxTokens ? "tokens" : g.maxMinutes !== null && Date.now() - g.startedAt >= g.maxMinutes * 60000 ? "minutes" : null;
    if (writingTest) { g.phase = "implement"; g.redSha = "mock-red-sha"; g.redTail = "Acceptance check failed"; g.redFiles = ["test.js"]; }
    g.status = ok ? "done" : budget ? "budget" : g.history.slice(-3).length === 3 && g.history.slice(-3).every(s => s.failingHash !== null) ? "stuck" : "running";
    g.reason = ok ? "Acceptance criteria met" : budget ? `Goal ${budget} budget exhausted` : g.status === "stuck" ? "The same check failed three turns in a row" : null;
    setLaunchStatus(g.workspaceId, "done");
    emitAgentEvent(g.workspaceId, { type: "message", text: ok ? "GOAL: DONE" : "Check failed" });
    emitAgentEvent(g.workspaceId, { type: "turnCompleted", durationMs: 1000, costUsd: 0.001, isError: false, error: null });
    mockGoalChanged(g);
    if (g.status === "running") mockGoalRun(g);
  }, 1000));
}

const recentPrompts = [
  "Fix the failing login test and explain the cause",
  "Write tests for the settings migration",
  "Review my changes for anything risky before I ship",
  "Explain how the session restart works",
];
const mockOrchestrator = createOrchestratorMock(workspaces, () => settings, (id, event) => emitAgentEvent(id, event), (name, payload) => { void emit(name, payload); }, archived, { lead: "w3", tests: "w6" }, new URLSearchParams(location.search).has("pausedSplit"));
for (const w of workspaces.filter(w => w.id.startsWith("orch-mock-"))) {
  summaries.push(sum(w.id, 1, { lastSeq: 18, lastTurnSeq: 18, lastAssistantText: "Session restore and expiry checks are extracted. All 21 auth tests pass; ready for the Codex cross-review." }));
  demoTranscripts.set(w.id, [e({ type: "userMessage", text: "Extract session restore and expiry handling; preserve legacy cookies." }), e({ type: "message", text: "Extracted src/auth/session.ts and kept the legacy cookie adapter. All 21 auth tests pass. Waiting for cross-review before integration." }), e({ type: "turnCompleted", durationMs: 94000, costUsd: 0.24, isError: false, error: null })]);
}

/** Opt-in fixture projects, selectable with the normal project filter at ?control. */
/** Reproducible performance case. Open ?performance, then select the first workspace. */
function seedPerformance() {
  workspaces.length = summaries.length = archived.length = mockGoals.length = 0;
  for (let i = 0; i < 50; i++) {
    const id = "perf-" + i;
    const name = i === 0 ? "Long conversation" : "Workspace " + i;
    const workspace = ws(id, "r1", name, i % 2 ? "codex" : "claude", "done");
    workspace.createdAt = workspace.updatedAt = now - (i + 1) * min;
    workspaces.push(workspace);
    const events: StoredEvent[] = [];
    const turns = i === 0 ? 1250 : 1;
    for (let n = 1; n <= turns; n++) {
      const ts = now - (turns - n + i + 1) * min;
      const add = (event: AgentEvent) => events.push({ seq: events.length + 1, ts, event });
      add({ type: "userMessage", text: "Review the invitation flow in batch " + n + "." });
      add({ type: "turnStarted" });
      add({ type: "message", text: "Reviewed **batch " + n + "**. The invitation tests pass for expired and invalid tokens." });
      add({ type: "turnCompleted", durationMs: 2400, costUsd: null, isError: false, error: null });
    }
    demoTranscripts.set(id, events);
    summaries.push(sum(id, i + 1, { lastSeq: events.length, lastTurnSeq: events.length, lastUserText: name }));
  }
}

/** Browser-only fixtures for the dot matrix view. No production counts or simulated events. */
const dashboardDiffs = new Map<string, { path: string; additions: number; deletions: number; untracked: boolean }[]>();
function seedDashboard(state: string | null) {
  workspaces.length = summaries.length = archived.length = mockGoals.length = 0;
  mockBacklog = [];
  mockApprovals = [];
  repos.push({ id: "api", name: "gateway", path: "C:/code/gateway", baseBranch: "main", trusted: true },
    { id: "web", name: "console", path: "C:/code/console", baseBranch: "main", trusted: true });
  if (state === "empty") return;
  const names = [
    "Publish the billing client", "Backfill missing receipt IDs", "Fix the invitation redirect", "Restore the audit trail",
    "Refactor session storage", "Retry webhook deliveries", "Index the command palette", "Stream usage exports",
    "Improve keyboard navigation", "Guard expired invitations", "Add a CSV export", "Group alerts by project",
  ];
  const notes = [
    "The package is built and the release checks passed.", "The dry run found 14 missing receipt IDs.",
    "The signed-in redirect test failed on Windows.", "Two audit events share the same sequence number.",
    "Migrating the token cache", "Testing retry backoff", "Ranking exact matches", "Writing the export worker",
    "Keyboard focus stays inside the editor.", "Expired invites now lead to the recovery form.",
    "Added a CSV download to Usage.", "Grouped notifications by project.",
  ];
  if (state === "long") {
    const suffix = " for organizations with custom permissions and several hundred archived workspaces";
    for (let i = 0; i < names.length; i++) names[i] += suffix;
    repos[0].name = "relay-organizations-and-billing";
  }
  for (let i = 0; i < names.length; i++) {
    if (state === "single" && i !== 4) continue;
    const id = "dash-" + i;
    const agent = i % 3 === 0 || i === 5 || i === 10 ? "codex" : "claude";
    const repoId = ["r1", "api", "web", "r1", "web", "api"][i % 6];
    const running = i < 2 || (i >= 4 && i < 8);
    const w = ws(id, repoId, names[i], agent, running ? "running" : i < 4 ? "error" : "done");
    const age = [1, 2, 3, 7, 14, 8, 5, 3, 4, 11, 18, 22][i];
    w.createdAt = now - age * min - (i + 1) * 2000;
    w.updatedAt = w.createdAt;
    workspaces.push(w);
    summaries.push(sum(id, running ? i % 3 / 4 : age, {
      lastSeq: 4, lastTurnSeq: running ? 0 : 4, lastUserText: names[i], lastAssistantText: notes[i],
      lastTurnError: w.status === "error" ? notes[i] : null, turnStartedAt: running ? w.createdAt : null,
    }));
    const messages = [e({ type: "userMessage", text: names[i] }), { ...e({ type: "turnStarted" }), ts: w.createdAt }];
    if (running && i >= 4 && state !== "single") {
      const done = [3, 2, 1, 2][i - 4];
      const items = ["Read repository conventions", "Trace the existing flow", "Write the change", "Run targeted tests", "Check the diff"].slice(0, i === 4 || i === 7 ? 5 : 4);
      items[done] = notes[i];
      const plan = { ...mockPlan(done), items: items.map((text, index) => ({
        text, status: index < done ? "done" as const : index === done ? "inProgress" as const : "pending" as const,
      })) };
      latestPlans.set(id, plan);
      messages.push(e(plan));
    } else latestPlans.set(id, null);
    messages.push(e({ type: "message", text: notes[i] }));
    if (!running) messages.push(e({ type: "turnCompleted", isError: i < 4, error: i < 4 ? notes[i] : null, costUsd: null, durationMs: 14300 }));
    demoTranscripts.set(id, messages);
    const [additions, deletions] = [[110, 8], [48, 14], [37, 12], [24, 7], [126, 54], [84, 26],
      [38, 12], [62, 19], [92, 16], [34, 8], [138, 21], [67, 9]][i];
    dashboardDiffs.set(id, [{ path: "src/index.ts", additions, deletions, untracked: false }]);
    if (i < 2) mockApprovals.push({
      id: "permission-" + i, workspaceId: id, agent, kind: "command", rule: "command", status: "pending",
      summary: i === 0 ? "npm publish --access restricted" : "bun run backfill --apply",
      detail: { tool: "Bash", why: notes[i] }, note: null, createdAt: w.createdAt, decidedAt: null,
    });
  }
  if (state === "single") return;
  // One task with two chats, one that waits for another, one that will conflict, and news.
  const chat = (i: number) => workspaces.find((w) => w.id === "dash-" + i)!;
  chat(8).taskId = "dash-4";
  mockTasks.set("dash-4", { id: "dash-4", goal: null, waitsOn: null });
  Object.assign(chat(11), { afterWorkspaceId: "dash-4", afterMode: "merged", queuedPrompt: "Group alerts by project" });
  mockTasks.set("dash-9", { id: "dash-9", goal: null, waitsOn: "dash-5" });
  mockNews.set("dash-10", { workspaceId: "dash-10", finished: 3, failed: 1, lastError: null });
  mockBacklog = [
    "Add pagination to the member picker", "Refresh sandbox credentials", "Cover duplicate webhook deliveries",
    "Audit keyboard shortcuts", "Preserve filters in shared links", "Document the new sync flow",
  ].map((name, i) => bl("dashboard-" + i, name + (state === "long" ? " across all supported devices and operating systems" : ""),
    i, "queued", { repoId: ["api", "r1", "web"][i % 3], agent: i % 2 ? "claude" : "codex", createdAt: now - (26 + i * 8) * min }));
}

function seedManyTasks() {
  const tasks = ["Check invitation expiry", "Rotate refresh tokens", "Add webhook retries", "Index team members", "Export usage"];
  const steps = ["Invite test failed", "Testing concurrent refreshes", "Ready for review", "Waiting for a start", "Export shipped"];
  const statuses = ["error", "running", "done", "idle", "done"] as const;
  for (const size of [0, 1, 8, 50]) {
    const repoId = "control-" + size;
    if (repos.some(r => r.id === repoId)) continue;
    repos.push({ id: repoId, name: "Control · " + size, path: "C:/mock/" + repoId, baseBranch: "main", trusted: true });
    for (let i = 0; i < size; i++) {
      const index = i % tasks.length;
      const id = repoId + "-" + i;
      const task = tasks[index] + (i >= tasks.length ? " · batch " + (1 + Math.floor(i / tasks.length)) : "");
      const entry = ws(id, repoId, task, i % 2 ? "codex" : "claude", statuses[index]);
      entry.createdAt = entry.updatedAt = now - (i + 1) * min;
      if (index === 4) {
        archived.push(entry);
        continue;
      }
      workspaces.push(entry);
      const finished = index === 0 || index === 2;
      summaries.push(sum(id, i + 1, {
        lastSeq: finished ? 3 : index === 1 ? 2 : 0, lastTurnSeq: finished ? 3 : 0,
        lastAssistantText: index === 3 ? null : steps[index],
        lastTurnError: index === 0 ? steps[index] : null,
        lastUserText: task,
      }));
      const events = [e({ type: "userMessage", text: task }), e({ type: "message", text: steps[index] })];
      if (finished) events.push(e({ type: "turnCompleted", durationMs: 26000, costUsd: null, isError: index === 0, error: index === 0 ? steps[index] : null }));
      demoTranscripts.set(id, index === 3 ? [] : events);
    }
  }
}

const mockToolbox = createToolboxMock({
  checkCommand: (repoId) => checkOverrides[repoId] ?? null,
  repos,
  workspaces,
  addWorkspace: (repoId, name) => {
    const w = ws(`tb${workspaces.length + 1}`, repoId, name, "claude", "idle");
    workspaces.push(w);
    void emit("workspace", { ...w });
    return w;
  },
  emit: (name, payload) => void emit(name, payload),
  chat: (workspaceId, event) => emitAgentEvent(workspaceId, event),
  setStatus: setLaunchStatus,
});

export function installMockBackend() {
  const params = new URLSearchParams(location.search);
  // Development only. Fail a named command once so retry and rollback can be exercised locally.
  const failOnce = new Set(params.get("failOnce")?.split(","));
  // Development only. ?signedOut=claude (or codex) shows the sign-in states; &noTerminal the copy fallback.
  const signedOut = new Set((params.get("signedOut")?.split(",") ?? []) as AgentKind[]);
  const firstRun = params.has("firstRun") || params.has("missing");
  if (firstRun) {
    repos.length = workspaces.length = summaries.length = archived.length = mockGoals.length = 0;
    environment.worktreeCount = 0;
    const missing = new Set(params.get("missing")?.split(","));
    if (missing.has("git")) environment.git = { path: null, version: null };
    if (missing.has("gh")) environment.gh = { path: null, version: null, user: null, scopes: [] };
    if (missing.has("claude")) environment.claude = { path: null, version: null, ok: false };
    if (missing.has("codex")) environment.codex = { path: null, version: null, loggedIn: false };
  } else if (params.has("dashboard")) seedDashboard(params.get("dashboard"));
  else if (params.has("performance")) seedPerformance();
  else if (params.has("control")) seedManyTasks();
  mockIPC(
    async (cmd, args) => {
      if (failOnce.delete(cmd)) throw new Error("Mock failure in " + cmd);
      const a = (args ?? {}) as { id?: string; slug?: string; workspaceId?: string; repoId?: string; path?: string; editable?: boolean; enabled?: boolean; number?: number };
      const id = a.id ?? "";
      const refusal = trustRefusal(cmd, a, {
        repos, workspaces,
        owner: (command, input) =>
          command === "backlog_start_now" ? mockBacklog.find((i) => i.id === input.id)?.repoId
          : command === "run_routine_now" ? routines.find((r) => r.id === input.id)?.repoId
          : command === "goal_resume" ? workspaces.find((w) => w.id === mockGoals.find((g) => g.id === input.id)?.workspaceId)?.repoId
          : undefined,
      });
      if (refusal) throw new Error(refusal);
      if (cmd === "export_run") return "C:/mock/exports/orbit-run.html";
      if (cmd === "change_record") return mockChangeRecord((args as { workspaceId: string }).workspaceId);
      if (cmd === "save_change_record") return "C:/mock/exports/change-record.md";
      if (cmd === "code_file_at_commit") {
        const input = args as { root: string; sha: string; rel: string };
        return mockHistoricalFile(input.root, input.rel, input.sha);
      }
      if (cmd === "code_turn_changes") {
        const input = args as { root: string; rel?: string; sha: string; previous?: string };
        const rel = input.rel ?? "src/onboarding/submit.ts";
        const before = mockHistoricalFile(input.root, rel, input.previous ?? "1".repeat(40)) ?? "";
        const after = mockHistoricalFile(input.root, rel, input.sha) ?? "";
        return { files: ["src/onboarding/submit.ts", ...(Number(input.sha[0]) >= 4 ? ["src/onboarding/submit.test.ts"] : []), ...(Number(input.sha[0]) >= 7 ? ["src/lib/slug.ts"] : [])], diff: before === after ? "" : `--- a/${rel}\n+++ b/${rel}\n@@ -1,${before.split("\n").length} +1,${after.split("\n").length} @@\n${before.split("\n").map(l => `-${l}`).join("\n")}\n${after.split("\n").map(l => `+${l}`).join("\n")}\n` };
      }
      if (cmd === "search_transcripts") {
        const { query, filters } = args as { query: string; filters: import("./ipc").TranscriptFilters };
        const needle = query.replace(/^who touched /, "").toLowerCase();
        if (!needle.trim()) return [];
        return [...workspaces, ...archived].flatMap(w => {
          if ((filters.repo && filters.repo !== w.repoId) || (filters.agent && filters.agent !== w.agent)) return [];
          const rows = rewoundMockEvents.get(w.id) ?? (w.id === "w1" ? historyTranscript : demoEvents(w.id));
          return [...rows, ...(pairHistory.get(w.id) ?? [])].flatMap(row => {
            const ev = row.event;
            const kind = ev.type === "toolResult" && ev.isError ? "error" : ev.type;
            const text = ev.type === "message" || ev.type === "userMessage" ? ev.text : ev.type === "toolCall" ? `${ev.name} ${JSON.stringify(ev.input)}` : ev.type === "error" ? ev.message : ev.type === "toolResult" && ev.isError ? ev.output : "";
            const at = text.toLowerCase().indexOf(needle);
            if (at < 0 || (query.startsWith("who touched ") && kind !== "toolCall") || (filters.kind && kind !== filters.kind) || (filters.since && row.ts < filters.since)) return [];
            return [{ workspaceId: w.id, workspaceName: w.name, archived: archived.some(a => a.id === w.id), seq: row.seq, kind, snippet: `${text.slice(0,at)}[[${text.slice(at,at+needle.length)}]]${text.slice(at+needle.length)}`, ts: row.ts }];
          });
        }).slice(0,200);
      }
      if (cmd === "agent_sign_in_state") return signedOut.has((args as { agent: "claude" }).agent) ? "signedOut" : "signedIn";
      if (cmd === "agent_sign_in") return { opened: !params.has("noTerminal"), command: mockCatalog({}, []).find((a) => a.id === (args as { agent: string }).agent)!.loginCommand };
      if (cmd === "agent_sign_in_retry") return void signedOut.delete((args as { agent: "claude" }).agent);
      if (signedOut.size && ["toolbox_plan", "toolbox_implement", "toolbox_resume"].includes(cmd) && !(args as { anyway?: boolean }).anyway) throw `${agentTitle[[...signedOut][0]]} is signed out. Sign in, then try again.`;
      if (signedOut.size && cmd === "send_message") {
        emitAgentEvent(id, { type: "userMessage", text: (args as { text: string }).text });
        emitAgentEvent(id, { type: "turnCompleted", durationMs: null, costUsd: null, isError: true, error: "Failed to authenticate: OAuth session expired and could not be refreshed" });
        return void setLaunchStatus(id, "error");
      }
      if (cmd.startsWith("toolbox_")) return mockToolbox.command(cmd, (args ?? {}) as Record<string, unknown>);
      // As the backend: a working run refuses anyone else's message.
      if (["send_message", "run_skill", "compact_session", "new_session", "new_session_with_brief"].includes(cmd) && mockToolbox.working(id)) throw "An Agent Toolbox run is working in this chat. Stop it first, or take it over.";
      if (ORCHESTRATOR_COMMANDS.has(cmd)) return mockOrchestrator.command(cmd, args);
      if (cmd === "tasks_list") return structuredClone([...mockTasks.values()]);
      if (cmd === "chat_news") return workspaces.flatMap((w) => {
        const all = summaries.find((x) => x.workspaceId === w.id);
        const seeded = mockNews.get(w.id);
        if (!all || all.lastTurnSeq <= w.seenSeq) return [];
        return [seeded ?? { workspaceId: w.id, finished: all.lastTurnError ? 0 : 1, failed: all.lastTurnError ? 1 : 0, lastError: all.lastTurnError }];
      });
      if (cmd === "tasks_waiting") return null;
      if (cmd.startsWith("task_")) {
        const input = args as { id: string; goal?: string | null; other?: string | null; workspaceIds?: string[]; workspaceId?: string };
        const row = () => { const had = mockTasks.get(input.id) ?? { id: input.id, goal: null, waitsOn: null }; mockTasks.set(input.id, had); return had; };
        const move = (chat: string, task: string) => { for (const w of [...workspaces, ...archived]) if (w.id === chat) { w.taskId = task; if (workspaces.includes(w)) void emit("workspace", { ...w }); } };
        if (cmd === "task_set_goal") row().goal = input.goal?.trim() || null;
        else if (cmd === "task_set_waits_on") {
          for (let at = input.other; at; at = mockTasks.get(at)?.waitsOn ?? null) if (at === input.id) throw "That would make the tasks wait for each other";
          row().waitsOn = input.other ?? null;
        } else if (cmd === "task_add_chats") { row().goal ??= input.goal ?? null; for (const chat of input.workspaceIds ?? []) move(chat, input.id); }
        else if (cmd === "task_separate_chat") move(input.workspaceId!, `task-${Date.now()}`);
        void emit("tasks-changed", null);
        return null;
      }
      if (cmd === "goals_list") return structuredClone(mockGoals);
      if (cmd === "goal_get") return structuredClone(mockGoals.find(g => g.workspaceId === a.workspaceId) ?? null);
      if (cmd === "goal_start") {
        const input = args as { workspaceId: string; objective: string; checks: string[]; maxTurns?: number; maxTokens?: number; maxMinutes?: number; testFirst?: boolean };
        if (mockGoals.some(g => g.workspaceId === input.workspaceId && g.status === "running")) throw "A goal is already running";
        if (!input.objective.trim() || (input.maxTurns ?? 1) < 1) throw "Invalid goal";
        for (const old of mockGoals.filter(g => g.workspaceId === input.workspaceId && ["paused", "blocked", "budget", "stuck"].includes(g.status))) { old.status = "stopped"; mockGoalChanged(old); }
        const repoId = workspaces.find(w => w.id === input.workspaceId)?.repoId;
        const command = repoId ? checkOverrides[repoId] ?? (repoId === "r1" ? "bun run typecheck" : null) : null;
        const checks = input.checks?.length ? input.checks : command ? [command] : [];
        if (input.testFirst && !settings.saveCommits) throw "Test first requires Save points to be enabled in Settings > Git";
        if (input.testFirst && (!checks.length || !settings.testGlobs.length)) throw "Test first requires acceptance checks and test globs";
        const g: Goal = { testFirst: input.testFirst ?? false, phase: input.testFirst ? "test" : "implement", startSha: "mock-start-sha", redSha: null, redTail: null, redFiles: [], testWarningSent: false, id: `goal-${Date.now()}`, workspaceId: input.workspaceId, objective: input.objective, checks, maxTurns: input.maxTurns ?? settings.goalDefaultTurns, maxTokens: input.maxTokens ?? null, maxMinutes: input.maxMinutes ?? settings.goalDefaultMinutes, status: "running", reason: null, turnsUsed: 0, tokensUsed: 0, startedAt: Date.now(), updatedAt: Date.now(), lastCheck: null, history: [] };
        mockGoals.unshift(g); mockGoalChanged(g); mockGoalRun(g); return structuredClone(g);
      }
      if (["goal_pause", "goal_resume", "goal_stop"].includes(cmd)) {
        const g = mockGoals.find(g => g.id === id);
        if (!g) throw "Goal not found";
        if (cmd === "goal_resume" && ["done", "stopped", "failed"].includes(g.status)) throw "This goal has ended; start a new goal";
        if (cmd === "goal_resume" && g.status === "running") { g.maxTurns += (args as { extraTurns?: number }).extraTurns ?? 0; mockGoalChanged(g); return structuredClone(g); }
        if (cmd === "goal_resume") {
          const turns = g.maxTurns + ((args as { extraTurns?: number }).extraTurns ?? 0);
          if (g.turnsUsed >= turns || (g.maxTokens !== null && g.tokensUsed >= g.maxTokens) || (g.maxMinutes !== null && Date.now() - g.startedAt >= g.maxMinutes * 60000)) throw "Goal budget exhausted; add turns or start a new goal";
        }
        mockGoalCancel(g);
        if (cmd !== "goal_resume") setLaunchStatus(g.workspaceId, "idle");
        g.status = cmd === "goal_pause" ? "paused" : cmd === "goal_stop" ? "stopped" : "running";
        g.reason = cmd === "goal_pause" ? "Paused by you" : cmd === "goal_stop" ? "Stopped by you" : null;
        if (cmd === "goal_resume") { g.maxTurns += (args as { extraTurns?: number }).extraTurns ?? 0; mockGoalRun(g); }
        mockGoalChanged(g); return structuredClone(g);
      }
      if (cmd === "send_message" || cmd === "interrupt") {
        const g = mockGoals.find(g => g.workspaceId === id && g.status === "running");
        if (g) { mockGoalCancel(g); g.status = "paused"; g.reason = cmd === "send_message" ? "You took over" : "Interrupted"; mockGoalChanged(g); }
      }
      // Code filesystem and the tiny PTY shell share the same per-root mock trees.
      if (cmd.startsWith("code_") || cmd.startsWith("pty_")) return mockCodeCommand(cmd, args);
      // Outcomes, postmortems, the weekly digest and the Orbit MCP server live in their own mock.
      { const insight = mockInsightsCommand(cmd, args); if (insight !== undefined) return insight; }
      if (cmd === "pr_review_request_reviewers") {
        const q = args as { number: number; add: string[] };
        mockAsked[q.number] = [...new Set([...(mockAsked[q.number] ?? []), ...q.add])];
        if (workspaces.some((w) => mockPr(w.id)?.number === q.number)) return null;
      }
      if (cmd.startsWith("pr_review_") || cmd.startsWith("local_review")) return mockReviewCommand(cmd, args, {
        workspacePath: (id) => workspaces.find((w) => w.id === id)?.path ?? null,
        createWorkspace: (repoId, name, branch) => {
          const w = ws(`w${workspaces.length + 1}`, repoId, name, settings.defaultAgent, "idle");
          w.branch = branch;
          workspaces.unshift(w);
          void emit("workspace", { ...w });
          return { ...w };
        },
      });
      switch (cmd) {
        case "attempt_group": {
          const group = attemptGroups.find((g) => g.id === id);
          if (!group) throw new Error("Unknown attempt group");
          return structuredClone(group);
        }
        case "start_attempts": {
          const input = args as unknown as StartAttemptsArgs;
          if (input.attempts.length < 2 || input.attempts.length > 4 || !input.prompt.trim()) throw new Error("x4 attempts and a prompt");
          if (!repos.some((r) => r.id === input.repoId) || input.attempts.some((a) => a.agent !== "claude" && a.agent !== "codex")) throw new Error("Unknown repository or agent");
          const group: AttemptGroup = { id: `attempt-${Date.now()}`, prompt: input.prompt, repoId: input.repoId, createdAt: Date.now(), status: "running", winnerWorkspaceId: null, workspaceIds: [], attempts: [] };
          input.attempts.forEach((a, i) => {
            const w = ws(`${group.id}-${i}`, input.repoId, `${input.prompt.slice(0, 40)} - ${"ABCD"[i]}`, a.agent, "done");
            w.model = a.model ?? null;
            w.effort = a.effort || null;
            w.profile = input.profile ?? null;
            w.attemptGroup = w.taskId = group.id;
            w.branch += `-${"abcd"[i]}`;
            workspaces.push(w);
            group.workspaceIds.push(w.id);
            group.attempts.push({ workspaceId: w.id, finished: true, durationMs: 45_000, costUsd: 0.12, summary: { checks: "pass", filesChanged: i + 1, additions: 10 + i, deletions: i, durationMs: 45_000, costUsd: 0.12 } });
            void emit("workspace", { ...w });
          });
          attemptGroups.push(group);
          void emit("attempts", structuredClone(group));
          return structuredClone(group);
        }
        case "compare_attempts": {
          const { aWs, bWs, path } = args as { aWs: string; bWs: string; path?: string };
          const first = workspaces.find((w) => w.id === aWs);
          const second = workspaces.find((w) => w.id === bWs);
          if (!first || !second || first.repoId !== second.repoId) throw new Error("Attempts must belong to the same repository");
          return aWs === bWs ? "" : `diff --git a/${path ?? "src/retry.ts"} b/${path ?? "src/retry.ts"}\n--- a/${path ?? "src/retry.ts"}\n+++ b/${path ?? "src/retry.ts"}\n@@ -1 +1 @@\n-const retries = 2;\n+const retries = 3;`;
        }
        case "pick_attempt":
        case "cancel_attempts": {
          const { groupId, workspaceId } = args as { groupId: string; workspaceId?: string };
          const group = attemptGroups.find((g) => g.id === groupId);
          if (!group) throw new Error("Unknown attempt group");
          const winner = cmd === "pick_attempt" ? workspaceId ?? null : null;
          if (cmd === "pick_attempt" && (!winner || !group.workspaceIds.includes(winner))) throw new Error("Workspace is not in this attempt group");
          if (group.status !== "running" && !(group.status === "picked" && group.winnerWorkspaceId === winner) && !(group.status === "cancelled" && !winner)) throw new Error("Attempt group is already closed");
          group.status = winner ? "picked" : "cancelled";
          group.winnerWorkspaceId = winner;
          for (const workspace of group.workspaceIds.filter((w) => w !== winner)) {
            const index = workspaces.findIndex((w) => w.id === workspace);
            if (index >= 0) archived.push(...workspaces.splice(index, 1));
            void emit("workspace-archived", workspace);
          }
          void emit("attempts", structuredClone(group));
          return structuredClone(group);
        }
        case "list_repos":
          return [...repos];
        case "add_repo": {
          if (!environment.git.version) throw new Error("Install Git from git-scm.com and reopen Orbit.");
          if (!a.path) throw new Error("Choose a folder.");
          const existing = repos.find(r => r.path === a.path);
          if (existing) return { ...existing };
          const repo = { id: "r" + (repos.length + 1), name: a.path.split("/").pop() || "project", path: a.path, baseBranch: "main", trusted: false };
          repos.push(repo);
          return { ...repo };
        }
        case "pick_repo": {
          if (!environment.git.version) throw new Error("Install Git from git-scm.com and reopen Orbit.");
          let repo = repos.find(r => r.path === "C:/code/relay");
          if (!repo) repos.push(repo = { id: "r" + (repos.length + 1), name: "relay", path: "C:/code/relay", baseBranch: "main", trusted: false });
          return { ...repo };
        }
        case "create_sample_project": {
          let repo = repos.find(r => r.path === "C:/Users/you/Documents/orbit-sample");
          if (!repo) repos.push(repo = { id: "r" + (repos.length + 1), name: "orbit-sample", path: "C:/Users/you/Documents/orbit-sample", baseBranch: "main", trusted: false });
          return { ...repo };
        }
        case "remove_repo": {
          const at = repos.findIndex((r) => r.id === a.repoId);
          if (at >= 0) repos.splice(at, 1);
          return;
        }
        case "set_repo_trusted": {
          const input = args as unknown as { repoId: string; trusted: boolean };
          const repo = repos.find((r) => r.id === input.repoId);
          if (!repo) throw new Error("Unknown repository");
          repo.trusted = input.trusted;
          return { ...repo };
        }
        case "list_targets":
          return [...mockTargets];
        case "save_target": {
          const n = args as { id: string | null; input: TargetInput };
          const t: Target = {
            id: n.id ?? `t-${mockTargets.length + 1}-${Date.now()}`, kind: n.input.kind, name: n.input.name.trim(),
            sshHost: n.input.kind === "ssh" ? n.input.sshHost ?? null : null, sshPort: n.input.kind === "ssh" ? n.input.sshPort ?? null : null,
            dockerImage: n.input.kind === "docker" ? n.input.dockerImage ?? null : null,
            remoteRoot: n.input.remoteRoot?.trim() || (n.input.kind === "docker" ? "/work" : ""), createdAt: Date.now(),
          };
          mockTargets = n.id ? mockTargets.map((x) => (x.id === n.id ? { ...t, createdAt: x.createdAt } : x)) : [...mockTargets, t];
          return t;
        }
        case "delete_target": {
          const tid = (args as { id: string }).id;
          const used = workspaces.filter((w) => w.targetId === tid).length;
          if (used > 0) throw new Error(`${used} workspace(s) still run on this target; archive them first`);
          mockTargets = mockTargets.filter((x) => x.id !== tid);
          return null;
        }
        case "test_target": {
          const t = mockTargets.find((x) => x.id === (args as { id: string }).id);
          const tools = { git: "git version 2.43.0", claude: t?.kind === "ssh" ? "2.1.295 (Claude Code)" : null, codex: t?.kind === "docker" ? "codex-cli 0.160.0" : null };
          return { ok: true, message: `Connected to ${t?.name}: ${t?.kind === "ssh" ? "Claude Code" : "Codex"} found. Sign in to the CLI on the target yourself; Orbit never copies credentials`, tools };
        }
        case "list_workspaces":
          return [...workspaces];
        case "load_events":
          return [...(rewoundMockEvents.get(id) ?? (id === "w1" ? historyTranscript : demoEvents(id))), ...(pairHistory.get(id) ?? [])];
        case "latest_plan": {
          const workspaceId = a.workspaceId ?? "";
          if (latestPlans.has(workspaceId)) return latestPlans.get(workspaceId);
          const history = rewoundMockEvents.get(workspaceId) ?? (LAUNCH ? launchEvents(workspaceId, transcript) : transcript);
          for (const { event } of [...history].reverse()) {
            if (event.type === "plan") return event;
            if (event.type === "sessionReset" || event.type === "turnStarted") break;
          }
          return null;
        }
        case "workspace_turn_points":
          return mockTurnPoints(a.workspaceId ?? "");
        case "rewind_preview":
        case "rewind_workspace":
        case "branch_from_turn": {
          const n = args as { workspaceId: string; seq: number; name?: string };
          const source = workspaces.find((w) => w.id === n.workspaceId);
          const points = mockTurnPoints(n.workspaceId);
          const target = points.find((p) => p.seq === n.seq);
          if (!source || !target) throw new Error("This turn has no saved checkpoint");
          if (cmd === "rewind_preview") return { target, files: [], droppedTurns: points.filter((p) => p.seq > n.seq) };
          if (cmd === "branch_from_turn") {
            const branch = ws(`w${workspaces.length + 1}`, source.repoId, n.name ?? `${source.name} from turn ${target.turnIndex}`, source.agent, "idle");
            workspaces.unshift(branch);
            return { ...branch };
          }
          if (source.status === "running") throw new Error("Stop the workspace before rewinding it");
          const rows = rewoundMockEvents.get(source.id) ?? (LAUNCH ? launchEvents(source.id, transcript) : transcript);
          rewoundMockEvents.set(source.id, rows.filter((r) => r.seq <= n.seq));
          source.agentSessionId = null;
          source.status = "idle";
          void emit("workspace", { ...source });
          return { ...source };
        }
        case "workspace_changes":
          if (dashboardDiffs.has(id)) return dashboardDiffs.get(id);
          if (id.startsWith("control-")) return workspaces.find(w => w.id === id)?.status === "done"
            ? [{ path: "src/webhooks.ts", additions: 37, deletions: 12, untracked: false }] : [];
          return id === "w3" ? bigChanges : id.startsWith("orch-mock-") ? [{ path: "src/auth/session.ts", additions: 42, deletions: 28, untracked: false }] : launchChanges(id);
        case "interrupt": {
          const workspace = workspaces.find((w) => w.id === id);
          if (workspace) { workspace.status = "idle"; void emit("workspace", { ...workspace }); }
          emitAgentEvent(id, { type: "turnCompleted", durationMs: null, costUsd: null, isError: false, error: null, interrupted: true });
          return null;
        }
        case "save_image": {
          const { data, mediaType } = args as { data: string; mediaType: string };
          const path = `C:/mock/images/${++mockImageSeq}.${mediaType.split("/")[1] ?? "png"}`;
          mockImages.set(path, `data:${mediaType};base64,${data}`);
          return { path, mediaType };
        }
        case "save_file": {
          const { name, mediaType, data } = args as { name: string; mediaType: string; data: string };
          return { path: `C:/mock/files/${++mockFileSeq}/${name}`, name, mediaType, size: Math.floor((data.length * 3) / 4) };
        }
        case "read_image": {
          const src = mockImages.get((args as { path: string }).path);
          if (!src) throw new Error("image not found");
          return src;
        }
        case "recent_prompts":
          return recentPrompts.slice();
        case "improve_prompt": {
          await new Promise((done) => setTimeout(done, 700));
          const draft = (args as { text: string }).text.trim().replace(/[.]+$/, "");
          return `${draft.charAt(0).toUpperCase()}${draft.slice(1)}. Say what you changed and how you checked it.`;
        }
        case "send_message":
          mockCheckPending.add(id);
          recentPrompts.unshift((args as { text: string }).text);
          if (LAUNCH) launchSend(id, (args as { text: string }).text, emitAgentEvent, setLaunchStatus);
          else {
            const m = args as { text: string; images?: ImageRef[]; files?: FileRef[] };
            emitAgentEvent(id, { type: "userMessage", text: m.text, ...(m.images ? { images: m.images } : {}), ...(m.files ? { files: m.files } : {}) });
            if (id === "w1") window.dispatchEvent(new CustomEvent("orbit-simulate-agent-edit"));
            else {
              setLaunchStatus(id, "running");
              emitAgentEvent(id, { type: "turnStarted" });
              setTimeout(() => {
                emitAgentEvent(id, { type: "message", text: "I reviewed the selected lines. This is a mock reply; connect an agent in the desktop app for a real response." });
                emitAgentEvent(id, { type: "turnCompleted", durationMs: 800, costUsd: null, isError: false, error: null });
                setLaunchStatus(id, "idle");
              }, 800);
            }
          }
          return null;
        case "run_skill": {
          const skill = skills.find((s) => s.id === (args as { skillId: string }).skillId);
          const w = workspaces.find((x) => x.id === id);
          if (!skill || !packs.some((p) => p.name === skill.pack && p.enabled) || w?.disabledPacks.includes(skill.pack)) {
            throw "Skill is unavailable: it was not found or its pack is disabled globally or in this workspace";
          }
          if (LAUNCH) launchSend(id, (args as { args: string }).args, emitAgentEvent, setLaunchStatus, (args as { skillId: string }).skillId);
          return null;
        }
        case "list_mcp_servers":
          return mcpServers.map(redactMcp);
        case "save_mcp_server": {
          let server = structuredClone((args as { server: McpServer }).server);
          validateMcpServer(server);
          server = resolveMcp(server, [...mcpServers, ...mcpImports]);
          server.id ||= crypto.randomUUID();
          if (mcpServers.some((s) => s.name === server.name && s.id !== server.id)) throw "An MCP server with that name already exists";
          const index = mcpServers.findIndex((s) => s.id === server.id);
          if (index < 0) mcpServers.push(server); else mcpServers[index] = server;
          mcpImports = mcpImports.filter((s) => s.id !== server.id);
          return redactMcp(server);
        }
        case "delete_mcp_server": {
          const index = mcpServers.findIndex((s) => s.id === id);
          if (index >= 0) mcpServers.splice(index, 1);
          return;
        }
        case "test_mcp_server": {
          const server = (args as { server: McpServer }).server;
          validateMcpServer(server);
          resolveMcp(server, [...mcpServers, ...mcpImports]);
          return { name: server.name, version: "1.0.0-mock" };
        }
        case "import_claude_mcp":
          mcpImports = structuredClone(mcpServers).map((s) => ({ ...s, id: crypto.randomUUID() }));
          return mcpImports.map(redactMcp);
        case "set_workspace_mcp_servers": {
          const w = workspaces.find((x) => x.id === id);
          if (!w) throw "Workspace not found";
          w.disabledMcpServers = [...new Set((args as { disabled: string[] }).disabled)].sort();
          void emit("workspace", { ...w });
          return { ...w };
        }
        case "list_packs":
          return packs;
        case "set_pack_enabled": {
          const { name, enabled } = args as { name: string; enabled: boolean };
          const pack = packs.find((p) => p.name === name);
          if (pack) pack.enabled = enabled;
          return null;
        }
        case "list_skills":
          return skills.filter((s) => packs.some((p) => p.name === s.pack && p.enabled));
        case "list_profiles": {
          const w = workspaces.find((x) => x.id === (args as { workspaceId?: string }).workspaceId);
          return profiles.filter((p) => packs.some((pack) => pack.name === p.pack && pack.enabled) && !w?.disabledPacks.includes(p.pack));
        }
        case "set_workspace_packs": {
          const w = workspaces.find((x) => x.id === id);
          if (!w) throw "Workspace not found";
          w.disabledPacks = [...new Set((args as { disabled: string[] }).disabled)].sort();
          void emit("workspace", { ...w });
          return { ...w };
        }
        case "set_workspace_profile": {
          const w = workspaces.find((x) => x.id === id)!;
          w.profile = (args as { profile: string | null }).profile || null;
          return { ...w };
        }
        case "list_issues":
          await new Promise((r) => setTimeout(r, 300));
          return issues;
        case "integrations_status":
          return integrationsStatus();
        case "integrations_set_secret": {
          const { kind, value } = args as { kind: SecretKind; value: string };
          if (kind === "slackBot" && value && !value.startsWith("xoxb-")) throw "A Slack bot token starts with xoxb-";
          if (kind === "slackApp" && value && !value.startsWith("xapp-")) throw "A Slack app-level token starts with xapp-";
          mockSecrets[kind] = value.trim();
          return integrationsStatus();
        }
        case "integrations_test": {
          await new Promise((r) => setTimeout(r, 400));
          if ((args as { kind: string }).kind === "linear") {
            if (!mockSecrets.linear) throw "Add a Linear API key first";
            return "Signed in as Sam Rivera (2 teams)";
          }
          if (!mockSecrets.slackBot) throw "Add the bot token first";
          return "Connected as orbit in Acme";
        }
        case "linear_teams":
          return linearTeams;
        case "linear_list_issues": {
          if (!mockSecrets.linear) throw "Add a Linear API key in Settings > Integrations";
          await new Promise((r) => setTimeout(r, 300));
          const f = (args as { filter: LinearFilter }).filter;
          const team = f.team ?? settings.linearDefaultTeam;
          const q = (f.query ?? "").trim().toLowerCase();
          return linearIssues.filter((i) => (!team || i.teamKey === team) && (!q || i.title.toLowerCase().includes(q) || i.identifier.toLowerCase() === q));
        }
        case "start_linear_issue": {
          const n = args as { repoId: string; identifier: string; profile: string; agent: "claude" | "codex" };
          const issue = linearIssues.find((i) => i.identifier === n.identifier);
          if (!issue) throw "That Linear issue was not found";
          const w = ws(`w${workspaces.length + 1}`, n.repoId, `${issue.identifier} ${issue.title}`, n.agent, "running");
          w.branch = `${issue.identifier.toLowerCase()}-${issue.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)}`;
          w.profile = n.profile || null;
          w.linearIssue = issue.identifier;
          w.linearUrl = issue.url;
          workspaces.unshift(w);
          mockSetup(w.id);
          return { ...w };
        }
        case "linear_issue_url":
          return workspaces.find((x) => x.id === a.workspaceId)?.linearUrl ?? "";
        case "debug_text_guess": {
          const text = (args as { text: string }).text;
          const frames = (text.match(/^\s*at\s+\S.*:\d/gm) ?? []).length + (text.match(/^\s*File ".+", line \d+/gm) ?? []).length;
          const isTrace = frames >= 2 || (frames >= 1 && /(Error|Exception)/.test(text)) || /panicked at/.test(text);
          // The mock "tracks" a few files per repo, enough to show the guess landing.
          const files: Record<string, string[]> = { r1: ["src/billing/invoice.ts", "src/auth/session.ts", "src/onboarding/submit.ts", "src/invites/expiry.ts"] };
          const hit = Object.entries(files).find(([, list]) => list.some((f) => text.split(String.fromCharCode(92)).join("/").includes(f) || text.includes(f.split("/").pop()!)));
          return { isTrace, repoId: isTrace ? hit?.[0] ?? null : null };
        }
        case "repo_remote":
          return "github.com/acme/relay";
        case "issue_url":
          return `https://github.com/acme/${LAUNCH ? "relay" : "relay"}/issues/${workspaces.find((x) => x.id === a.workspaceId)?.issueNumber ?? 0}`;
        case "create_workspace":
        case "start_issue": {
          const n = args as { repoId: string; name?: string; title?: string; agent: "claude" | "codex"; number?: number; issueNumber?: number; profile?: string | null };
          const issueNo = n.number ?? n.issueNumber ?? null;
          const w = ws(firstRun ? `first-${workspaces.length + 1}` : `w${workspaces.length + 1}`, n.repoId, LAUNCH && n.title ? launchIssueName(issueNo, n.title) : n.title ?? n.name ?? "New workspace", n.agent, cmd === "start_issue" ? "running" : "idle");
          if (LAUNCH && cmd === "start_issue") launchSetHero(w.id);
          w.issueNumber = n.number ?? n.issueNumber ?? null;
          w.profile = n.profile ?? null;
          w.effort = (args as { effort?: string }).effort || null;
          const placed = (args as { targetId?: string | null }).targetId;
          if (placed) {
            w.targetId = placed;
            w.path = `~/orbit/.orbit-worktrees/${repos.find((r) => r.id === n.repoId)?.name ?? "repo"}/${w.id}`;
          }
          const dep = args as { afterWorkspaceId?: string | null; afterMode?: "merged" | "done" | null; prompt?: string | null };
          if (firstRun && !dep.afterWorkspaceId) {
            const prompt = dep.prompt?.trim();
            rewoundMockEvents.set(w.id, prompt ? [
              e({ type: "userMessage", text: prompt }),
              e({ type: "message", text: "Mock task received. No agent was started." }),
            ] : []);
          }
          if (dep.afterWorkspaceId && dep.prompt?.trim()) {
            w.afterWorkspaceId = dep.afterWorkspaceId;
            w.afterMode = dep.afterMode ?? "merged";
            w.queuedPrompt = dep.prompt;
            workspaces.unshift(w);
            mockSetup(w.id);
            return { ...w };
          }
          if (LAUNCH) {
            const p = args as { prompt?: string | null; title?: string };
            const text = p.prompt?.trim() || (p.title ? `Fix #${w.issueNumber}: ${p.title}` : "");
            if (!w.name.trim() && text) w.name = text.split(/\s+/).slice(0, 4).join(" ");
            if (text) { w.status = "running"; setTimeout(() => launchSend(w.id, text, emitAgentEvent, setLaunchStatus), 300); }
          }
          workspaces.unshift(w);
          mockSetup(w.id);
          return { ...w };
        }
        case "snooze_workspace": {
          const w = workspaces.find((x) => x.id === id)!;
          w.snoozedUntil = (args as { until: number }).until;
          return { ...w };
        }
        case "get_rate_limits":
          return [
            { agent: "claude", windows: [
              { kind: "fiveHour", usedPercent: 62, resetsAt: Math.floor(now / 1000) + 7200 },
              { kind: "weekly", usedPercent: 31, resetsAt: Math.floor(now / 1000) + 259200 },
            ], status: "allowed" },
            { agent: "codex", windows: [
              { kind: "fiveHour", usedPercent: 88, resetsAt: Math.floor(now / 1000) + 3600 },
            ], status: null },
          ];
        case "all_workspace_usage":
          return Object.values(usageByWs);
        case "workspace_usage":
          return usageByWs[id] ?? null;
        case "usage_report":
          return mockReport((args as { sinceMs: number | null }).sinceMs);
        case "compact_session":
          mockCompact(id);
          return null;
        case "new_session_with_brief":
        case "new_session": {
          const withBrief = cmd === "new_session_with_brief";
          if (withBrief) emitAgentEvent(id, { type: "handoffProgress", active: true });
          const u = usageByWs[id];
          if (u) {
            u.session = totals(0, 0, 0, 0, 0, 0);
            u.contextTokens = null;
          }
          emitAgentEvent(id, { type: "sessionReset" });
          if (withBrief) {
            emitAgentEvent(id, { type: "handoffBrief", fallback: false, text: "## Where the last session left off\n\n### Goal\nFinish the workspace task.\n\n### Decisions\n- Keep the existing architecture.\n\n### Done\n- Implemented the first pass.\n\n### Files touched\n- src/app.ts\n\n### Left to do\n- Run checks and review the changes.\n\n### Watch out for\n- Preserve existing behavior.\n" });
            emitAgentEvent(id, { type: "handoffProgress", active: false });
          }
          return null;
        }
        case "get_pins":
          return pins;
        case "change_workspace_model": {
          const w = workspaces.find(x => x.id === a.id);
          if (!w || w.status === "running") throw new Error("Wait until this workspace is idle");
          w.model = (args as { model: string | null }).model;
          w.effort = (args as { effort: string | null }).effort;
          return {...w};
        }
        case "pin_workspace": {
          const w = workspaces.find(x => x.id === a.id);
          if (!w) throw new Error("Workspace not found");
          w.pinned = (args as { pinned: boolean }).pinned;
          return { ...w };
        }
        case "rename_workspace": {
          const w = workspaces.find((x) => x.id === a.id);
          if (w) w.name = (args as { name: string }).name;
          return null;
        }
        case "set_pins":
          pins = (args as { pins: string[] }).pins;
          return null;
        case "remote_status":
          return {
            running: settings.remoteEnabled,
            port: settings.remotePort,
            addresses: ["100.101.102.103", "192.168.1.42"],
            error: null,
          };
        case "remote_pairing": {
          const uri = `orbit://pair?v=1&pk=mockpublickey&code=mockcode${Date.now() % 10000}&port=${settings.remotePort}&hosts=100.101.102.103,192.168.1.42&name=MOCK-PC`;
          return { uri, svg: mockQr(), expiresAt: Date.now() + 5 * 60_000 };
        }
        case "remote_devices":
          return remoteDevices.map((d) => ({ ...d }));
        case "remote_revoke":
          remoteDevices = remoteDevices.filter((d) => d.id !== id);
          return null;
        case "local_models_status":
          await new Promise((r) => setTimeout(r, 250));
          return {
            ollama: { running: true, version: "0.16.1", url: "http://localhost:11434", models: MOCK_LOCAL_MODELS },
            openaiCompat: { reachable: false, url: "http://localhost:1234", models: [] },
            lastErrors: {},
          };
        case "test_local_model": {
          await new Promise((r) => setTimeout(r, 900));
          return { ok: true, latencyMs: 912, output: '{"reply":"pong"}', error: null };
        }
        case "agent_models": {
          const { agent } = args as { agent: AgentKind };
          return mockModels(agent);
        }
        case "agent_catalog":
          return mockCatalog(settings.agentPrefs, params.get("missing")?.split(",") ?? []);
        case "list_editors":
          return [
            { id: "code", name: "VS Code", command: "code" },
            { id: "cursor", name: "Cursor", command: "cursor" },
          ];
        case "open_in_editor":
          return;
        case "memory_get": {
          const { scope, repoId } = args as { scope: string; repoId?: string };
          return memoryNotes[memoryKey(scope, repoId)] ?? "";
        }
        case "memory_set": {
          const { scope, repoId, text } = args as { scope: string; repoId?: string; text: string };
          memoryNotes[memoryKey(scope, repoId)] = text;
          void emit("memory-changed");
          return;
        }
        case "memory_proposals": {
          const { repoId } = args as { repoId?: string };
          return memoryProposals.filter((p) => p.status === "pending" && (!repoId || p.scope === "user" || p.repoId === repoId)).map((p) => ({ ...p }));
        }
        case "memory_accept":
        case "memory_reject": {
          const { id, text } = args as { id: string; text?: string };
          const p = memoryProposals.find((p) => p.id === id && p.status === "pending");
          if (!p) throw "pending memory proposal not found";
          if (cmd === "memory_accept") {
            const entry = (text ?? p.text).trim().replace(/\s+/g, " ");
            if (!entry || [...entry].length > 300) throw "memory entry must be 1-300 characters";
            const key = memoryKey(p.scope, p.repoId ?? undefined);
            const existing = memoryNotes[key] ?? "";
            const duplicate = existing.split("\n").some((line) => /^[-*] /.test(line.trim()) && normalizeMemory(line) === normalizeMemory(entry));
            if (!duplicate) memoryNotes[key] = `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}- ${entry}\n`;
            p.text = entry;
          }
          p.status = cmd === "memory_accept" ? "accepted" : "rejected";
          p.decidedAt = Date.now();
          void emit("memory-changed");
          return;
        }
        case "set_pair":
          settings = { ...settings, pairWorkspaces: { ...settings.pairWorkspaces, [(args as { workspaceId: string }).workspaceId]: (args as { on: boolean }).on } };
          return publicSettings(settings);
        case "get_settings":
          return publicSettings(settings);
        // `found` behaves as if the startup check already ran.
        case "update_status": return mockUpdateStatus(true);
        case "update_check":
          if (!mockUpdateStatus(false).available) throw "This build has no in-app updates.";
          if (!settings.updateChecks) throw "Update checks are off. Turn on Check for updates in Settings > About.";
          await new Promise((r) => setTimeout(r, 500));
          if (mockUpdates() === "error") throw "Couldn't check for updates: connection failed\nCheck your connection and try again.";
          return mockUpdateStatus(true);
        case "update_install": {
          const busy = workspaces.find((w) => w.status === "running");
          if (busy) throw `An agent is still working in "${busy.name}". Wait for it to finish or stop it, then install again.`;
          await new Promise((r) => setTimeout(r, 1500));
          return null;
        }
        case "copy_diagnostics": return "Orbit mock\n0 startup\n";
        case "problem_report_details": {
          const { screen, openedFrom, theme } = args as { screen: string; openedFrom: string | null; theme: string };
          return `## App\n\n- Orbit: mock (debug build)\n- git: 2.47.1\n\n## Where\n\n- Screen: ${screen}\n${openedFrom ? `- Before that: ${openedFrom}\n` : ""}- Theme: ${theme}\n\n## Counts\n\n- Projects: ${repos.length}\n- Workspaces: ${workspaces.length}\n\n## Diagnostics log\n\n\`\`\`text\n0 startup\n\`\`\`\n`;
        }
        case "problem_report": {
          const { happened, expected, details } = args as { happened: string; expected: string; details: string };
          const part = (title: string, text: string) => text.trim() ? `\n## ${title}\n\n${text.trim().replace(/\b(sk-|gh[pousr]_)[A-Za-z0-9_-]{8,}/g, "[REDACTED]")}\n` : "";
          return `# Orbit problem report\n${part("What happened", happened)}${part("What I expected", expected)}\n${details}`;
        }
        case "update_settings": {
          const patch = (args as { patch: Partial<Settings> }).patch;
          for (const [k, v] of Object.entries(patch)) {
            if (ENUMS[k] && !ENUMS[k].includes(v as string)) throw `invalid ${k} "${v}"`;
          }
          if (patch.goalDefaultTurns !== undefined && (!Number.isInteger(patch.goalDefaultTurns) || patch.goalDefaultTurns < 1)) throw "invalid goalDefaultTurns";
          if (patch.goalDefaultMinutes !== undefined && (!Number.isInteger(patch.goalDefaultMinutes) || patch.goalDefaultMinutes < 1)) throw "invalid goalDefaultMinutes";
          if (patch.pairMaxPerTurn !== undefined && (!Number.isInteger(patch.pairMaxPerTurn) || patch.pairMaxPerTurn < 0 || patch.pairMaxPerTurn > 20)) throw "invalid pairMaxPerTurn";
          if (patch.modelPairReview !== undefined && !["default", "haiku", "off"].includes(patch.modelPairReview) && !/^local:\S+$/.test(patch.modelPairReview)) throw "invalid modelPairReview";
          if (patch.modelGoalJudge === "local:") throw "invalid modelGoalJudge";
          if (patch.turnCheckRetries !== undefined && (!Number.isInteger(patch.turnCheckRetries) || patch.turnCheckRetries < 0 || patch.turnCheckRetries > 5)) throw "invalid turnCheckRetries";
          if (patch.handoffSuggestAt !== undefined && (!Number.isInteger(patch.handoffSuggestAt) || patch.handoffSuggestAt < 0 || patch.handoffSuggestAt > 100)) throw "invalid handoffSuggestAt";
          if (patch.modelHandoffBrief === "off" || patch.modelHandoffBrief === "local:") throw "invalid modelHandoffBrief";
          if (patch.orchestratorReviewRounds !== undefined && (!Number.isInteger(patch.orchestratorReviewRounds) || patch.orchestratorReviewRounds < 0 || patch.orchestratorReviewRounds > 3)) throw "invalid orchestratorReviewRounds";
          for (const key of ["orchestratorLimitShare", "orchestratorPartTurns"] as const) {
            const value = patch[key];
            if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 100)) throw `invalid ${key}`;
          }
          for (const key of ["orchestratorClaudeModel", "orchestratorCodexModel", "orchestratorReviewClaudeModel", "orchestratorReviewCodexModel"] as const) if (patch[key] !== undefined && !patch[key]?.trim()) throw `invalid ${key}`;
          if (patch.modelOrchestratePlan !== undefined && patch.modelOrchestratePlan !== "default" && !/^local:.+/.test(patch.modelOrchestratePlan)) throw "invalid modelOrchestratePlan";
          settings = patchSettings(settings, patch);
          if (patch.branchPrefix !== undefined) {
            const p = patch.branchPrefix.trim().replace(/[^A-Za-z0-9/_-]/g, "-").replace(/^[/-]+|[/-]+$/g, "");
            settings.branchPrefix = p ? `${p}/` : "";
          }
          return settings;
        }
        case "environment_info":
          await new Promise((r) => setTimeout(r, 400));
          return environment;
        case "list_archived_workspaces":
          return archived;
        case "restore_workspace": {
          const i = archived.findIndex((x) => x.id === id);
          if (i < 0) throw new Error("Workspace is no longer archived.");
          const [w] = archived.splice(i, 1);
          workspaces.unshift(w);
          environment.worktreeCount += 1;
          return { ...w };
        }
        case "cleanup_merged_worktrees": {
          await new Promise((r) => setTimeout(r, 500));
          const list = cleanup;
          if (!(args as { dryRun: boolean }).dryRun) {
            for (const c of list) {
              const i = workspaces.findIndex((x) => x.id === c.workspaceId);
              if (i >= 0) archived.unshift(...workspaces.splice(i, 1));
            }
            environment.worktreeCount -= list.length;
            cleanup = [];
          }
          return list;
        }
        case "get_repo_scripts":
          return repoScripts[a.repoId!] ?? { setupScript: null, runScript: null, copyGlobs: [] };
        case "set_repo_scripts":
          repoScripts[a.repoId!] = (args as { scripts: RepoScripts }).scripts;
          return null;
        case "set_preview_target": {
          const target = args as { workspaceId: string; path: string; width: number };
          mockPreviewTargets[target.workspaceId] = { path: target.path, width: target.width };
          return;
        }
        case "start_run": {
          if (!repoScripts[workspaces.find((x) => x.id === a.workspaceId)?.repoId ?? ""]?.runScript) throw "This repository has no run script";
          workspaceRuns[a.workspaceId!] = { status: "running", port: 4173 };
          void emit("workspace-run", { workspaceId: a.workspaceId, status: "running", line: "$ bun run dev -- --port 4173" });
          setTimeout(() => void emit("workspace-run", { workspaceId: a.workspaceId, status: "running", line: "ready on http://localhost:4173" }), 400);
          return 4173;
        }
        case "stop_run":
          workspaceRuns[a.workspaceId!] = { status: "stopped", port: 4173 };
          void emit("workspace-run", { workspaceId: a.workspaceId, status: "stopped" });
          return null;
        case "wait_for_run": return false;
        case "run_status":
          return workspaceRuns[a.workspaceId!] ?? { status: "stopped", port: null };
        case "address_comments": {
          const w = workspaces.find((x) => x.id === id);
          if (!w) throw "Workspace not found";
          const total = w.commentsNew || 2;
          w.commentsNew = 0;
          w.commentsNote = null;
          w.status = "running";
          void emit("workspace", { ...w });
          emitAgentEvent(id, { type: "userMessage", text: `Addressing ${total} new review comment${total === 1 ? "" : "s"}`, skill: "orbit:address-comments" });
          emitAgentEvent(id, { type: "turnStarted" });
          setTimeout(() => {
            emitAgentEvent(id, { type: "message", text: "Added the unique event-id constraint, covered out-of-order delivery, and capped retry delays. Replied to and resolved every review thread; all 41 billing tests pass." });
            emitAgentEvent(id, { type: "turnCompleted", durationMs: 1200, costUsd: 0.01, isError: false, error: null, interrupted: false });
            const resolved = total;
            emitAgentEvent(id, { type: "commentsAddressed", total, resolved, repliedOnly: 0, prNumber: 829 });
            w.status = "done";
            w.commentsNote = commentsSummary(total, resolved, total - resolved);
            void emit("workspace", { ...w });
          }, 600);
          return null;
        }
        case "release_plan":
          return mockReleasePlan((args as { repoId: string }).repoId);
        case "release_polish":
          return `${(args as { notes: string }).notes}

Thanks to everyone who contributed.`;
        case "release_apply": {
          const { repoId, version, options } = args as { repoId: string; version: string; options: ReleaseOptions };
          if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw `${version} is not a valid version (expected like 1.2.3)`;
          if (options.githubRelease && !options.push) throw "A GitHub release needs the tag pushed first";
          for (const step of ["Bumping versions, writing the changelog, committing and tagging", ...(options.push ? ["Pushing the commit and tag"] : []), ...(options.githubRelease ? ["Creating the GitHub release"] : [])]) {
            void emit("release-progress", { repoId, step });
            await new Promise((r) => setTimeout(r, 250));
          }
          mockReleased[repoId] = version;
          const result: ReleaseResult = {
            version, tag: `v${version}`, commit: "9f2c1ab4e7d03b5a6c8e1f2a3b4c5d6e7f8091a2", pushed: options.push,
            releaseUrl: options.githubRelease ? `https://github.com/acme/relay/releases/tag/v${version}` : null, draft: options.draft, error: null,
          };
          return result;
        }
        case "stack_plan":
          return mockStackPlan(a.workspaceId!);
        case "stack_status":
          return mockStacks[a.workspaceId!] ?? null;
        case "stack_create": {
          const wsId = a.workspaceId!;
          const { layers } = args as { layers: StackPlanLayer[] };
          if (mockStacks[wsId]) throw "This workspace already has a stack";
          const branch = workspaces.find((w) => w.id === wsId)?.branch ?? "feature";
          const made: StackLayer[] = layers.map((l, i) => {
            const number = ++mockStackPr;
            return {
              branch: `${branch}-stack-${i + 1}-${l.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30)}`,
              title: l.title, body: l.body, files: l.files, prNumber: number, url: `https://github.com/acme/relay/pull/${number}`, state: "OPEN", isDraft: false,
              checksPassed: 3, checksFailed: 0, checksPending: 0, reviewDecision: "", baseBranch: "main", tip: `tip${i}`,
            };
          });
          made.forEach((l, i) => { l.baseBranch = i === 0 ? "main" : made[i - 1].branch; });
          mockStacks[wsId] = { workspaceId: wsId, base: "main", layers: made, state: "ok", note: null, createdAt: Date.now() };
          return mockStacks[wsId];
        }
        case "stack_restack": {
          const st = mockStacks[a.workspaceId!];
          if (!st) return null;
          const first = st.layers.findIndex((l) => l.state !== "MERGED");
          if (first > 0 && st.layers[first].state === "OPEN") st.layers[first].baseBranch = st.base;
          st.state = "ok";
          st.note = null;
          return { ...st };
        }
        case "stack_resolve":
          return null;
        case "get_repo_auto_address":
          return repoAutoAddress[a.repoId!] ?? null;
        case "set_repo_auto_address":
          repoAutoAddress[a.repoId!] = (args as { mode: "off" | "suggest" | "auto" | null }).mode;
          return null;
        case "get_check_command":
          return { detected: a.repoId === "r1" ? "bun run typecheck" : null, override: checkOverrides[a.repoId!] ?? null };
        case "set_check_command":
          checkOverrides[a.repoId!] = (args as { cmd: string | null }).cmd;
          return null;
        case "run_checks":
          return { ok: true, kind: "pass", command: "bun run typecheck", outputTail: "", durationMs: 1800 };
        case "prepare_ship": {
          const w = workspaces.find((x) => x.id === a.workspaceId);
          const skip = (args as { skipChecks?: boolean }).skipChecks;
          if (w?.checksFailed && !skip) {
            const checks = { ok: false, kind: "fail", command: w.checksCommand ?? "bun run typecheck", outputTail: w.checksOutput ?? "", durationMs: 2100 };
            return settings.checksMode === "block" ? { ok: false, checks, squashed: 0, notes: null } : { ok: true, checks, squashed: 2, notes: null };
          }
          if (w && skip) w.checksFailed = false;
          return { ok: true, checks: null, squashed: 2, notes: null };
        }
        case "undo_last_turn":
          return null;
        case "conflict_forecast":
          // Onboarding and auth share slug normalization; the billing schema changes merge cleanly.
          return [
            { a: "w1", b: "w3", files: ["src/lib/slug.ts"], conflict: true, conflictFiles: ["src/lib/slug.ts"], exact: true },
            { a: "w2", b: "w5", files: ["src/db/schema.ts"], conflict: false, conflictFiles: [], exact: true },
          ];
        case "cancel_wait": {
          const w = workspaces.find((x) => x.id === id);
          if (!w || !w.afterWorkspaceId) return null;
          const prompt = w.queuedPrompt;
          w.afterWorkspaceId = null; w.afterMode = null; w.queuedPrompt = null;
          void emit("workspace", { ...w });
          return prompt;
        }
        case "workspace_overlaps":
          return [{ a: "w1", b: "w3", files: ["src/lib/slug.ts"] }, { a: "w2", b: "w5", files: ["src/db/schema.ts"] }];
        case "run_review": {
          const workspaceId = a.workspaceId!;
          void emit("review", { workspaceId, status: "running" });
          const review = mockReviews.get(workspaceId) ?? fakeReview(workspaceId);
          mockReviews.set(workspaceId, review);
          void emit("review", { workspaceId, status: "done", review });
          return review;
        }
        case "latest_review":
          return mockReviews.get(a.workspaceId!) ?? null;
        case "post_review":
          if (!mockReviews.has(a.workspaceId!)) throw new Error("No review to post");
          return null;
        case "send_findings_to_agent": {
          const { workspaceId, indices } = args as { workspaceId: string; indices: number[] };
          const review = mockReviews.get(workspaceId);
          if (!review || !indices.length) throw new Error("Select review findings first");
          const findings = [...new Set(indices)].map((i) => {
            const finding = review.findings[i];
            if (!finding) throw new Error("Invalid finding index");
            return `${finding.path}:${finding.line}  -  ${finding.title}\n${finding.body}`;
          });
          const text = `Please address these review findings:\n\n${findings.join("\n\n")}`;
          if (LAUNCH) launchSend(workspaceId, text, emitAgentEvent, setLaunchStatus);
          else emitAgentEvent(workspaceId, { type: "userMessage", text });
          return null;
        }
        case "simplify_state":
          return mockSimplify(a.workspaceId!);
        case "simplify_find":
          return mockSimplifyFind(a.workspaceId!);
        case "simplify_apply":
          return mockSimplifyApply(a.workspaceId!, (args as { candidateIds: string[] }).candidateIds);
        case "simplify_cancel": {
          const st = mockSimplify(a.workspaceId!);
          mockSimplifyCancelled.add(st.workspaceId);
          if (st.phase === "finding") setMockSimplify({ ...st, phase: "idle" });
          return mockSimplify(a.workspaceId!);
        }
        case "sync_now": {
          const w = workspaces.find((x) => x.id === a.workspaceId)!;
          w.behind = 0;
          w.syncConflicts = [];
          return { ...w };
        }
        case "merge_pr":
          if (LAUNCH) { launchMerge(id); return { archived: false }; }
          return { archived: settings.archiveOnMerge };
        case "mark_pr_ready":
          mockReadied.add(a.number!);
          return null;
        case "pr_status": {
          const found = mockPr(id);
          if (!found) return null;
          const asked = (mockAsked[found.number] ?? []).filter((login) => !found.reviewers.some((r) => r.login === login));
          return { ...found, isDraft: found.isDraft && !mockReadied.has(found.number), reviewers: [...found.reviewers, ...asked.map((login) => ({ login, state: "waiting" as const }))] };
        }
        case "workspace_summaries":
          return summaries;
        case "workspace_summary":
          return summaries.find((x) => x.workspaceId === id);
        case "mark_seen": {
          const last = summaries.find((x) => x.workspaceId === id)?.lastSeq ?? 0;
          const w = workspaces.find((x) => x.id === id);
          if (w) w.seenSeq = last;
          return last;
        }
        case "dismiss_workspace": {
          const last = summaries.find((x) => x.workspaceId === id)?.lastSeq ?? 0;
          const w = workspaces.find((x) => x.id === id);
          if (w) w.dismissedSeq = last;
          return last;
        }
        case "list_attachments":
          return attachments.filter((x) => x.workspaceId === a.workspaceId);
        case "attach_folder": {
          let att = attachments.find((x) => x.workspaceId === a.workspaceId && x.path === a.path);
          if (!att) {
            att = { id: `a${attachments.length + 1}`, workspaceId: a.workspaceId!, path: a.path!, name: a.path!.split(/[\\/]/).pop()!, editable: false, worktreePath: null, branch: null };
            attachments.push(att);
          }
          return att;
        }
        case "pick_attach_folder": {
          const path = "C:/code/design-tokens";
          let att = attachments.find((x) => x.workspaceId === a.workspaceId && x.path === path);
          if (!att) attachments.push(att = { id: `a${attachments.length + 1}`, workspaceId: a.workspaceId!, path, name: "design-tokens", editable: false, worktreePath: null, branch: null });
          return att;
        }
        case "detach_folder":
          attachments.splice(attachments.findIndex((x) => x.id === id), 1);
          return null;
        case "set_attachment_editable": {
          const att = attachments.find((x) => x.id === id)!;
          att.editable = !!a.editable;
          if (att.editable && !att.worktreePath) {
            att.worktreePath = `C:/Users/you/.orbit/worktrees/${att.name}/${att.workspaceId}-5c2a`;
            att.branch = `you/${att.name}-5c2a`;
          }
          return att;
        }
        case "discover_related":
          return a.workspaceId === "w1" ? suggested.filter((r) => !attachments.some((x) => x.workspaceId === "w1" && x.path === r.path)) : [];
        case "get_related_defaults":
          return relatedDefaults[a.repoId!] ?? [];
        case "set_related_default": {
          const list = (relatedDefaults[a.repoId!] ??= []).filter((p) => p !== a.path);
          relatedDefaults[a.repoId!] = a.enabled ? [...list, a.path!] : list;
          return null;
        }
        case "template_list":
          return structuredClone(mockTemplates);
        case "template_save": {
          const input = (args as { input: TemplateInput }).input;
          if (!input.name.trim() || !input.body.trim()) throw "A template needs a name and a body";
          const existing = mockTemplates.find((t) => t.id === input.id);
          const t: Template = {
            id: existing?.id ?? `tp-${Date.now()}`, name: input.name.trim(), body: input.body.trim(), agent: input.agent || null, model: input.model || null,
            profile: input.profile || null, runAsGoal: !!input.runAsGoal, goalChecks: (input.goalChecks ?? []).map((c) => c.trim()).filter(Boolean),
            createdAt: existing?.createdAt ?? Date.now(), updatedAt: Date.now(),
          };
          mockTemplates = existing ? mockTemplates.map((x) => (x.id === t.id ? t : x)) : [...mockTemplates, t];
          return { ...t };
        }
        case "template_delete":
          mockTemplates = mockTemplates.filter((t) => t.id !== id);
          return null;
        case "approvals_list":
          return structuredClone(mockApprovals.filter((a) => a.status === "pending"));
        case "approval_default_rules":
          return structuredClone(MOCK_DEFAULT_APPROVAL_RULES);
        case "approval_decide": {
          const e = args as { id: string; decision: ApprovalDecision; note?: string; pattern?: string };
          mockApprovalDecide(e.id, e.decision, e.note, e.pattern);
          return null;
        }
        case "backlog_list":
          return structuredClone(mockBacklog.filter((i) => !a.repoId || i.repoId === a.repoId).sort((x, y) => x.priority - y.priority || x.createdAt - y.createdAt));
        case "backlog_add":
          return mockBacklogAdd((args as { input: BacklogInput }).input);
        case "backlog_edit": {
          const e = args as { text: string; agent: "claude" | "codex" | null; model: string | null; runAsGoal: boolean };
          const item = mockBacklog.find((i) => i.id === id)!;
          if (item.status !== "queued") throw "Only a queued item can be edited";
          if (!e.text.trim()) throw "A backlog item needs some text (up to 12000 characters)";
          Object.assign(item, { text: e.text.trim(), agent: e.agent || null, model: e.model || null, runAsGoal: e.runAsGoal });
          void emit("backlog-changed");
          return { ...item };
        }
        case "backlog_reorder": {
          const r = args as { repoId: string; ids: string[] };
          const queued = mockBacklog.filter((i) => i.repoId === r.repoId && i.status === "queued").sort((x, y) => x.priority - y.priority);
          const order = [...r.ids.filter((x) => queued.some((i) => i.id === x)), ...queued.filter((i) => !r.ids.includes(i.id)).map((i) => i.id)];
          order.forEach((x, p) => (mockBacklog.find((i) => i.id === x)!.priority = p));
          void emit("backlog-changed");
          return structuredClone(mockBacklog.filter((i) => i.repoId === r.repoId));
        }
        case "backlog_drop": {
          const item = mockBacklog.find((i) => i.id === id)!;
          if (item.status !== "queued") throw "Only a queued item can be dropped";
          item.status = "dropped";
          void emit("backlog-changed");
          return null;
        }
        case "backlog_start_now": {
          const item = mockBacklog.find((i) => i.id === id)!;
          if (item.status !== "queued") throw "Only a queued item can be started";
          const w = ws(`w${workspaces.length + 1}`, item.repoId, item.text.split("\n")[0].slice(0, 48), item.agent ?? "claude", "running");
          w.branch = `backlog/${w.name.toLowerCase().replace(/\W+/g, "-")}`;
          workspaces.unshift(w);
          mockSetup(w.id);
          Object.assign(item, { status: "started", workspaceId: w.id, startedAt: Date.now() });
          void emit("backlog-changed");
          void emit("workspace", w);
          emitAgentEvent(w.id, { type: "userMessage", text: item.text });
          emitAgentEvent(w.id, { type: "turnStarted" });
          setTimeout(() => {
            emitAgentEvent(w.id, { type: "message", text: "Started from the backlog. This is a mock reply." });
            emitAgentEvent(w.id, { type: "turnCompleted", durationMs: 800, costUsd: null, isError: false, error: null });
            setLaunchStatus(w.id, "idle");
            item.status = "done";
            void emit("backlog-changed");
          }, 2500);
          return { ...w };
        }
        case "list_routines":
          return routines.map((r) => ({ ...r }));
        case "save_routine":
          return saveMockRoutine((args as { input: RoutineInput }).input);
        case "delete_routine":
          routines = routines.filter((r) => r.id !== id);
          routineRuns = routineRuns.filter((r) => r.routineId !== id);
          return null;
        case "set_routine_enabled": {
          const r = routines.find((x) => x.id === id)!;
          const enabled = !!(args as { enabled: boolean }).enabled;
          const next = enabled ? previewTimes(r.schedule, 1)[0] : undefined;
          if (enabled && !next) throw "that time has already passed; edit the routine to pick a new one";
          r.enabled = enabled;
          r.nextRunAt = next ?? null;
          return { ...r };
        }
        case "run_routine_now":
          return mockRunNow(id);
        case "routine_runs":
          return routineRuns.filter((r) => r.routineId === (args as { routineId: string }).routineId).slice(0, (args as { limit?: number }).limit ?? 20);
        case "preview_schedule": {
          const a2 = args as { schedule: Routine["schedule"]; count?: number };
          return previewTimes(a2.schedule, a2.count ?? 3);
        }
        case "voice_models":
          return voiceModels.map((m) => ({ ...m }));
        case "voice_download":
          await mockVoiceDownload(id as VoiceModelId);
          return null;
        case "voice_download_cancel":
          voiceCancelled.add(id as string);
          return null;
        case "voice_delete_model": {
          const m = voiceModels.find((x) => x.id === id);
          if (m) m.installed = false;
          return null;
        }
        case "voice_transcribe": {
          const v = args as { workspaceId: string; audio: string; mode: "dictate" | "handsfree" };
          return mockTranscribe(v.workspaceId, v.audio, v.mode);
        }
        case "voice_file":
          // The mock has no synthesis model: report "not downloaded" until the fake download finishes, then
          // hand back junk the engine rejects, so read-aloud falls back to the system voice either way.
          if (!voiceModels.find((x) => x.id === "kokoro")?.installed) throw "no model: kokoro is not downloaded";
          return new ArrayBuffer(8);
        case "suggest_prompts":
          await new Promise((r) => setTimeout(r, 1200));
          if (LAUNCH) return launchSuggestions(id);
          return ["Add a regression test for this", "Show me the diff before continuing", "Run the full test suite"];
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  if (params.has("toolbox")) mockToolbox.seed([...signedOut].find(isCore));
  let liveTurn = false;
  const simulate = async (force = false) => {
    if (liveTurn || LAUNCH) return;
    const { useCode } = await import("../stores/code");
    const workspace = workspaces.find((w) => w.id === "w1");
    if (force && workspace) {
      await useCode.getState().openRoot(workspace.path, { workspaceId: workspace.id });
      useCode.getState().setMode(workspace.path.replaceAll("\\", "/"), "watch");
      const { useApp } = await import("../stores/app");
      useApp.setState({ view: "code" });
    }
    const root = useCode.getState().roots.find((r) => r.workspaceId === "w1" || r.path === workspace?.path);
    if (!root || !workspace) return;
    liveTurn = true;
    workspace.status = "running";
    await emit("workspace", { ...workspace });
    try {
      await simulateCodeTurn(root.path, (event) => emitAgentEvent("w1", event), () => workspace.status !== "running");
      if (workspace.status === "running") { workspace.status = "idle"; await emit("workspace", { ...workspace }); }
    } finally { liveTurn = false; }
  };
  // Screenshot data stays stable until explicitly driven by the demo or a user action.
  if (!LAUNCH) window.addEventListener("orbit-simulate-agent-edit", () => void simulate(true));
}

