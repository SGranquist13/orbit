import { asUser } from "./toolbox/takeover";
import { confirmAction } from "./confirm";
// Typed wrappers over the Rust commands and events in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isToolboxCommand } from "./toolbox/slash";

export type AgentKind = "claude" | "codex" | "antigravity" | "grok";

/** One agent on this PC (`AgentEntry` in maintenance.rs). */
export interface AgentEntry {
  id: AgentKind;
  label: string;
  name: string;
  enabled: boolean;
  onByDefault: boolean;
  /** Null when it isn't installed; `error` then says why it wasn't accepted. */
  path: string | null;
  error: string | null;
  loginCommand: string;
  installUrl: string;
  /** A set environment variable that may bill an API key instead of the plan. */
  apiKey: string | null;
  caution: string | null;
  can: { approvals: "enforced" | "promise" | "unavailable"; readOnly: "enforced" | "promise" | "unavailable"; planLimits: "enforced" | "promise" | "unavailable"; plugins: boolean; extraFolders: boolean; toolbox: boolean; splitTasks: boolean; localModels: boolean; remote: boolean };
}
export interface AgentPrefs {
  /** Null = the agent's own default. */
  enabled: boolean | null;
  model: string;
  effort: string;
  extraModels: string[];
  /** "" = as Claude and Codex have it. */
  access: "" | "full" | "limited";
}

export interface EditorInfo {
  id: string;
  name: string;
  command: string;
}

/** The backend's refusal to send a saved local API key to a different server. */
export const LOCAL_KEY_SERVER_CHANGED = "Re-enter or remove the saved API key before changing the server.";

/** What an outbound env or header value reads as; sending it back keeps the stored one. */
export const MCP_STORED_VALUE = "__orbit_stored_value__";

export interface McpServer {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
}

export interface McpServerInfo { name: string; version: string }

export interface ModelInfo {
  id: string;
  label: string;
  isDefault: boolean;
  efforts: string[];
  /** One line about the model; "" when the agent gives none. */
  description: string;
  defaultEffort: string | null;
}
export type WorkspaceStatus = "idle" | "running" | "done" | "error";

export interface Repo {
  id: string;
  name: string;
  path: string;
  baseBranch: string;
  /** Agents, checks, scripts and terminals only run for trusted projects. */
  trusted: boolean;
}

export interface Workspace {
  id: string;
  repoId: string;
  name: string;
  branch: string;
  path: string;
  agent: AgentKind;
  model: string | null;
  /** Reasoning effort; null or missing = the model's own default. */
  effort?: string | null;
  status: WorkspaceStatus;
  agentSessionId: string | null;
  issueNumber: number | null;
  createdAt: number;
  updatedAt: number;
  seenSeq: number;
  dismissedSeq: number;
  /** Profile id (`<plugin>:<name>`); null = Builder. */
  profile: string | null;
  /** Pack directory names disabled only in this workspace. */
  disabledPacks: string[];
  disabledMcpServers: string[];
  /** Hidden from the inbox until this time (ms epoch); 0 = not snoozed. */
  pinned?: boolean;
  snoozedUntil: number;
  /** The last Ship gate / check run failed (cleared by a pass or a new message). */
  checksFailed: boolean;
  checksCommand: string | null;
  checksOutput: string | null;
  /** Files that conflicted when Orbit last tried to rebase onto base. */
  syncConflicts: string[];
  /** Commits on base this branch lacks / has on top. */
  behind: number;
  ahead: number;
  /** The routine that started this workspace, if any. */
  routineId: string | null;
  attemptGroup: string | null;
  /** Unresolved reviewer threads on the PR that nobody has addressed yet. */
  commentsNew: number;
  /** "Addressed 3 comments, 1 left open" until the next run. */
  commentsNote: string | null;
  /** The PR stack's last restack hit a conflict and waits for the agent. */
  stackStuck: boolean;
  /** Waiting for this workspace (see `afterMode`) before the queued prompt is sent. */
  afterWorkspaceId: string | null;
  /** "merged": its PR merges; "done": its turn finishes cleanly. */
  afterMode: "merged" | "done" | null;
  queuedPrompt: string | null;
  /** Linear issue identifier (ENG-123) and url when the workspace was started from one. */
  linearIssue: string | null;
  linearUrl: string | null;
  /** The remote target (ssh host or Docker sandbox) this workspace runs on; null = this PC. */
  targetId: string | null;
  /** The task this chat belongs to: its own id unless it shares one. */
  taskId?: string;
  /** When you last had this chat open (ms epoch). */
  seenAt?: number;
}

/** A place a workspace's agent can run besides this PC (Preview). */
export interface Target {
  id: string;
  kind: "ssh" | "docker";
  name: string;
  sshHost: string | null;
  sshPort: number | null;
  dockerImage: string | null;
  /** Where repositories and worktrees live on the target. */
  remoteRoot: string;
  createdAt: number;
}
export interface TargetInput {
  kind: "ssh" | "docker";
  name: string;
  sshHost?: string | null;
  sshPort?: number | null;
  dockerImage?: string | null;
  remoteRoot?: string | null;
}
export interface TargetTest {
  ok: boolean;
  message: string;
  tools: { git: string | null; claude: string | null; codex: string | null };
}

/** One changed file in a stack plan. */
export interface StackFile { path: string; additions: number; deletions: number }
/** A proposed or edited layer of a stack, before any branch exists. */
export interface StackPlanLayer { title: string; body: string; files: string[] }
export interface StackPlan {
  files: StackFile[];
  totalLines: number;
  layers: StackPlanLayer[];
  /** The model's split was unusable, so layers are one per top-level directory. */
  fallback: boolean;
  /** The change is bigger than `stackSuggestLines`. */
  suggested: boolean;
}
export interface StackLayer {
  branch: string;
  title: string;
  body: string;
  files: string[];
  prNumber: number | null;
  url: string | null;
  state: "OPEN" | "CLOSED" | "MERGED" | "";
  isDraft: boolean;
  checksPassed: number;
  checksFailed: number;
  checksPending: number;
  reviewDecision: string;
  baseBranch: string;
  tip: string;
}
/** A file whose version a release bumps. */
export interface VersionFile { path: string; kind: string; version: string }
export type ReleaseBump = "patch" | "minor" | "major";
export interface ReleaseInfo {
  repoId: string;
  repoName: string;
  base: string;
  lastTag: string | null;
  currentVersion: string | null;
  files: VersionFile[];
  commits: number;
  prs: number;
  /** Where the draft notes came from. */
  source: "prs" | "commits" | "unreleased" | "none";
  notes: string;
  bump: ReleaseBump;
  /** The proposed version (no `v`). */
  version: string;
  /** The base checkout has no uncommitted changes. */
  clean: boolean;
  hasRemote: boolean;
}
export interface ReleaseOptions { push: boolean; githubRelease: boolean; draft: boolean }
export interface ReleaseResult {
  version: string;
  tag: string;
  commit: string;
  pushed: boolean;
  releaseUrl: string | null;
  draft: boolean;
  /** The outward step that failed after the local release succeeded. */
  error: string | null;
}

export interface Stack {
  workspaceId: string;
  base: string;
  layers: StackLayer[];
  state: "ok" | "needsRebase";
  note: string | null;
  createdAt: number;
}

export interface AttemptSummary {
  checks: "pass" | "fail" | "timedOut" | "none";
  filesChanged: number;
  additions: number;
  deletions: number;
  durationMs: number | null;
  costUsd: number | null;
}

export interface Attempt {
  workspaceId: string;
  finished: boolean;
  durationMs: number | null;
  costUsd: number | null;
  summary: AttemptSummary | null;
}

export interface AttemptGroup {
  id: string;
  prompt: string;
  repoId: string;
  createdAt: number;
  status: "running" | "picked" | "cancelled";
  winnerWorkspaceId: string | null;
  workspaceIds: string[];
  attempts: Attempt[];
}

export interface StartAttemptsArgs {
  repoId: string;
  prompt: string;
  attempts: { agent: AgentKind; model?: string | null; effort?: string }[];
  profile?: string | null;
  images?: ImageRef[];
}

/** Result of a check run (src-tauri/src/checks.rs). */
export interface CheckResult {
  ok: boolean;
  /** `installFailed` = the dependency install broke (not a code failure); `timedOut` = killed at the limit. */
  kind: "pass" | "fail" | "timedOut" | "installFailed";
  command: string;
  outputTail: string;
  durationMs: number;
}

export interface RepoScripts {
  setupScript: string | null;
  runScript: string | null;
  copyGlobs: string[];
}
export type SetupStatus = "running" | "done" | "failed" | "timedOut";
export interface WorkspaceSetupEvent { workspaceId: string; status: SetupStatus; line?: string }
export interface WorkspaceRunEvent { workspaceId: string; status: SetupStatus | "stopped"; line?: string }
export interface WorkspaceRunStatus { status: SetupStatus | "stopped"; port: number | null }

export interface CheckCommandInfo {
  detected: string | null;
  override: string | null;
}

/** Simplify (src-tauri/src/simplify.rs). */
export type SimplifySignal =
  | "nesting"
  | "longFunction"
  | "nestedTernary"
  | "booleanFlags"
  | "duplication"
  | "deadCode"
  | "needlessWrapper"
  | "naming"
  | "other";
export type SimplifyRisk = "low" | "medium" | "high";

export interface SimplifyCandidate {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  signal: SimplifySignal;
  title: string;
  rationale: string;
  proposedChange: string;
  risk: SimplifyRisk;
}

export type SimplifyPhase = "idle" | "finding" | "ready" | "applying" | "done";
export type SimplifyRowStatus = "queued" | "editing" | "checking" | "applied" | "skipped" | "noop";

export interface SimplifyRow {
  candidateId: string;
  status: SimplifyRowStatus;
  /** Why it was skipped, or the check output tail. */
  detail: string | null;
  /** Short hash of the `refactor:` commit when applied. */
  commit: string | null;
  /** Deleted minus added lines (negative when the code grew). */
  linesRemoved: number;
  /** Applied with no check command to vouch for it. */
  unchecked: boolean;
}

/** In-memory per workspace; lost when Orbit restarts. */
export interface SimplifyState {
  workspaceId: string;
  phase: SimplifyPhase;
  candidates: SimplifyCandidate[];
  rows: SimplifyRow[];
  error: string | null;
  scopeFiles: number;
  scopeNote: string | null;
  checkCommand: string | null;
  cancelled: boolean;
}

export interface PrepareShip {
  ok: boolean;
  checks: CheckResult | null;
  squashed: number;
  /** A PR title and body Orbit drafted with a local model; pass it to `shipkit:ship` as its notes. */
  notes: string | null;
}

export interface Overlap {
  a: string;
  b: string;
  files: string[];
}

/** A pair of live workspaces sharing files, and whether merging both would really conflict. */
export interface PairForecast {
  a: string;
  b: string;
  files: string[];
  conflict: boolean;
  conflictFiles: string[];
  /** False when git could not simulate the merge and `conflict` only means "same files touched". */
  exact: boolean;
}

/** An image on disk (absolute path); load it with `api.readImage`. */
export interface ImageRef {
  path: string;
  mediaType: string;
}

/** A non-image file attached to a message (absolute path on disk). */
export interface FileRef {
  path: string;
  name: string;
  mediaType: string;
  size: number;
}

export interface LimitWindow {
  kind: "fiveHour" | "weekly" | (string & {});
  usedPercent: number;
  /** Unix seconds. */
  resetsAt: number | null;
}

export interface RateLimits {
  agent: AgentKind;
  windows: LimitWindow[];
  status: string | null;
}

export interface PairNote { path: string; line: number; severity: "warn" | "info"; text: string }

export type AgentEvent =
  | { type: "pairNotes"; notes: PairNote[] }
  | { type: "commentsAddressed"; total: number; resolved: number; repliedOnly: number; prNumber: number }
  | { type: "preview"; image: ImageRef; url: string; width: number; turnSeq?: number }
  | { type: "info"; message: string }
  | { type: "orchestration"; status: string; part: number | null; title: string | null; detail: string | null }
  | ({ type: "rateLimits" } & RateLimits)
  | { type: "sessionStarted"; sessionId: string; model: string | null }
  | { type: "goal"; status: Goal["status"]; reason: string | null; turn: number; maxTurns: number }
  | { type: "checks"; status: "running" | "passed" | "failed" | "timedOut" | "installFailed"; command: string; tail: string | null; attempt: number; max: number; durationMs: number | null }
  | { type: "userMessage"; text: string; origin?: "mcp" | "slack" | "linear"; skill?: string; images?: ImageRef[]; files?: FileRef[] }
  | { type: "turnStarted" }
  | { type: "plan"; items: PlanItem[]; explanation: string | null }
  | { type: "textDelta"; text: string }
  | { type: "message"; text: string }
  | { type: "thinking"; text: string }
  | { type: "toolCall"; id: string; name: string; input: unknown }
  // Live input preview; never persisted or rendered in the chat transcript.
  | { type: "toolDraft"; id: string; name: string; input: Record<string, unknown> }
  | { type: "toolResult"; id: string; output: string; isError: boolean; images?: ImageRef[] }
  | { type: "turnCompleted"; durationMs: number | null; costUsd: number | null; isError: boolean; error: string | null; interrupted?: boolean }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      /** Current context size, not the turn total. */
      contextTokens: number | null;
      contextWindow: number | null;
      costUsd: number | null;
      model: string | null;
    }
  | { type: "handoffBrief"; text: string; fallback: boolean }
  | { type: "handoffProgress"; active: boolean }
  | { type: "sessionReset" }
  | { type: "error"; message: string }
  | { type: "exited"; code: number | null; stderr: string };

export interface PlanItem {
  text: string;
  status: "pending" | "inProgress" | "done";
}

export type PlanEvent = Extract<AgentEvent, { type: "plan" }>;

export interface TurnPoint {
  seq: number;
  turnIndex: number;
  sha: string;
  userTextPreview: string;
}

export interface RewindPreview {
  target: TurnPoint;
  files: string[];
  droppedTurns: TurnPoint[];
}

export interface StoredEvent {
  commitSha?: string | null;
  seq: number;
  ts: number;
  event: AgentEvent;
}

export interface AgentEventPayload {
  workspaceId: string;
  seq: number | null;
  ts: number;
  event: AgentEvent;
}

export interface FileChange {
  path: string;
  additions: number;
  deletions: number;
  untracked: boolean;
  /** Changes when the file's text does; absent for a deleted file and remote worktrees. */
  stamp?: string;
}

export interface Pack {
  name: string;
  plugin: string;
  description: string | null;
  path: string;
  source: string | null;
  builtin: boolean;
  enabled: boolean;
  skillCount: number;
  commandCount: number;
}

export interface Skill {
  id: string;
  pack: string;
  kind: "command" | "skill";
  name: string;
  description: string;
  argumentHint: string | null;
  path: string;
}

/** A workspace role ("coworker"): instructions, optional agent/model preference, read-only flag, pinned skills. */
export interface Profile {
  id: string;
  pack: string;
  name: string;
  description: string;
  model: string | null;
  agent: AgentKind | null;
  readonly: boolean;
  skills: string[];
  instructions: string;
  path: string;
}

/** Filter the globally available skills or profiles by stable pack directory name. */
export function workspacePackItems<T extends { pack: string }>(items: T[], ws?: Pick<Workspace, "disabledPacks">): T[] {
  return items.filter((item) => !ws?.disabledPacks.includes(item.pack));
}

/** The workspace's active profile: its stored one, if available; undefined = no role. */
export function activeProfile(profiles: Profile[], ws: Pick<Workspace, "profile" | "disabledPacks">): Profile | undefined {
  const available = workspacePackItems(profiles, ws);
  return available.find((p) => p.id === ws.profile);
}

export interface PrStatus {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  mergedAt?: number | null;
  createdAt?: number | null;
  isDraft: boolean;
  mergeable: string;
  /** "" (no review needed or given) | "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" */
  reviewDecision: string;
  /** Everyone asked for a review, and everyone who gave one. */
  reviewers: PrReviewer[];
  checks: { passed: number; failed: number; pending: number; failing: string[] };
}

export interface PrReviewer {
  login: string;
  state: "waiting" | "approved" | "changes" | "commented";
}

/** An open GitHub issue (from `gh issue list`). `updatedAt` is an ISO timestamp. */
export interface Issue {
  number: number;
  title: string;
  url: string;
  state: string;
  labels: string[];
  author: string;
  updatedAt: string;
  comments: number;
}

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  state: string;
  /** triage | backlog | unstarted | started | completed | canceled */
  stateType: string;
  /** 0 none, 1 urgent .. 4 low */
  priority: number;
  priorityLabel: string;
  labels: string[];
  url: string;
  updatedAt: string;
  teamKey: string;
  project: string | null;
  /** The Orbit repo Settings > Integrations maps this issue's team or project to. */
  repoId: string | null;
}

export interface LinearTeam {
  id: string;
  key: string;
  name: string;
}

export interface LinearFilter {
  mine: boolean;
  /** Undefined = the Settings default team; "" = every team. */
  team?: string;
  query?: string;
}

export interface SecretStatus {
  set: boolean;
  last4: string;
}

export type SecretKind = "linear" | "slackBot" | "slackApp";

export interface IntegrationsStatus {
  linear: SecretStatus;
  slackBot: SecretStatus;
  slackApp: SecretStatus;
  /** off | connecting | connected | error: <message> */
  slack: string;
}

export interface DebugGuess {
  isTrace: boolean;
  repoId: string | null;
}

export interface StartIssueArgs {
  repoId: string;
  number: number;
  title: string;
  profile?: string | null;
  agent: AgentKind;
  model?: string | null;
}

/** Another project folder attached to a workspace; editable ones live in their own worktree. */
export interface Attachment {
  id: string;
  workspaceId: string;
  path: string;
  name: string;
  editable: boolean;
  worktreePath: string | null;
  branch: string | null;
}

/** A project found by manifest scanning that uses ("dependent") or is used by ("dependency") the repo. */
export interface Related {
  path: string;
  name: string;
  relation: "dependent" | "dependency";
  evidence: string;
}

/** Per-workspace digest of the event log, used by the attention inbox. */
export interface Summary {
  workspaceId: string;
  lastSeq: number;
  lastActivityTs: number;
  turnStartedAt?: number | null;
  /** What the unfinished tool call is doing, in plain words. Known only while Orbit is watching. */
  doing?: string | null;
  lastTurnSeq: number;
  lastTurnError: string | null;
  lastTurnInterrupted: boolean;
  lastAssistantText: string | null;
  lastUserText: string | null;
  /** The first thing asked here, clipped: what the chat is for. */
  firstUserText?: string | null;
  /** Name of the routine that started this workspace, if any. */
  routineName: string | null;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  turns: number;
}

/** Token/cost digest of one workspace: lifetime, since the last "New session", and live context. */
export interface WorkspaceUsage {
  workspaceId: string;
  total: UsageTotals;
  session: UsageTotals;
  contextTokens: number | null;
  contextWindow: number | null;
  model: string | null;
}

export interface UsageReport {
  totals: UsageTotals;
  byWorkspace: {
    workspaceId: string;
    name: string;
    agent: AgentKind;
    total: UsageTotals;
    contextTokens: number | null;
    contextWindow: number | null;
  }[];
  byAgent: { agent: AgentKind; total: UsageTotals }[];
  /** Last 14 local days, oldest first. */
  byDay: { day: string; tokens: number; costUsd: number }[];
}

export interface CreateWorkspaceArgs {
  repoId: string;
  name: string;
  agent: AgentKind;
  model?: string | null;
  /** Omitted takes the default in Settings; "" leaves it to the model. */
  effort?: string;
  prompt?: string | null;
  issueNumber?: number | null;
  profile?: string | null;
  /** Hold the prompt until this workspace merges / finishes. */
  afterWorkspaceId?: string | null;
  afterMode?: "merged" | "done" | null;
  /** Run on this target instead of this PC. */
  targetId?: string | null;
}

export type AutoAddressMode = "off" | "suggest" | "auto";

export interface Settings {
  branchPrefix: string;
  defaultAgent: AgentKind;
  /** By agent id. Claude and Codex keep their own fields below. */
  agentPrefs: Record<string, AgentPrefs>;
  defaultModelClaude: string;
  defaultModelCodex: string;
  defaultEffortClaude: string;
  defaultEffortCodex: string;
  defaultProfile: string;
  notifications: boolean;
  notifyOnlyUnfocused: boolean;
  /** Ask GitHub for a newer signed release at startup and daily. Ignored by builds without an update key. */
  updateChecks: boolean;
  allowAutomationFullAccess: boolean;
  accessPending: boolean;
  claudePermissionMode: "bypassPermissions" | "acceptEdits";
  codexSandbox: "danger-full-access" | "workspace-write";
  /** `off`: agents run unattended as before. `rules`: risky actions pause for your answer. */
  approvalsMode: "off" | "rules";
  approvalRules: ApprovalRule[];
  /** Minutes before an unanswered approval is denied; 0 = wait until answered. */
  approvalTimeoutMinutes: number;
  extraModelsClaude: string[];
  extraModelsCodex: string[];
  mergeMethod: "squash" | "merge" | "rebase";
  deleteBranchOnMerge: boolean;
  /** What to do when reviewers leave new comments on the PR. */
  autoAddressComments: "off" | "suggest" | "auto";
  aiSuggestions: boolean;
  suggestionModel: "haiku" | "sonnet";
  // git handling
  previewReloadOnTurn: boolean;
  previewScreenshots: "off" | "changed" | "always";
  previewSettleMs: number;
  saveCommits: boolean;
  squashWip: boolean;
  commitMessages: "prompt" | "model";
  checksMode: "off" | "warn" | "block";
  turnChecks: "off" | "report" | "fix";
  turnCheckRetries: number;
  checkTimeoutMinutes: number;
  setupTimeoutMinutes: number;
  installBeforeChecks: boolean;
  syncMode: "off" | "suggest" | "auto";
  reviewOnShip: "off" | "draft" | "post";
  reviewModel: "haiku" | "sonnet" | "opus";
  reviewMaxFindings: number;
  simplifyModel: "haiku" | "sonnet" | "opus";
  simplifyMaxCandidates: number;
  simplifyLowRiskButton: boolean;
  syncIntervalMinutes: number;
  staleDays: number;
  staleBehind: number;
  archiveOnMerge: boolean;
  deleteLocalBranch: boolean;
  localProvider: "ollama" | "openai";
  /** Empty = the provider's default URL. */
  localUrl: string;
  /** Write-only: always "" from the backend. Send a value to replace it, "" to clear it. */
  localApiKey: string;
  localApiKeySet: boolean;
  localTimeoutSecs: number;
  localDefaultModel: string;
  /** Per-task model: "default" | "off" | "local:<model>". */
  modelSuggestions: string;
  modelWorkspaceName: string;
  modelImprovePrompt: string;
  modelCommitMessage: string;
  modelRoutineSummary: string;
  modelPrDescription: string;
  modelTurnReport: string;
  modelOrchestratePlan: string;
  orchestratorAgents: "both" | "claude" | "codex";
  orchestratorLimitShare: number;
  orchestratorClaudeModel: string;
  orchestratorCodexModel: string;
  orchestratorPartTurns: number;
  orchestratorCrossReview: boolean;
  orchestratorReviewRounds: number;
  orchestratorReviewClaudeModel: string;
  orchestratorReviewCodexModel: string;
  orchestratorFallback: boolean;
  handoffBrief: boolean;
  handoffSuggestAt: number;
  modelHandoffBrief: string;
  memoryEnabled: boolean;
  memorySuggest: "off" | "suggest" | "auto";
  modelMemorySuggest: string;
  modelGoalJudge: string;
  modelStackPlan: string;
  modelReleaseNotes: string;
  // Optional for older mock settings seeds; the backend always supplies these defaults.
  modelPostmortem?: string;
  modelDigest?: string;
  weeklyDigest?: boolean;
  weeklyDigestDay?: number;
  weeklyDigestTime?: string;
  mcpServer?: boolean;
  mcpServerPort?: number;
  stackSuggestLines: number;
  modelPairReview: string;
  pairDefault: boolean;
  pairMaxPerTurn: number;
  pairWorkspaces: Record<string, boolean>;
  testGlobs: string[];
  goalDefaultTurns: number;
  goalDefaultMinutes: number;
  /** Turns dictated speech into a clean prompt. "off" (default) sends the transcript as heard. */
  modelVoiceTidy: string;
  voiceModel: VoiceModelId;
  /** Browser `deviceId` of the microphone; empty = default. */
  voiceDevice: string;
  voiceAutoSend: boolean;
  /** A pause this long ends an utterance in hands-free mode (500-5000). */
  voiceSilenceMs: number;
  /** Which engine speaks replies: Kokoro (natural, on-device) or the system voices. */
  voiceTtsEngine: "kokoro" | "system";
  voiceKokoroVoice: KokoroVoiceId;
  /** Stop speaking the moment you start talking (hands-free). */
  voiceBargeIn: boolean;
  /** Sounds shorter than this are ignored in hands-free (100-2000). */
  voiceMinSpeechMs: number;
  voiceReadAloud: "off" | "handsfree" | "always";
  /** System engine only. Empty = system default voice. */
  voiceTtsVoice: string;
  /** 0.5-2.0. */
  voiceTtsRate: number;
  localAgents: boolean;
  remoteEnabled: boolean;
  remotePort: number;
  remotePush: boolean;
  /** Team key the Linear list is filtered to; empty = every team. */
  linearDefaultTeam: string;
  /** Linear team key or project name (lowercase) -> Orbit repo id or name. */
  linearRepoMap: Record<string, string>;
  linearReportBack: boolean;
  linearAutoComplete: boolean;
  slackEnabled: boolean;
  /** Channel ids Slack may start work from; "dm" allows direct messages. */
  slackChannels: string[];
  /** Slack user ids allowed to give orders; empty = anyone in an allowed channel. */
  slackUsers: string[];
  /** Max routine runs going at once (1-8). */
  routineConcurrency: number;
  /** Tasks waiting for you at which Orbit stops starting work by itself (0-50, 0 = no limit). */
  attentionLimit: number;
  /** Start the top backlog item by itself when the fleet is idle. */
  backlogAutoStart: boolean;
  /** Minutes without a message from you before the backlog may start something (5-240). */
  backlogIdleMinutes: number;
  /** Backlog workspaces running at once (1-4). */
  backlogConcurrency: number;
  // Code view (editor + terminal)
  editorFontSize: number;
  editorTabSize: number;
  keybindings: Record<string, string[]>;
  editorWordWrap: boolean;
  /** "off" | "delay" (1s after typing stops) | "focus" (when the editor loses focus or the tab changes). */
  editorAutosave: "off" | "delay" | "focus";
  /** Open a running workspace's folder in Watch mode (the editor follows the agent). */
  editorFollowAgent: boolean;
  editorLiveTyping: "stream" | "instant";
  /** Empty = auto (pwsh, then powershell, then cmd on Windows; $SHELL elsewhere). */
  terminalShell: string;
  /** null selects the first detected editor. */
  editorCommand: string | null;
  // Review view
  reviewDiffLayout: "unified" | "split";
  /** Unchanged lines kept around each change before the rest collapses. */
  reviewContextLines: number;
  reviewWrapLines: boolean;
  /** Which GitHub searches feed the Review queue. */
  reviewQueueSources: ReviewQueueSource[];
  /** Moving to the next file marks the current one viewed. */
  reviewMarkViewedOnNext: boolean;
  /** Compare lines ignoring whitespace changes (the toolbar toggles it for the session). */
  reviewHideWhitespace: boolean;
}

/** `llm.rs`: local model servers for utility tasks. */
export interface LocalModel {
  name: string;
  sizeBytes: number;
  family: string;
  parameterSize: string;
  quantization: string;
}

export interface LocalStatus {
  ollama: { running: boolean; version: string | null; url: string; models: LocalModel[] };
  openaiCompat: { reachable: boolean; url: string; models: string[] };
  /** Last failure per backend (`claude`, `ollama`, `openaiCompat`), cleared on its next success. */
  lastErrors: Record<string, string>;
}

export interface LocalTestResult {
  ok: boolean;
  latencyMs: number;
  output: string | null;
  error: string | null;
}

/** Mobile bridge (src-tauri/src/remote/). */
export interface RemoteStatus {
  running: boolean;
  port: number;
  addresses: string[];
  error?: string | null;
}

export interface RemotePairing {
  uri: string;
  /** QR code as an SVG string (black on white). */
  svg: string;
  expiresAt: number;
}

export interface RemoteDevice {
  id: string;
  name: string;
  publicKey: string;
  pushToken: string | null;
  pairedAt: number;
  lastSeenAt: number;
  /** The last notification that did not arrive; cleared by the next one that does. */
  pushError?: { at: number; message: string } | null;
}

/** Output of `environment_info`: each tool is probed independently, so any may be missing. */
export interface EnvironmentInfo {
  claude: { path: string | null; version: string | null; ok: boolean; error?: string | null };
  codex: { path: string | null; version: string | null; loggedIn: boolean; error?: string | null };
  gh: { path: string | null; version: string | null; user: string | null; scopes: string[] };
  git: { path: string | null; version: string | null };
  orbitHome: string;
  dbSizeBytes: number;
  worktreeCount: number;
}

export interface CleanupCandidate {
  workspaceId: string;
  name: string;
  branch: string;
  reason: string;
}

/** Local wall-clock times. `weekday` 0-6 with 0 = Sunday; `at` is "YYYY-MM-DDTHH:MM" for `once`. */
export interface Schedule {
  kind: "once" | "hourly" | "daily" | "weekdays" | "weekly" | "cron";
  time?: string | null;
  weekday?: number | null;
  cron?: string | null;
  at?: string | null;
}

export type RoutineAction = { kind: "prompt"; text: string } | { kind: "skill"; skillId: string; args: string } | { kind: "simplify" };
export type RoutineMode = "fresh" | "standing";
export type RunStatus = "running" | "done" | "error" | "quiet" | "skipped";

/** A message that runs on a schedule (src-tauri/src/routines.rs). */
export interface Routine {
  id: string;
  repoId: string;
  name: string;
  schedule: Schedule;
  action: RoutineAction;
  agent: AgentKind;
  model: string | null;
  profile: string | null;
  mode: RoutineMode;
  standingWorkspaceId: string | null;
  enabled: boolean;
  createdAt: number;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastStatus: RunStatus | null;
}

export interface RoutineRun {
  id: string;
  routineId: string;
  workspaceId: string | null;
  startedAt: number;
  finishedAt: number | null;
  status: RunStatus;
  summary: string | null;
}

export interface RoutineInput {
  id?: string | null;
  repoId: string;
  /** Blank = the first line of the prompt. */
  name: string;
  schedule: Schedule;
  action: RoutineAction;
  agent: AgentKind;
  model?: string | null;
  profile?: string | null;
  mode: RoutineMode;
  /** Bind a standing routine to an existing workspace (scheduling from the chat). */
  standingWorkspaceId?: string | null;
  enabled: boolean;
}

export interface UpdateFound {
  version: string;
  /** Release notes as written; plain text, never rendered. */
  notes: string | null;
  date: string | null;
}

export interface UpdateStatus {
  currentVersion: string;
  /** Whether this build was compiled with an update key. */
  available: boolean;
  enabled: boolean;
  found: UpdateFound | null;
  releasesUrl: string;
}

// Commands without a wrapper here (get_setting, set_setting, stop_session, workspace_summary,
// workspace_usage) are still registered in Rust: the e2e scripts call workspace_summary via raw invoke and the
// mobile bridge calls the others directly.
/** See `lib/toolbox/takeover.ts`. */
const orTakeOver = <T,>(workspaceId: string, send: () => Promise<T>, endTurn = false) =>
  asUser(send, (message) => confirmAction(message, "Take over"), () => invoke("toolbox_take_over", { workspaceId, endTurn }));

export const api = {
  startAttempts: (args: StartAttemptsArgs) => invoke<AttemptGroup>("start_attempts", { ...args }),
  attemptGroup: (id: string) => invoke<AttemptGroup>("attempt_group", { id }),
  compareAttempts: (aWs: string, bWs: string, path?: string) => invoke<string>("compare_attempts", { aWs, bWs, path }),
  pickAttempt: (groupId: string, workspaceId: string) => invoke<AttemptGroup>("pick_attempt", { groupId, workspaceId }),
  cancelAttempts: (groupId: string) => invoke<AttemptGroup>("cancel_attempts", { groupId }),
  agentModels: (agent: AgentKind, refresh = false) => invoke<ModelInfo[]>("agent_models", { agent, refresh }),
  agentCatalog: () => invoke<AgentEntry[]>("agent_catalog"),
  listRoutines: () => invoke<Routine[]>("list_routines"),
  saveRoutine: (input: RoutineInput) => invoke<Routine>("save_routine", { input }),
  deleteRoutine: (id: string) => invoke<void>("delete_routine", { id }),
  setRoutineEnabled: (id: string, enabled: boolean) => invoke<Routine>("set_routine_enabled", { id, enabled }),
  runRoutineNow: (id: string) => invoke<RoutineRun>("run_routine_now", { id }),
  routineRuns: (routineId: string, limit = 12) => invoke<RoutineRun[]>("routine_runs", { routineId, limit }),
  /** Next fire times (ms epoch) for the editor preview; rejects on an invalid schedule. */
  previewSchedule: (schedule: Schedule, count = 3) => invoke<number[]>("preview_schedule", { schedule, count }),
  listEditors: () => invoke<EditorInfo[]>("list_editors"),
  openInEditor: (path: string, editor?: string) => invoke<void>("open_in_editor", { path, editor: editor ?? null }),
  diagnostics: () => invoke<string>("copy_diagnostics"),
  problemReportDetails: (screen: string, openedFrom: string | null, theme: string) => invoke<string>("problem_report_details", { screen, openedFrom, theme }),
  problemReport: (happened: string, expected: string, details: string) => invoke<string>("problem_report", { happened, expected, details }),
  changeRecord: (workspaceId: string) => invoke<ChangeRecord>("change_record", { workspaceId }),
  saveChangeRecord: (workspaceId: string, destination: string) => invoke<string>("save_change_record", { workspaceId, destination }),
  updateStatus: () => invoke<UpdateStatus>("update_status"),
  updateCheck: () => invoke<UpdateStatus>("update_check"),
  updateInstall: (version: string) => invoke<void>("update_install", { version }),
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (patch: Partial<Settings>) => invoke<Settings>("update_settings", { patch }),
  localModelsStatus: () => invoke<LocalStatus>("local_models_status"),
  testLocalModel: (backend: "ollama" | "openaiCompat", model: string) => invoke<LocalTestResult>("test_local_model", { backend, model }),
  remoteStatus: () => invoke<RemoteStatus>("remote_status"),
  remotePairing: () => invoke<RemotePairing>("remote_pairing"),
  listTargets: () => invoke<Target[]>("list_targets"),
  saveTarget: (input: TargetInput, id?: string | null) => invoke<Target>("save_target", { id: id ?? null, input }),
  deleteTarget: (id: string) => invoke<void>("delete_target", { id }),
  testTarget: (id: string) => invoke<TargetTest>("test_target", { id }),
  remoteDevices: () => invoke<RemoteDevice[]>("remote_devices"),
  remoteRevoke: (id: string) => invoke<void>("remote_revoke", { id }),
  environmentInfo: (versionsOnly = false) => invoke<EnvironmentInfo>("environment_info", { versionsOnly }),
  /** "unknown" (old CLI, API key, other provider) never blocks anything. */
  agentSignInState: (agent: AgentKind) => invoke<"signedIn" | "signedOut" | "unknown">("agent_sign_in_state", { agent }),
  /** Opens the CLI's own login in a terminal; `opened` is false where the user has to run `command`. */
  agentSignIn: (agent: AgentKind) => invoke<{ opened: boolean; command: string }>("agent_sign_in", { agent }),
  /** Forgets a remembered sign-in failure, since signing in can happen outside Orbit. */
  agentSignInRetry: (agent: AgentKind) => invoke<void>("agent_sign_in_retry", { agent }),
  listArchivedWorkspaces: () => invoke<Workspace[]>("list_archived_workspaces"),
  restoreWorkspace: (id: string) => invoke<Workspace>("restore_workspace", { id }),
  cleanupMergedWorktrees: (dryRun: boolean) => invoke<CleanupCandidate[]>("cleanup_merged_worktrees", { dryRun }),
  listRepos: () => invoke<Repo[]>("list_repos"),
  /** Native folder dialog, opened by the backend; null when cancelled. */
  pickRepo: () => invoke<Repo | null>("pick_repo"),
  /** A new small repository to try Orbit on, added as a project. Never writes into an existing folder. */
  createSampleProject: () => invoke<Repo>("create_sample_project"),
  removeRepo: (repoId: string) => invoke<void>("remove_repo", { repoId }),
  setRepoTrusted: (repoId: string, trusted: boolean) => invoke<Repo>("set_repo_trusted", { repoId, trusted }),
  listWorkspaces: () => invoke<Workspace[]>("list_workspaces"),
  createWorkspace: (args: CreateWorkspaceArgs) => invoke<Workspace>("create_workspace", { ...args }),
  /** `planOnly`: this one message runs read-only, so the agent can only plan. */
  sendMessage: (id: string, text: string, images?: ImageRef[], files?: FileRef[], planOnly?: boolean) =>
    // Toolbox commands belong to the app, whichever box they were typed in.
    isToolboxCommand(text) ? Promise.reject(new Error("Type /toolbox commands in a workspace's chat box.")) : orTakeOver(id, () => invoke<void>("send_message", {
      id,
      text,
      ...(images && images.length > 0 ? { images } : {}),
      ...(files && files.length > 0 ? { files } : {}),
      ...(planOnly ? { planOnly } : {}),
    })),
  /** A clearer version of the draft from the utility model. Sends nothing. */
  improvePrompt: (repoId: string, text: string) => invoke<string>("improve_prompt", { repoId, text }),
  /** What the user typed earlier in this project's chats, newest first. */
  recentPrompts: (repoId: string) => invoke<string[]>("recent_prompts", { repoId }),
  /** Stores an attached non-image file (base64) and returns the reference to send. */
  saveFile: (workspaceId: string, name: string, data: string, mediaType: string) => invoke<FileRef>("save_file", { workspaceId, name, data, mediaType }),
  /** Stores a pasted/dropped image (base64, no data: prefix) and returns the reference to send. */
  saveImage: (workspaceId: string, data: string, mediaType: string) => invoke<ImageRef>("save_image", { workspaceId, data, mediaType }),
  /** A data: URL for an image the workspace may show. */
  readImage: (workspaceId: string, path: string) => invoke<string>("read_image", { workspaceId, path }),
  interrupt: (id: string) => invoke<void>("interrupt", { id }),
  changeModel: (id: string, model: string | null, effort: string | null) => invoke<Workspace>("change_workspace_model", { id, model, effort }),
  pinWorkspace: (id: string, pinned: boolean) => invoke<Workspace>("pin_workspace", { id, pinned }),
  renameWorkspace: (id: string, name: string) => invoke<void>("rename_workspace", { id, name }),
  /** Summarise the conversation to free context (`/compact`). */
  compactSession: (id: string) => orTakeOver(id, () => invoke<void>("compact_session", { id }), true),
  /** Fresh agent session in the same worktree; the old context is dropped. */
  newSessionWithBrief: (id: string) => orTakeOver(id, () => invoke<void>("new_session_with_brief", { id }), true),
  newSession: (id: string) => orTakeOver(id, () => invoke<void>("new_session", { id }), true),
  allWorkspaceUsage: () => invoke<WorkspaceUsage[]>("all_workspace_usage"),
  getRateLimits: () => invoke<RateLimits[]>("get_rate_limits"),
  usageReport: (sinceMs: number | null) => invoke<UsageReport>("usage_report", { sinceMs }),
  workspaceTurnPoints: (workspaceId: string) => invoke<TurnPoint[]>("workspace_turn_points", { workspaceId }),
  rewindPreview: (workspaceId: string, seq: number) => invoke<RewindPreview>("rewind_preview", { workspaceId, seq }),
  rewindWorkspace: (workspaceId: string, seq: number) => invoke<Workspace>("rewind_workspace", { workspaceId, seq }),
  branchFromTurn: (workspaceId: string, seq: number, name?: string) => invoke<Workspace>("branch_from_turn", { workspaceId, seq, name }),
  loadEvents: (id: string) => invoke<StoredEvent[]>("load_events", { id }),
  latestPlan: (workspaceId: string) => invoke<PlanEvent | null>("latest_plan", { workspaceId }),
  workspaceChanges: (id: string) => invoke<FileChange[]>("workspace_changes", { id }),
  archiveWorkspace: (id: string, removeWorktree: boolean, force = false) =>
    invoke<void>("archive_workspace", { id, removeWorktree, force }),
  runSkill: (id: string, skillId: string, args: string) => orTakeOver(id, () => invoke<void>("run_skill", { id, skillId, args })),
  getPins: () => invoke<string[]>("get_pins"),
  setPins: (pins: string[]) => invoke<void>("set_pins", { pins }),
  listMcpServers: () => invoke<McpServer[]>("list_mcp_servers"),
  saveMcpServer: (server: McpServer) => invoke<McpServer>("save_mcp_server", { server }),
  deleteMcpServer: (id: string) => invoke<void>("delete_mcp_server", { id }),
  testMcpServer: (server: McpServer) => invoke<McpServerInfo>("test_mcp_server", { server }),
  importClaudeMcp: () => invoke<McpServer[]>("import_claude_mcp"),
  setWorkspaceMcpServers: (id: string, disabled: string[]) => invoke<Workspace>("set_workspace_mcp_servers", { id, disabled }),
  listPacks: () => invoke<Pack[]>("list_packs"),
  listSkills: () => invoke<Skill[]>("list_skills"),
  listProfiles: (workspaceId?: string) => invoke<Profile[]>("list_profiles", { workspaceId }),
  setWorkspacePacks: (id: string, disabled: string[]) => invoke<Workspace>("set_workspace_packs", { id, disabled }),
  setPair: (workspaceId: string, on: boolean) => invoke<Settings>("set_pair", { workspaceId, on }),
  setWorkspaceProfile: (id: string, profile: string | null) => invoke<Workspace>("set_workspace_profile", { id, profile }),
  installPack: (url: string) => invoke<Pack>("install_pack", { url }),
  updatePack: (name: string) => invoke<void>("update_pack", { name }),
  removePack: (name: string) => invoke<void>("remove_pack", { name }),
  setPackEnabled: (name: string, enabled: boolean) => invoke<void>("set_pack_enabled", { name, enabled }),
  prStatus: (id: string) => invoke<PrStatus | null>("pr_status", { id }),
  /** `archived`: Orbit also archived the workspace and removed its worktree. */
  mergePr: (id: string, number: number) => invoke<{ archived: boolean }>("merge_pr", { id, number }),
  getRepoScripts: (repoId: string) => invoke<RepoScripts>("get_repo_scripts", { repoId }),
  setRepoScripts: (repoId: string, scripts: RepoScripts) => invoke<void>("set_repo_scripts", { repoId, scripts }),
  setPreviewTarget: (workspaceId: string, path: string, width: number) => invoke<void>("set_preview_target", { workspaceId, path, width }),
  startRun: (workspaceId: string) => invoke<number>("start_run", { workspaceId }),
  stopRun: (workspaceId: string) => invoke<void>("stop_run", { workspaceId }),
  runStatus: (workspaceId: string) => invoke<WorkspaceRunStatus>("run_status", { workspaceId }),
  waitForRun: (workspaceId: string) => invoke<boolean>("wait_for_run", { workspaceId }),
  addressComments: (id: string) => orTakeOver(id, () => invoke<void>("address_comments", { id })),
  stackPlan: (workspaceId: string) => invoke<StackPlan>("stack_plan", { workspaceId }),
  /** Rejects with a message starting `dirty:` when the tree has uncommitted changes and `commitFirst` is false. */
  stackCreate: (workspaceId: string, layers: StackPlanLayer[], commitFirst = false) => invoke<Stack>("stack_create", { workspaceId, layers, commitFirst }),
  stackStatus: (workspaceId: string) => invoke<Stack | null>("stack_status", { workspaceId }),
  stackRestack: (workspaceId: string) => invoke<Stack | null>("stack_restack", { workspaceId }),
  releasePlan: (repoId: string) => invoke<ReleaseInfo>("release_plan", { repoId }),
  /** Bumps, writes the changelog, commits and tags locally; pushes and creates the GitHub release only when `options` says so. */
  releaseApply: (repoId: string, version: string, notes: string, options: ReleaseOptions) => invoke<ReleaseResult>("release_apply", { repoId, version, notes, options }),
  releasePolish: (version: string, notes: string) => invoke<string>("release_polish", { version, notes }),
  stackResolve: (workspaceId: string) => orTakeOver(workspaceId, () => invoke<void>("stack_resolve", { workspaceId })),
  getRepoAutoAddress: (repoId: string) => invoke<AutoAddressMode | null>("get_repo_auto_address", { repoId }),
  setRepoAutoAddress: (repoId: string, mode: AutoAddressMode | null) => invoke<void>("set_repo_auto_address", { repoId, mode }),
  getCheckCommand: (repoId: string) => invoke<CheckCommandInfo>("get_check_command", { repoId }),
  setCheckCommand: (repoId: string, cmd: string | null) => invoke<void>("set_check_command", { repoId, cmd }),
  runChecks: (workspaceId: string) => invoke<CheckResult>("run_checks", { workspaceId }),
  /** The Ship gate: checks per `checksMode`, then squash save points. Run `shipkit:ship` only when `ok`. */
  prepareShip: (workspaceId: string, skipChecks = false) => orTakeOver(workspaceId, () => invoke<PrepareShip>("prepare_ship", { workspaceId, skipChecks }), true),
  runReview: (workspaceId: string) => invoke<Review>("run_review", { workspaceId }),
  latestReview: (workspaceId: string) => invoke<Review | null>("latest_review", { workspaceId }),
  postReview: (workspaceId: string) => invoke<void>("post_review", { workspaceId }),
  sendFindingsToAgent: (workspaceId: string, indices: number[]) => orTakeOver(workspaceId, () => invoke<void>("send_findings_to_agent", { workspaceId, indices })),
  simplifyState: (workspaceId: string) => invoke<SimplifyState>("simplify_state", { workspaceId }),
  /** Starts the read-only analysis; progress and the result arrive as `simplify` events. */
  simplifyFind: (workspaceId: string) => invoke<SimplifyState>("simplify_find", { workspaceId }),
  simplifyApply: (workspaceId: string, candidateIds: string[]) =>
    invoke<SimplifyState>("simplify_apply", { workspaceId, candidateIds }),
  simplifyCancel: (workspaceId: string) => invoke<SimplifyState>("simplify_cancel", { workspaceId }),
  undoLastTurn: (workspaceId: string) => invoke<void>("undo_last_turn", { workspaceId }),
  workspaceOverlaps: () => invoke<Overlap[]>("workspace_overlaps"),
  /** Recomputes the conflict forecast (cheap when no head moved). */
  conflictForecast: () => invoke<PairForecast[]>("conflict_forecast"),
  /** Stops a workspace waiting and returns its held prompt for the composer. */
  cancelWait: (id: string) => invoke<string | null>("cancel_wait", { id }),
  syncNow: (workspaceId: string) => invoke<Workspace>("sync_now", { workspaceId }),
  markPrReady: (id: string, number: number) => invoke<void>("mark_pr_ready", { id, number }),
  listAttachments: (workspaceId: string) => invoke<Attachment[]>("list_attachments", { workspaceId }),
  pickAttachFolder: (workspaceId: string) => invoke<Attachment | null>("pick_attach_folder", { workspaceId }),
  /** Only folders the backend knows or suggested; others go through pickAttachFolder. */
  attachFolder: (workspaceId: string, path: string) => invoke<Attachment>("attach_folder", { workspaceId, path }),
  detachFolder: (id: string) => invoke<void>("detach_folder", { id }),
  setAttachmentEditable: (id: string, editable: boolean) =>
    invoke<Attachment>("set_attachment_editable", { id, editable }),
  discoverRelated: (workspaceId: string) => invoke<Related[]>("discover_related", { workspaceId }),
  getRelatedDefaults: (repoId: string) => invoke<string[]>("get_related_defaults", { repoId }),
  setRelatedDefault: (repoId: string, path: string, enabled: boolean) =>
    invoke<void>("set_related_default", { repoId, path, enabled }),
  workspaceSummaries: () => invoke<Summary[]>("workspace_summaries"),
  markSeen: (id: string) => invoke<number>("mark_seen", { id }),
  dismissWorkspace: (id: string) => invoke<number>("dismiss_workspace", { id }),
  /** Hide a workspace from the inbox until `until` (ms epoch); 0 clears the snooze. */
  snoozeWorkspace: (id: string, until: number) => invoke<Workspace>("snooze_workspace", { id, until }),
  /** Rejects with "No GitHub remote…" when the repo isn't on GitHub. */
  listIssues: (repoId: string) => invoke<Issue[]>("list_issues", { repoId }),
  startIssue: (args: StartIssueArgs) => invoke<Workspace>("start_issue", { ...args }),
  /** `host/owner/repo` the branch is pushed to, or null without a hosted `origin`. */
  repoRemote: (workspaceId: string) => invoke<string | null>("repo_remote", { workspaceId }),
  issueUrl: (workspaceId: string) => invoke<string>("issue_url", { workspaceId }),
  integrationsStatus: () => invoke<IntegrationsStatus>("integrations_status"),
  /** Empty value clears the token. The UI never receives a token back, only set / last four. */
  integrationsSetSecret: (kind: SecretKind, value: string) => invoke<IntegrationsStatus>("integrations_set_secret", { kind, value }),
  integrationsTest: (kind: "linear" | "slack") => invoke<string>("integrations_test", { kind }),
  linearTeams: () => invoke<LinearTeam[]>("linear_teams"),
  linearListIssues: (filter: LinearFilter) => invoke<LinearIssue[]>("linear_list_issues", { filter }),
  startLinearIssue: (args: { repoId: string; identifier: string; profile: string; agent: AgentKind; model: string | null }) =>
    invoke<Workspace>("start_linear_issue", { ...args }),
  linearIssueUrl: (workspaceId: string) => invoke<string>("linear_issue_url", { workspaceId }),
  debugTextGuess: (text: string) => invoke<DebugGuess>("debug_text_guess", { text }),
  /** AI-generated follow-ups; slow (3-5s) and may reject. */
  suggestPrompts: (id: string, reason: string, offered: string[] = []) =>
    invoke<string[]>("suggest_prompts", { id, reason, offered }),
};

export interface ReviewFinding {
  path: string;
  line: number;
  severity: "bug" | "risk" | "nit";
  title: string;
  body: string;
}
export interface Review {
  workspaceId: string;
  prNumber: number;
  headSha: string;
  createdAt: number;
  summary: string;
  findings: ReviewFinding[];
}
export interface ReviewEvent {
  workspaceId: string;
  status: "running" | "done" | "failed";
  review?: Review | null;
  error?: string | null;
}

export interface ReviewState {
  status: "idle" | "running" | "done" | "failed";
  review: Review | null;
  error: string | null;
}

// ── Voice (src-tauri/src/voice/): Whisper transcription + model packs. Capture and speech live in the webview. ──
export type VoiceModelId = "tiny.en" | "base.en" | "small.en" | "kokoro";
export type VoiceModel = { id: VoiceModelId; kind: "stt" | "tts"; sizeBytes: number; installed: boolean };
/** `dropped`: the audio was judged not to be a message (cough, breath, noise hallucination); `text` is "" then. */
export type VoiceResult = { workspaceId: string; text: string; raw: string; dropped: boolean };
export type VoiceDownload = { id: VoiceModelId; received: number; total: number; done?: boolean; error?: string };
export type KokoroVoiceId = "af_heart" | "af_bella" | "af_nicole" | "am_michael" | "am_fenrir" | "am_puck" | "bf_emma" | "bm_george";

export const voiceApi = {
  models: () => invoke<VoiceModel[]>("voice_models"),
  /** Resolves when the download finishes; progress arrives as `voice-download` events. */
  download: (id: VoiceModelId) => invoke<void>("voice_download", { id }),
  cancelDownload: (id: VoiceModelId) => invoke<void>("voice_download_cancel", { id }),
  deleteModel: (id: VoiceModelId) => invoke<void>("voice_delete_model", { id }),
  /** `audio`: base64 of little-endian f32 PCM, 16 kHz mono. Errors with `no model: …` when Whisper is missing. */
  transcribe: (workspaceId: string, audio: string, mode: "dictate" | "handsfree") => invoke<VoiceResult>("voice_transcribe", { workspaceId, audio, mode }),
  /** One file of the Kokoro pack, relative to its folder (`model_quantized.onnx`, `us_gold.json`, `voices/af_heart.bin`). */
  file: (path: string) => invoke<ArrayBuffer>("voice_file", { path }),
};


// ── Review view (src-tauri/src/pr_review.rs). `repo` is always "owner/name". ──
export type ReviewQueueSource = "requested" | "mine" | "involves";
export interface PrRef {
  repo: string;
  number: number;
}
export interface ReviewQueueItem {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  updatedAt: string;
  isDraft: boolean;
  /** "" | "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" */
  reviewDecision: string;
  /** Every queue search that returned this PR. */
  sources: ReviewQueueSource[];
}
export type PrFileStatus = "added" | "modified" | "removed" | "renamed" | "copied" | "changed";
export interface PrFile {
  path: string;
  /** Set for renames and copies: the path on the base side. */
  previousPath: string | null;
  additions: number;
  deletions: number;
  status: PrFileStatus;
  /** GitHub's per-viewer "Viewed" checkbox. */
  viewed: boolean;
}
export interface PrComment {
  /** REST id (databaseId): the one replies use. */
  id: number;
  author: string;
  avatarUrl: string;
  body: string;
  createdAt: string;
  isMine: boolean;
}
/** "old" = the base side (GitHub LEFT), "new" = the head side (RIGHT). */
export type DiffSide = "old" | "new";
export interface PrThread {
  /** GraphQL node id: resolve/unresolve use it. */
  id: string;
  path: string;
  side: DiffSide;
  /** null when the thread is outdated and no longer maps onto the current diff. */
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  canResolve: boolean;
  comments: PrComment[];
}
export interface PrReviewSummary {
  id: string;
  author: string;
  avatarUrl: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
  body: string;
  submittedAt: string | null;
}
export interface PrTimelineComment {
  id: number;
  author: string;
  avatarUrl: string;
  body: string;
  createdAt: string;
}
export interface PrDetail {
  /** GraphQL node id of the PR (mark-viewed uses it). */
  id: string;
  repo: string;
  number: number;
  title: string;
  /** Markdown. */
  body: string;
  url: string;
  author: string;
  authorAvatarUrl: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  viewerLogin: string;
  /** GitHub refuses Approve / Request changes on your own PR. */
  viewerDidAuthor: boolean;
  headRef: string;
  baseRef: string;
  headSha: string;
  /** The diff's old side, as GitHub computes it (merge base of base and head). */
  mergeBaseSha: string;
  reviewDecision: string;
  mergeable: string;
  checks: PrStatus["checks"];
  createdAt: string;
  updatedAt: string;
  files: PrFile[];
  threads: PrThread[];
  reviews: PrReviewSummary[];
  comments: PrTimelineComment[];
  /** Head branch lives in a fork: a checkout can't push back to the PR. */
  isCrossRepository: boolean;
  /** "owner/name" of the head branch's repository. */
  headRepo: string;
  /** Oldest first. */
  commits: PrCommit[];
  /** Commit your latest submitted review was made against (null if you haven't reviewed). */
  viewerLastReviewSha: string | null;
  /** Your unsubmitted review on GitHub (also visible on github.com), with its comments. */
  pendingReview: PendingReview | null;
  requestedReviewers: string[];
  /** GitHub's suggestions, minus the ones already requested. */
  suggestedReviewers: string[];
  /** The Orbit repo whose GitHub remote is this PR's repo. */
  localRepoId: string | null;
  /** An Orbit workspace already on the PR's head branch. */
  workspaceId: string | null;
}
export interface PrCommit {
  oid: string;
  /** First line of the message. */
  message: string;
  author: string;
  committedAt: string;
  /** First parent; null for a root commit. */
  parentOid: string | null;
}
export interface PendingComment {
  /** GraphQL node id (edit/delete use it). */
  id: string;
  path: string;
  side: DiffSide;
  line: number;
  startLine: number | null;
  body: string;
}
export interface PendingReview {
  id: string;
  comments: PendingComment[];
}
export type MergeMethod = "squash" | "merge" | "rebase";
export type ReviewVerdict = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
/** A comment to post: `line` is the last line of the range, `startLine` its first (null = one line). */
export interface NewPrComment {
  path: string;
  side: DiffSide;
  line: number;
  startLine: number | null;
  body: string;
}
/** A local workspace's pending changes: everything in its worktree vs the merge base with its base branch. */
export interface LocalReview {
  workspaceId: string;
  root: string;
  baseSha: string;
  headSha: string;
  /** Uncommitted or untracked changes present. */
  dirty: boolean;
  files: FileChange[];
}

export const reviewApi = {
  /** Open PRs from the configured searches, newest first; rejects with a short plain reason when gh can't answer. */
  queue: () => invoke<ReviewQueueItem[]>("pr_review_queue"),
  /** Parses a PR URL, `owner/repo#12` or `#12` / `12` (the latter need `repoId`, resolved through its GitHub remote). */
  parseRef: (input: string, repoId: string | null) => invoke<PrRef>("pr_review_parse_ref", { input, repoId }),
  detail: (repo: string, number: number) => invoke<PrDetail>("pr_review_detail", { repo, number }),
  /** File text at a commit; null when absent there, binary, or over 1 MB. */
  file: (repo: string, sha: string, path: string) => invoke<string | null>("pr_review_file", { repo, sha, path }),
  /** Rejects with "stale: …" when the PR head moved past `commitId`. */
  submit: (repo: string, number: number, commitId: string, event: ReviewVerdict, body: string, comments: NewPrComment[]) =>
    invoke<void>("pr_review_submit", { repo, number, commitId, event, body, comments }),
  /** A single inline comment, posted at once (outside a review). */
  comment: (repo: string, number: number, commitId: string, comment: NewPrComment) =>
    invoke<void>("pr_review_comment", { repo, number, commitId, comment }),
  reply: (repo: string, number: number, commentId: number, body: string) =>
    invoke<void>("pr_review_reply", { repo, number, commentId, body }),
  resolve: (threadId: string, resolved: boolean) => invoke<void>("pr_review_resolve", { threadId, resolved }),
  viewed: (prId: string, path: string, viewed: boolean) => invoke<void>("pr_review_viewed", { prId, path, viewed }),
  /** A conversation (timeline) comment. */
  issueComment: (repo: string, number: number, body: string) => invoke<void>("pr_review_issue_comment", { repo, number, body }),
  /** Text per file comes from codeApi.fileAt(root, path, "base") and codeApi.readFile(root, path). */
  local: (workspaceId: string) => invoke<LocalReview>("local_review", { workspaceId }),
  /** Files changed between two commits of the PR (compare API), for "since your last review" and per-commit views. */
  rangeFiles: (repo: string, base: string, head: string) => invoke<PrFile[]>("pr_review_range_files", { repo, base, head }),
  /** Raw bytes at a commit as base64 (images); null when absent there or over 10 MB. */
  blob: (repo: string, sha: string, path: string) => invoke<string | null>("pr_review_blob", { repo, sha, path }),
  /** Raw bytes as base64: "old" = at the merge base, "new" = on disk. null when absent or over 10 MB. */
  localBlob: (workspaceId: string, path: string, side: DiffSide) => invoke<string | null>("local_review_blob", { workspaceId, path, side }),
  /** A workspace on the PR's head branch (same-repo PRs push back to it; forks get a local pr/<n>-… branch). Rejects with "Add owner/name to Orbit first" when no repo matches. */
  checkout: (repo: string, number: number, agent: AgentKind | null) => invoke<Workspace>("pr_review_checkout", { repo, number, agent }),
  /** `workspaceId` (the PR's local workspace, if any) gets the same after-merge steps as `mergePr`. */
  merge: (repo: string, number: number, method: MergeMethod, deleteBranch: boolean, workspaceId: string | null) =>
    invoke<{ archived: boolean }>("pr_review_merge", { repo, number, method, deleteBranch, workspaceId }),
  /** Draft → ready for review. */
  ready: (repo: string, number: number) => invoke<void>("pr_review_ready", { repo, number }),
  /** Also re-requests a review from someone who already reviewed. */
  requestReviewers: (repo: string, number: number, add: string[], remove: string[]) => invoke<void>("pr_review_request_reviewers", { repo, number, add, remove }),
  /** Adds a comment to your pending review on GitHub, starting one at `commitId` if needed. */
  draftAdd: (prId: string, commitId: string, comment: NewPrComment) => invoke<void>("pr_review_draft_add", { prId, commitId, comment }),
  draftEdit: (commentId: string, body: string) => invoke<void>("pr_review_draft_edit", { commentId, body }),
  draftDelete: (commentId: string) => invoke<void>("pr_review_draft_delete", { commentId }),
  /** Submits your pending review. Rejects with "stale: …" when the head moved past `commitId`. */
  submitPending: (repo: string, number: number, commitId: string, reviewId: string, event: ReviewVerdict, body: string) =>
    invoke<void>("pr_review_submit_pending", { repo, number, commitId, reviewId, event, body }),
  discardPending: (reviewId: string) => invoke<void>("pr_review_discard_pending", { reviewId }),
};

export const events = {
  /** A failure with no command to return it to, such as a transcript write during a turn. */
  onAppError: (cb: (message: string) => void): Promise<UnlistenFn> => listen<string>("app-error", (e) => cb(e.payload)),
  onUpdateFound: (cb: (found: UpdateFound) => void): Promise<UnlistenFn> => listen<UpdateFound>("update-found", (e) => cb(e.payload)),
  onForecast: (cb: (pairs: PairForecast[]) => void): Promise<UnlistenFn> => listen<PairForecast[]>("forecast", (e) => cb(e.payload)),
  onGoalChanged: (cb: (goal: Goal) => void): Promise<UnlistenFn> => listen<Goal>("goal-changed", (e) => cb(e.payload)),
  onSettingsChanged: (cb: (settings: Settings) => void): Promise<UnlistenFn> => listen<Settings>("settings-changed", (e) => cb(e.payload)),
  onVoiceDownload: (cb: (d: VoiceDownload) => void): Promise<UnlistenFn> => listen<VoiceDownload>("voice-download", (e) => cb(e.payload)),
  onRateLimits: (cb: (limits: RateLimits) => void): Promise<UnlistenFn> =>
    listen<RateLimits>("rate-limits", (e) => cb(e.payload)),
  onAttempts: (cb: (group: AttemptGroup) => void): Promise<UnlistenFn> => listen<AttemptGroup>("attempts", (e) => cb(e.payload)),
  onAgentEvent: (cb: (p: AgentEventPayload) => void): Promise<UnlistenFn> =>
    listen<AgentEventPayload>("agent-event", (e) => cb(e.payload)),
  onWorkspace: (cb: (w: Workspace) => void): Promise<UnlistenFn> =>
    listen<Workspace>("workspace", (e) => cb(e.payload)),
  /** The backend archived a workspace itself (a quiet routine run). */
  onWorkspaceArchived: (cb: (id: string) => void): Promise<UnlistenFn> =>
    listen<string>("workspace-archived", (e) => cb(e.payload)),
  /** Routines or their runs changed (a run started or finished, a one-off switched itself off). */
  onRoutinesChanged: (cb: () => void): Promise<UnlistenFn> => listen("routines-changed", () => cb()),
  onWorkspaceSetup: (cb: (event: WorkspaceSetupEvent) => void): Promise<UnlistenFn> => listen<WorkspaceSetupEvent>("workspace-setup", (e) => cb(e.payload)),
  onWorkspaceRun: (cb: (event: WorkspaceRunEvent) => void): Promise<UnlistenFn> => listen<WorkspaceRunEvent>("workspace-run", (e) => cb(e.payload)),
  onReview: (cb: (event: ReviewEvent) => void): Promise<UnlistenFn> =>
    listen<ReviewEvent>("review", (e) => cb(e.payload)),
  onReleaseProgress: (cb: (e: { repoId: string; step: string }) => void): Promise<UnlistenFn> =>
    listen<{ repoId: string; step: string }>("release-progress", (e) => cb(e.payload)),
  onSimplify: (cb: (s: SimplifyState) => void): Promise<UnlistenFn> =>
    listen<SimplifyState>("simplify", (e) => cb(e.payload)),
};

// ── Orbit Code (the Code view: editor, terminal, search). Rust: src-tauri/src/code/. ──
// Every `rel` is a forward-slash path relative to `root`; the backend rejects paths that resolve outside it.

export interface DirEntry {
  name: string;
  /** Relative to root, forward slashes. */
  rel: string;
  dir: boolean;
  /** Matched by .gitignore (shown dimmed). */
  ignored: boolean;
  size: number;
}

export interface FileContent {
  /** null when `binary` or `tooLarge`. */
  text: string | null;
  /** ms epoch; pass back to `writeFile` as `expectedMtime`. */
  mtime: number;
  size: number;
  binary: boolean;
  /** Over 5 MB. */
  tooLarge: boolean;
}

export interface SearchOptions {
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Comma-separated globs, e.g. "src/**,*.rs". Empty = everything not gitignored. */
  include: string;
  exclude: string;
}

export interface SearchMatch {
  rel: string;
  /** 1-based. */
  line: number;
  /** 0-based UTF-16 column range within `text`. */
  start: number;
  end: number;
  /** The line's text, trimmed to 300 chars. */
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  /** Hit the 2,000-match cap. */
  truncated: boolean;
  /** Echoes the request's generation; drop results older than the latest request. */
  generation: number;
}

export interface CodeFsEvent {
  root: string;
  /** Changed paths, relative to root. */
  paths: string[];
  kind: "create" | "modify" | "remove" | "rename" | "other";
}

export interface PtyData {
  id: string;
  data: string;
}

export interface PtyExit {
  id: string;
  code: number | null;
}

/** Writing failed because the file changed on disk since `expectedMtime`. The error string starts with this. */
export const CONFLICT_PREFIX = "conflict:";

export const codeApi = {
  /** Native folder dialog opened by Rust, which also approves the folder. */
  pickFolder: () => invoke<string | null>("code_pick_folder"),
  listDir: (root: string, rel: string) => invoke<DirEntry[]>("code_list_dir", { root, rel }),
  readFile: (root: string, rel: string) => invoke<FileContent>("code_read_file", { root, rel }),
  /** Returns the new mtime. Rejects with `conflict: …` when `expectedMtime` is stale; pass null to overwrite. */
  writeFile: (root: string, rel: string, text: string, expectedMtime: number | null) =>
    invoke<number>("code_write_file", { root, rel, text, expectedMtime }),
  create: (root: string, rel: string, dir: boolean) => invoke<void>("code_create", { root, rel, dir }),
  rename: (root: string, from: string, to: string) => invoke<void>("code_rename", { root, from, to }),
  /** Moves to the recycle bin. */
  remove: (root: string, rel: string) => invoke<void>("code_delete", { root, rel }),
  /** Ref-counted; changes arrive as `code-fs` events. */
  watch: (root: string) => invoke<void>("code_watch", { root }),
  unwatch: (root: string) => invoke<void>("code_unwatch", { root }),
  search: (root: string, query: string, options: SearchOptions, generation: number) =>
    invoke<SearchResult>("code_search", { root, query, options, generation }),
  /** Every non-ignored file under root (for quick open), capped at 20,000. */
  listFiles: (root: string) => invoke<string[]>("code_list_files", { root }),
  /** File content at a git revision: "HEAD" or "base" (merge-base with the repo's base branch). null if absent there. */
  fileAt: (root: string, rel: string, rev: "HEAD" | "base") => invoke<string | null>("code_file_at", { root, rel, rev }),
};

export const ptyApi = {
  /** Starts the configured shell in `cwd`; returns the terminal id. */
  open: (cwd: string, cols: number, rows: number) => invoke<string>("pty_open", { cwd, cols, rows }),
  write: (id: string, data: string) => invoke<void>("pty_write", { id, data }),
  resize: (id: string, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows }),
  close: (id: string) => invoke<void>("pty_close", { id }),
};

export const codeEvents = {
  onFs: (cb: (e: CodeFsEvent) => void): Promise<UnlistenFn> => listen<CodeFsEvent>("code-fs", (e) => cb(e.payload)),
  onPtyData: (cb: (e: PtyData) => void): Promise<UnlistenFn> => listen<PtyData>("pty-data", (e) => cb(e.payload)),
  onPtyExit: (cb: (e: PtyExit) => void): Promise<UnlistenFn> => listen<PtyExit>("pty-exit", (e) => cb(e.payload)),
};


export interface MemoryProposal {
  id: string;
  scope: "user" | "repo";
  repoId: string | null;
  workspaceId: string | null;
  text: string;
  reason: string;
  status: "pending" | "accepted" | "rejected";
  createdAt: number;
  decidedAt: number | null;
}

export const memoryApi = {
  get: (scope: "user" | "repo", repoId?: string) => invoke<string>("memory_get", { scope, repoId }),
  set: (scope: "user" | "repo", repoId: string | undefined, text: string) => invoke<void>("memory_set", { scope, repoId, text }),
  proposals: (repoId?: string) => invoke<MemoryProposal[]>("memory_proposals", { repoId }),
  accept: (id: string, text?: string) => invoke<void>("memory_accept", { id, text }),
  reject: (id: string) => invoke<void>("memory_reject", { id }),
};

/** Persistent objective driven by Orbit after each completed agent turn. */
export interface GoalCheck { command: string; ok: boolean; tail: string }
export interface TurnSig { failingHash: number | null; tools: string[]; toolSequence: string[]; changedFiles: boolean; error: boolean }
export interface Goal {
  id: string; workspaceId: string; objective: string; checks: string[];
  testFirst: boolean; phase: "test" | "implement"; startSha: string | null; redSha: string | null; redTail: string | null; redFiles: string[]; testWarningSent: boolean;
  maxTurns: number; maxTokens: number | null; maxMinutes: number | null;
  status: "running" | "paused" | "done" | "stuck" | "budget" | "blocked" | "stopped" | "failed";
  reason: string | null; turnsUsed: number; tokensUsed: number;
  startedAt: number; updatedAt: number; lastCheck: GoalCheck[] | null; history: TurnSig[];
}
export const goalApi = {
  start: (workspaceId: string, objective: string, checks: string[] = [], maxTurns?: number, maxTokens?: number, maxMinutes?: number, testFirst = false) => orTakeOver(workspaceId, () => invoke<Goal>("goal_start", { workspaceId, objective, checks, maxTurns, maxTokens, maxMinutes, testFirst }), true),
  pause: (id: string) => invoke<Goal>("goal_pause", { id }),
  resume: (id: string, extraTurns?: number) => invoke<Goal>("goal_resume", { id, extraTurns }),
  stop: (id: string) => invoke<Goal>("goal_stop", { id }),
  get: (workspaceId: string) => invoke<Goal | null>("goal_get", { workspaceId }),
  list: () => invoke<Goal[]>("goals_list"),
};


export type OrchestrationStatus = "planning" | "proposed" | "paused" | "running" | "merging" | "done" | "failed" | "cancelled";
export type OrchestrationPartStatus = "waiting" | "running" | "review" | "reviewing" | "merging" | "merged" | "failed" | "cancelled";
export interface OrchestrationPart {
  id: string; idx: number; title: string; brief: string; agent: AgentKind; model: string | null;
  dependsOn: number[]; files: string[]; checks: string[]; workspaceId: string | null;
  status: OrchestrationPartStatus; reason: string | null; mergedSha: string | null; attempts: number;
  baseSha: string | null; reviewerWorkspaceId: string | null; reviewVerdict: string | null; reviewFindings: string[]; reviewRounds: number;
  createdAt: number; updatedAt: number;
}
export interface OrchestrationView {
  id: string; repoId: string; leadWorkspaceId: string; prompt: string; summary: string;
  status: OrchestrationStatus; createdAt: number; updatedAt: number; error: string | null;
  parts: OrchestrationPart[]; overlaps: [number, number, string][];
}
export type OrchestrationPartInput = Pick<OrchestrationPart, "title" | "brief" | "agent" | "dependsOn" | "files" | "checks"> & { model?: string | null; why?: string };
export const orchestratorApi = {
  plan: (repoId: string, prompt: string) => invoke<OrchestrationView>("orchestrate_plan", { repoId, prompt }),
  edit: (id: string, parts: OrchestrationPartInput[]) => invoke<OrchestrationView>("orchestrate_edit", { id, parts }),
  start: (id: string) => invoke<OrchestrationView>("orchestrate_start", { id }),
  cancel: (id: string) => invoke<OrchestrationView>("orchestrate_cancel", { id }),
  retryPart: (id: string, partIdx: number) => invoke<OrchestrationView>("orchestrate_retry_part", { id, partIdx }),
  get: (id: string) => invoke<OrchestrationView>("orchestration_get", { id }),
  list: (repoId?: string) => invoke<OrchestrationView[]>("orchestrations_list", { repoId }),
  forWorkspace: (workspaceId: string) => invoke<OrchestrationView | null>("orchestration_for_workspace", { workspaceId }),
  onChanged: (cb: (orchestration: OrchestrationView) => void): Promise<UnlistenFn> => listen<OrchestrationView>("orchestration-changed", e => cb(e.payload)),
};

/** A saved prompt with blanks: `{{name}}` or `{{name:default}}`. */
export interface Template {
  id: string; name: string; body: string;
  agent: AgentKind | null; model: string | null; profile: string | null;
  runAsGoal: boolean; goalChecks: string[];
  createdAt: number; updatedAt: number;
}
export interface TemplateInput {
  id?: string | null; name: string; body: string;
  agent?: AgentKind | null; model?: string | null; profile?: string | null;
  runAsGoal?: boolean; goalChecks?: string[];
}
export type BacklogStatus = "queued" | "started" | "done" | "dropped";
export interface BacklogItem {
  id: string; repoId: string;
  /** What gets sent: the filled-in text when the item came from a template. */
  text: string;
  templateId: string | null; values: Record<string, string>;
  agent: AgentKind | null; model: string | null; runAsGoal: boolean;
  priority: number; status: BacklogStatus; workspaceId: string | null;
  createdAt: number; startedAt: number | null;
}
export interface BacklogInput {
  repoId: string; text?: string | null; templateId?: string | null; values?: Record<string, string>;
  agent?: AgentKind | null; model?: string | null; runAsGoal?: boolean | null;
}
/** Something saved about a task. One without a row has nothing saved; `Workspace.taskId` says which chats are in it. */
export interface TaskRow { id: string; goal: string | null; waitsOn: string | null }
/** Turns that ended in a chat since you last had it open. */
export interface ChatNews { workspaceId: string; finished: number; failed: number; lastError: string | null }
export const taskApi = {
  news: () => invoke<ChatNews[]>("chat_news"),
  list: () => invoke<TaskRow[]>("tasks_list"),
  /** An empty goal goes back to the first thing that was asked. */
  setGoal: (id: string, goal: string) => invoke<void>("task_set_goal", { id, goal }),
  setWaitsOn: (id: string, other: string | null) => invoke<void>("task_set_waits_on", { id, other }),
  /** `goal`: what the task shows now, kept so it outlives the chat it came from. */
  addChats: (id: string, workspaceIds: string[], goal?: string) => invoke<void>("task_add_chats", { id, workspaceIds, goal: goal ?? null }),
  /** How many tasks wait for you, so Orbit can hold work it would start by itself. */
  waiting: (count: number) => invoke<void>("tasks_waiting", { count }),
  separate: (workspaceId: string) => invoke<void>("task_separate_chat", { workspaceId }),
  onChanged: (cb: () => void): Promise<UnlistenFn> => listen("tasks-changed", () => cb()),
};
export const templateApi = {
  list: () => invoke<Template[]>("template_list"),
  save: (input: TemplateInput) => invoke<Template>("template_save", { input }),
  remove: (id: string) => invoke<void>("template_delete", { id }),
};
// ── Approvals: risky agent actions that wait for you (Rust: approvals.rs). ──

export type ApprovalRuleKind = "command" | "path" | "outsideWorktree" | "network" | "gitForce";
export type ApprovalRuleAction = "ask" | "deny" | "allow";
/** `pattern` is a regex for `command`, a glob for `path`, and ignored by the built-in kinds. */
export interface ApprovalRule {
  kind: ApprovalRuleKind;
  pattern: string;
  action: ApprovalRuleAction;
}
export interface Approval {
  id: string;
  workspaceId: string;
  agent: AgentKind;
  /** `command` or `write`. */
  kind: "command" | "write" | "tool";
  summary: string;
  detail: { tool?: string; why?: string; suggestedPattern?: string };
  rule: string;
  status: "pending" | "allowed" | "denied" | "expired";
  note: string | null;
  createdAt: number;
  decidedAt: number | null;
}
export type ApprovalDecision = "allow" | "deny" | "always";

export const approvalsApi = {
  /** Pending approvals across all workspaces, oldest first. */
  list: () => invoke<Approval[]>("approvals_list"),
  /** `always` also adds an allow rule from `pattern` (default: the suggested one). `note` is shown to the agent on deny. */
  decide: (id: string, decision: ApprovalDecision, note?: string, pattern?: string) => invoke<void>("approval_decide", { id, decision, note, pattern }),
  defaultRules: () => invoke<ApprovalRule[]>("approval_default_rules"),
  onChanged: async (cb: () => void): Promise<UnlistenFn> => {
    const unlisten = await Promise.all([listen("approval-requested", () => cb()), listen("approval-resolved", () => cb())]);
    return () => unlisten.forEach((u) => u());
  },
};

// Board and Backlog share one app-lifetime native listener. Only mounted views
// receive updates, including across rapid view changes or StrictMode remounts.
const backlogWatchers = new Set<() => void>();
let backlogListener: Promise<UnlistenFn> | undefined;
async function watchBacklog(cb: () => void): Promise<UnlistenFn> {
  backlogWatchers.add(cb);
  try {
    backlogListener ??= listen("backlog-changed", () => {
      for (const notify of backlogWatchers) notify();
    });
    await backlogListener;
  } catch (error) {
    backlogWatchers.delete(cb);
    backlogListener = undefined;
    throw error;
  }
  return () => { backlogWatchers.delete(cb); };
}

export const backlogApi = {
  list: (repoId?: string) => invoke<BacklogItem[]>("backlog_list", { repoId }),
  add: (input: BacklogInput) => invoke<BacklogItem>("backlog_add", { input }),
  edit: (id: string, text: string, agent: AgentKind | null, model: string | null, runAsGoal: boolean) => invoke<BacklogItem>("backlog_edit", { id, text, agent, model, runAsGoal }),
  reorder: (repoId: string, ids: string[]) => invoke<BacklogItem[]>("backlog_reorder", { repoId, ids }),
  drop: (id: string) => invoke<void>("backlog_drop", { id }),
  startNow: (id: string) => invoke<Workspace>("backlog_start_now", { id }),
  onChanged: watchBacklog,
};

export interface TranscriptFilters { repo?: string; agent?: string; kind?: string; since?: number }
export interface TranscriptHit { workspaceId: string; workspaceName: string; archived: boolean; seq: number; kind: string; snippet: string; ts: number }
/** What Orbit stored about a chat's change (change_record.rs). The fields the window reads. */
export interface ChangeRecord {
  chat: string;
  rows: { key: "plan" | "tested" | "reviewed" | "decisions" | "approved"; state: "check" | "none" | "bad"; text: string }[];
  open: string[];
  empty: boolean;
  prText: string;
}
export interface ExportRunOptions { includeDiffs: boolean; includeToolOutput: boolean; redactPaths: boolean; destination?: string }
export const historyApi = {
  search: (query: string, filters: TranscriptFilters = {}) => invoke<TranscriptHit[]>("search_transcripts", { query, filters }),
  fileAtCommit: (root: string, rel: string, sha: string) => invoke<string | null>("code_file_at_commit", { root, rel, sha }),
  changes: (root: string, sha: string, previous?: string, rel?: string) => invoke<{ files: string[]; diff: string }>("code_turn_changes", { root, sha, previous: previous ?? null, rel: rel ?? null }),
  exportRun: (workspaceId: string, options: ExportRunOptions) => invoke<string>("export_run", { workspaceId, options }),
};

// ---- Agent Toolbox (src-tauri/src/toolbox) ----

export type Severity = "critical" | "high" | "medium" | "low" | "nit";
export type HandoffAction = "draftPr" | "commitLocal" | "fixRemaining" | "followUp";
export interface ToolboxStage { agent: AgentKind; model: string | null; effort?: string | null; instructions: string }
export interface ToolboxLane { id: string; enabled: boolean; prompt: string; agent: AgentKind | null; model: string | null; effort?: string | null }
export interface Toolbox {
  id: string;
  name: string;
  version: number;
  builtin: boolean;
  guidance: string;
  context: { includeFiles: string[]; excludeGlobs: string[] };
  planner: ToolboxStage;
  implementer: ToolboxStage;
  /** The implementer also gets the connectors of the user's Claude setup. Left out when off. */
  useConnectedApps?: boolean;
  environment: { setup: string[]; test: string[]; teardown: string[]; timeoutSeconds: number; retryFailedOnce: boolean };
  lanes: ToolboxLane[];
  loop: { stopThreshold: "none" | "nit" | "low" | "medium"; maxIterations: number; reReview: "targeted" | "full"; maxTokens: number | null; maxMinutes: number | null };
  onFailure: "pause" | "wipBranch" | "rollback";
  handoff: { actions: HandoffAction[]; conventionalCommits: boolean };
  commandDenylist: string[];
}

/** Choices for one run, over the toolbox it starts from. */
export interface RunOptions {
  stopThreshold: Toolbox["loop"]["stopThreshold"];
  maxIterations: number;
  maxTokens: number | null;
  maxMinutes: number | null;
  lanes: string[];
  extraCheck: string;
  planner: { agent: AgentKind; model: string | null; effort?: string | null };
  implementer: { agent: AgentKind; model: string | null; effort?: string | null };
  useConnectedApps: boolean;
  test: string[];
}

export type RunState = "planning" | "awaitingApproval" | "preflight" | "implementing" | "testing" | "reviewing" | "handoff" | "escaped" | "stopped" | "complete" | "failed" | "interrupted";
export interface ToolboxPlan { summary: string; filesToModify: string[]; steps: string[]; risks: string[]; markdown: string }
export interface ToolboxFinding {
  signature: string;
  lane: string;
  severity: Severity;
  file: string;
  line: number | null;
  title: string;
  description: string;
  suggestedFix: string | null;
  status: "open" | "fixed";
}
export interface LaneRun {
  id: string;
  status: "queued" | "running" | "passed" | "findings" | "skipped" | "failed";
  summary: string | null;
  counts: Record<Severity, number>;
}
export interface ToolboxRun {
  id: string;
  repoId: string;
  workspaceId: string | null;
  toolboxId: string;
  toolboxName: string;
  task: string;
  state: RunState;
  resumeFrom: RunState | null;
  iteration: number;
  maxIterations: number;
  plan: ToolboxPlan | null;
  lanes: LaneRun[];
  findings: ToolboxFinding[];
  tests: { ok: boolean; command: string; tail: string } | null;
  tokensUsed: number;
  /** `tokensUsed` by step. A run from an older version has less here than it used. */
  tokensByStep: { planning: number; writing: number; reviewing: number; shipping: number };
  /** The planning, writing and reviewer calls that completed; empty for runs from an older version. */
  calls: { step: "planning" | "writing" | "reviewing"; agent: AgentKind; tokens: number }[];
  maxTokens: number | null;
  activeSeconds: number;
  maxMinutes: number | null;
  additions: number;
  deletions: number;
  files: number;
  reason: string | null;
  prUrl: string | null;
  createdAt: number;
  updatedAt: number;
  /** The finish actions allowed right now; the engine decides, the UI only draws them. */
  actions: HandoffAction[];
  canResume: boolean;
  /** The plan's markdown (what the implementer reads) says something other than its fields. */
  markdownDiffers: boolean
  /** A draft PR is being opened: the state stays as it was, but the run is at work. */
  shipping: boolean;
  /** The agent to sign in to, when the run failed for want of it. */
  signIn?: "claude" | "codex" | null;
}
export interface ToolboxResolution {
  toolbox: Toolbox;
  source: "override" | "project" | "binding" | "template";
  commands: string[];
  commandsApproved: boolean;
  commandsHash: string;
  problem: string | null;
  warnings: string[];
  /** Why a built-in toolbox has these test commands. */
  testNotes: string[];
  /** The project's check command, to offer as a test command. */
  checkCommand: string | null;
}

export const toolboxApi = {
  list: () => invoke<Toolbox[]>("toolbox_list"),
  save: (toolbox: Toolbox) => invoke<Toolbox>("toolbox_save", { toolbox }),
  delete: (id: string) => invoke<void>("toolbox_delete", { id }),
  validate: (toolbox: Toolbox) => invoke<string[]>("toolbox_validate", { toolbox }),
  import: (yaml: string) => invoke<Toolbox & { warnings: string[] }>("toolbox_import", { yaml }),
  export: (id: string) => invoke<string>("toolbox_export", { id }),
  saveText: (name: string, text: string) => invoke<boolean>("toolbox_save_text", { name, text }),
  /** The text of a .yaml file the user picks in a native dialog; null when they pick none. */
  openText: () => invoke<string | null>("toolbox_open_text"),
  bind: (repoId: string, toolboxId: string | null) => invoke<void>("toolbox_bind", { repoId, toolboxId }),
  resolve: (repoId: string, toolboxId?: string | null) => invoke<ToolboxResolution>("toolbox_resolve", { repoId, toolboxId: toolboxId ?? null }),
  approve: (repoId: string, hash: string) => invoke<ToolboxResolution>("toolbox_approve_commands", { repoId, hash }),
  /** `anyway` (here, implement and resume) skips the signed-out check for this one call. */
  plan: (repoId: string, task: string, toolboxId?: string | null, options?: RunOptions | null, anyway = false) =>
    invoke<ToolboxRun>("toolbox_plan", { repoId, task, toolboxId: toolboxId ?? null, options: options ?? null, anyway }),
  planSave: (runId: string, plan: ToolboxPlan) => invoke<ToolboxRun>("toolbox_plan_save", { runId, plan }),
  implement: (runId: string, anyway = false) => invoke<void>("toolbox_implement", { runId, anyway }),
  takeOver: (workspaceId: string, endTurn = false) => invoke<void>("toolbox_take_over", { workspaceId, endTurn }),
  stop: (runId: string) => invoke<void>("toolbox_stop", { runId }),
  resume: (runId: string, anyway = false) => invoke<void>("toolbox_resume", { runId, anyway }),
  runs: (repoId?: string) => invoke<ToolboxRun[]>("toolbox_runs", { repoId: repoId ?? null }),
  finish: (runId: string, action: HandoffAction, text?: string) => invoke<ToolboxRun>("toolbox_finish", { runId, action, text: text ?? null }),
  dismiss: (runId: string) => invoke<void>("toolbox_dismiss", { runId }),
  /** The run's toolbox and the size of the files its plan names, for the estimate of what is left. */
  planSize: (runId: string) => invoke<{ toolbox: Toolbox; bytes: number; newFiles: number }>("toolbox_plan_size", { runId }),
  onRun: (cb: (run: ToolboxRun) => void): Promise<UnlistenFn> => listen<ToolboxRun>("toolbox-run", (e) => cb(e.payload)),
  onOutput: (cb: (p: { runId: string; line: string }) => void): Promise<UnlistenFn> =>
    listen<{ runId: string; line: string }>("toolbox-output", (e) => cb(e.payload)),
};
