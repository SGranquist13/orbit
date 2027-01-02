import { agentLabel, CORE_AGENTS, offeredAgents } from "../lib/agents";
import { isOnScreen } from "../lib/attention";
import { doing } from "../lib/chatText";
import { actionFailure, afterSuccess, errorDetail } from "../lib/actionErrors";
import { optimisticSettings } from "../lib/secrets";
import { startScriptEvents } from "./scripts";
import { archiveWithWorktree } from "../lib/archive";
import { pruneDrafts, removeDraft } from "../lib/drafts";
import { create } from "zustand";
import { transcriptLoader } from "../lib/transcriptLoad";
import {
  api, approvalsApi, goalApi, orchestratorApi, templateApi,
  type Approval,
  type ApprovalDecision,
  type Template,
  type OrchestrationView,
  type Goal,
  type AttemptGroup,
  type AgentEntry,
  type AgentKind,
  type RateLimits,
  type ModelInfo,
  events,
  type AgentEvent,
  type AgentEventPayload,
  type Attachment,
  type Overlap,
  type PairForecast,
  type FileChange,
  type Pack,
  type PrStatus,
  type PlanEvent,
  type Profile,
  type Related,
  type Repo,
  type Routine,
  type Settings,
  type SimplifyState,
  type Skill,
  type StoredEvent,
  type Summary,
  type Workspace,
  type WorkspaceUsage,
} from "../lib/ipc";
import type { ReviewState, UpdateStatus } from "../lib/ipc";
import { confirmTakeover } from "./toolbox";
import { NOT_SENT } from "../lib/toolbox/takeover";
import { confirmAction } from "../lib/confirm";
import { samePath } from "../lib/code/agentEdits";
import { applyUsage } from "../lib/usage";

export type RoutinesTab = "routines" | "backlog";
export type PluginTab = "Skills" | "MCP servers" | "Installed packs";
export type View = "plugins" | "memory" | "code" | "workspace" | "inbox" | "issues" | "settings" | "routines" | "attempts" | "review" | "tasks" | "toolbox";

interface AppState {
  orchestrations: Record<string, OrchestrationView>;
  upsertOrchestration: (o: OrchestrationView) => void;
  newOrchestration: boolean;
  openNewOrchestration: () => void;
  repos: Repo[];
  workspaces: Workspace[];
  goals: Record<string, Goal>;
  refreshGoals: () => Promise<void>;
  selectedId: string | null;
  /** Persisted transcript per workspace, loaded lazily on first open. */
  transcripts: Record<string, StoredEvent[]>;
  /** In-flight streamed text per workspace, cleared when the final message lands. */
  live: Record<string, string>;
  /** The agent's current plan per workspace (undefined = not fetched, null = none). */
  plans: Record<string, PlanEvent | null>;
  ensurePlan: (id: string) => void;
  changes: Record<string, FileChange[]>;
  /** Live digest of each workspace's event log; drives unread dots and the inbox. */
  summaries: Record<string, Summary>;
  /** Token/cost/context digest per workspace, kept current from `usage` events. */
  usage: Record<string, WorkspaceUsage>;
  /** Latest plan-limit windows per agent (5-hour, weekly), seeded at startup and kept live. */
  rateLimits: Partial<Record<AgentKind, RateLimits>>;
  view: View;
  routines: Routine[];
  /** Bumped whenever routines or their runs change, so open views refetch history. */
  routinesTick: number;
  /** Routine open in the editor: its id, "new" for a blank draft, or null. */
  selectedRoutine: string | null;
  /** Which tab of the Routines view is showing. */
  routinesTab: RoutinesTab;
  /** Repo whose backlog the Backlog tab shows. */
  backlogRepo: string | null;
  /** Saved prompts with blanks (Settings > Templates, the new-workspace dialog, the composer's #). */
  templates: Template[];
  /** Agent actions held for your answer (approvals mode), oldest first. */
  approvals: Approval[];
  refreshApprovals: () => Promise<void>;
  /** Answers a held action; false (with the error shown) when it fails. */
  decideApproval: (id: string, decision: ApprovalDecision, note?: string, pattern?: string) => Promise<boolean>;
  /** "Schedule message" popover next to the composer. */
  scheduleOpen: boolean;
  /** The view to return to when settings closes. */
  previousView: View;
  /** Typed app settings; null until loaded (consumers fall back to defaults). */
  settingsSection: string | null;
  settings: Settings | null;
  agentModels: Partial<Record<AgentKind, ModelInfo[]>>;
  /** Every agent Orbit knows and whether it is on this PC. Empty until looked up. */
  agents: AgentEntry[];
  loadAgents: () => Promise<void>;
  /** One agent's models, if they aren't here yet. */
  loadAgentModels: (agent: AgentKind) => Promise<void>;
  modelsLoading: boolean;
  loadModels: (refresh?: boolean) => Promise<void>;
  /** undefined = not fetched yet, null = no PR for the branch. */
  prs: Record<string, PrStatus | null | undefined>;
  prErrors: Record<string, string | undefined>;
  /** Folders attached to each workspace (loaded when it is selected, refetched after changes). */
  attachments: Record<string, Attachment[]>;
  /** Unattached related projects found per workspace; a cache, never blocks the UI. */
  related: Record<string, Related[]>;
  /** "Always attach" folders per repo. */
  relatedDefaults: Record<string, string[]>;
  /** Related-projects popover in the chat header. */
  relatedOpen: boolean;
  packs: Pack[];
  skills: Skill[];
  profiles: Profile[];
  pins: string[];
  savingPins: boolean;
  savePins: (pins: string[]) => Promise<void>;
  newWorkspaceOpen: boolean;
  /** Best of N: attempt groups by id, the one open in the compare view, and the dialog's starting attempt count. */
  attemptGroups: Record<string, AttemptGroup>;
  selectedAttemptGroup: string | null;
  newWorkspaceAttempts: number;
  openAttempts: (id: string) => void;
  upsertAttemptGroup: (g: AttemptGroup) => void;
  newWorkspaceWithAttempts: () => void;
  newWorkspacePrefill: { prompt: string; repoId?: string; pickTemplate?: boolean; afterWorkspaceId?: string; profile?: string; image?: { data: string; mediaType: string }; /** Start the chat inside this task. */ task?: { id: string; goal: string } } | null;
  /** "New ticket" dialog (Issues view). */
  ticketOpen: boolean;
  ticketRepoId?: string;
  pluginTab: PluginTab;
  pluginsFrom: View;
  paletteOpen: boolean;
  /** Ship panel (changes, PR, checks). Hidden until asked for; never opens on its own. */
  shipOpen: boolean;
  /** Simplify panel; takes the Ship panel's place on the right while open. Not persisted. */
  simplifyOpen: boolean;
  /** Simplify state per workspace, mirrored from the backend's `simplify` events. */
  simplify: Record<string, SimplifyState>;
  /** AI review per workspace, mirrored from `review` events and `latest_review`. */
  reviews: Record<string, ReviewState>;
  loadReview: (id: string) => Promise<void>;
  runReview: (id: string) => Promise<void>;
  sidebarCollapsed: boolean;
  /** Chat only: hides the sidebar and Ship panel. Not persisted. */
  focusMode: boolean;
  error: string | null;
  /** Transcript load failures per workspace (shown with a Retry in the chat). */
  transcriptErrors: Record<string, string>;
  /** Workspaces whose ship gate (checks + ship turn) is in flight. */
  shipping: Record<string, boolean>;
  /** Set when the settings could not be loaded; the Settings page shows it instead of defaults. */
  settingsError: string | null;
  /** The last update status read; null until then. */
  updateStatus: UpdateStatus | null;
  loadUpdateStatus: () => Promise<void>;

  init: () => Promise<void>;
  select: (id: string | null) => void;
  /** The chat open in the Inbox's reading pane. */
  inboxThread: string | null;
  openInboxThread: (id: string | null) => void;
  /** Marks a chat read and loads what its view shows. */
  loadChat: (id: string) => void;
  loadTranscript: (id: string) => Promise<void>;
  loadSettings: () => Promise<void>;
  /** Interrupt the running agent; failures go to the error toast. */
  interrupt: (id: string) => Promise<void>;
  /** Confirm, then archive a workspace and delete its worktree (the branch is kept). */
  archiveWorkspace: (id: string) => Promise<void>;
  setView: (view: View) => void;
  /** Workspaces picked for a bulk action (Ctrl/Shift-click on Tasks, Ctrl-click in the sidebar). */
  bulk: string[];
  bulkAnchor: string | null;
  toggleBulk: (id: string) => void;
  setBulk: (ids: string[], anchor?: string | null) => void;
  clearBulk: () => void;
  /** The bulk bar's "Message all" composer is open. */
  bulkComposer: boolean;
  setBulkComposer: (open: boolean) => void;
  openPalette: () => void;
  refreshRoutines: () => Promise<void>;
  refreshTemplates: () => Promise<void>;
  setRoutinesTab: (tab: RoutinesTab) => void;
  /** Opens the Backlog tab, on the given repo's list when one is named. */
  openBacklog: (repoId?: string) => void;
  setSelectedRoutine: (id: string | null) => void;
  setScheduleOpen: (open: boolean) => void;
  /** Opens the Routines view on a blank draft. */
  newRoutine: () => void;
  openSettings: () => void;
  openSettingsAt: (section: string) => void;
  closeSettings: () => void;
  /** Saves a partial update immediately; resolves false (and sets the error) on failure. */
  updateSettings: (patch: Partial<Settings>) => Promise<boolean>;
  dismiss: (id: string) => Promise<void>;
  /** Summarise the conversation to free context. */
  compactSession: (id: string) => Promise<void>;
  /** Start a fresh agent session (same worktree); the old context is dropped. */
  handoffWriting: Record<string, boolean>;
  newSession: (id: string, withBrief?: boolean) => Promise<void>;
  pickRepo: () => Promise<Repo | null>;
  createSampleProject: () => Promise<Repo>;
  /** The welcome and setup pages are showing: on first run, or replayed. */
  welcomeOpen: boolean;
  /** The project the trust dialog is asking about. */
  trustRepoId: string | null;
  /** False when the change failed; the error is already shown. */
  setRepoTrusted: (repoId: string, trusted: boolean) => Promise<boolean>;
  /** Asks, then takes the project out of Orbit. The repository itself stays. */
  removeRepo: (repoId: string) => Promise<void>;
  refreshChanges: (id: string) => Promise<void>;
  refreshPr: (id: string, manual?: boolean) => Promise<void>;
  refreshAttachments: (workspaceId: string) => Promise<void>;
  refreshRelated: (workspaceId: string) => Promise<void>;
  attachFolder: (workspaceId: string, path: string) => Promise<void>;
  pickAttachFolder: (workspaceId: string) => Promise<void>;
  detachFolder: (workspaceId: string, id: string) => Promise<void>;
  setAttachmentEditable: (workspaceId: string, id: string, editable: boolean) => Promise<void>;
  setRelatedDefault: (repoId: string, path: string, enabled: boolean) => Promise<void>;
  setRelatedOpen: (open: boolean) => void;
  loadSkills: () => Promise<void>;
  /** Switch a workspace's profile; resolves false (and sets the error) on failure. */
  setProfile: (workspaceId: string, profile: string | null) => Promise<boolean>;
  togglePin: (skillId: string) => Promise<void>;
  runSkill: (workspaceId: string, skillId: string, args?: string) => Promise<boolean>;
  /** Orbit's ship gate (checks + squash save points), then `shipkit:ship` if allowed. `anyway` skips the checks. */
  ship: (workspaceId: string, anyway?: boolean) => Promise<void>;
  undoLastTurn: (workspaceId: string) => Promise<void>;
  /** Last rewind per workspace (for the transcript divider). */
  rewound: Record<string, { seq: number; turn: number }>;
  rewindTo: (workspaceId: string, seq: number) => Promise<void>;
  branchFromTurn: (workspaceId: string, seq: number) => Promise<void>;
  rewindOneTurn: (workspaceId: string) => Promise<void>;
  syncNow: (workspaceId: string) => Promise<void>;
  /** Workspace pairs that edit the same files. */
  overlaps: Overlap[];
  refreshOverlaps: () => Promise<void>;
  /** Conflict forecast per pair of live workspaces that share files. */
  forecast: PairForecast[];
  refreshForecast: () => Promise<void>;
  openPlugins: (tab?: PluginTab) => void;
  closePlugins: () => void;
  setNewWorkspaceOpen: (open: boolean) => void;
  setTicketOpen: (open: boolean, repoId?: string) => void;
  snooze: (id: string, until: number) => Promise<void>;
  setPaletteOpen: (open: boolean) => void;
  setShipOpen: (open: boolean) => void;
  setSimplifyOpen: (open: boolean) => void;
  loadSimplify: (workspaceId: string) => Promise<void>;
  simplifyFind: (workspaceId: string) => Promise<void>;
  simplifyApply: (workspaceId: string, candidateIds: string[]) => Promise<void>;
  simplifyCancel: (workspaceId: string) => Promise<void>;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setFocusMode: (on: boolean) => void;
  setError: (error: string | null) => void;
  upsertWorkspace: (ws: Workspace) => void;
  removeWorkspace: (id: string) => void;
}

// One init in flight at a time (StrictMode runs effects twice); cleared on failure so a later call can retry.
let initializing: Promise<void> | null = null;

function readFlag(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    useApp.getState().setError("This view preference only applies to this session. Check local storage before restarting Orbit.");
  }
}

const changeTimers: Record<string, number> = {};
// Live plan/boundary events invalidate any older latest_plan response.
const planLoads = new Map<string, object>();
const transcripts = transcriptLoader<StoredEvent>();

const branching = new Set<string>();

export const useApp = create<AppState>((set, get) => ({
  repos: [],
  orchestrations: {},
  newOrchestration: false,
  openNewOrchestration: () => set({ newWorkspaceOpen: true, newOrchestration: true, paletteOpen: false }),
  upsertOrchestration: (o) => set(s => ({ orchestrations: { ...s.orchestrations, [o.id]: o } })),
  workspaces: [],
  goals: {},
  refreshGoals: async () => {
    try {
      const goals = await goalApi.list();
      const latest: Record<string, Goal> = {};
      for (const goal of goals) if (!latest[goal.workspaceId] || goal.startedAt > latest[goal.workspaceId].startedAt) latest[goal.workspaceId] = goal;
      set({ goals: latest });
    } catch (e) { get().setError(String(e)); }
  },
  selectedId: null,
  inboxThread: null,
  transcripts: {},
  rewound: {},
  live: {},
  plans: {},
  ensurePlan: (id) => {
    if (planLoads.has(id)) return;
    const request = {};
    planLoads.set(id, request);
    api.latestPlan(id).then((plan) => {
      if (planLoads.get(id) === request) set((s) => ({ plans: { ...s.plans, [id]: plan } }));
    }).catch(e => {
      if (planLoads.get(id) === request && get().selectedId === id)
        get().setError(actionFailure("Couldn’t load the agent’s plan.", e, "Reopen this conversation to retry."));
    }).finally(() => {
      if (planLoads.get(id) === request) planLoads.delete(id);
    });
  },
  changes: {},
  summaries: {},
  usage: {},
  handoffWriting: {},
  rateLimits: {},
  view: "workspace",
  routines: [],
  routinesTick: 0,
  routinesTab: "routines",
  backlogRepo: null,
  bulk: [],
  bulkAnchor: null,
  bulkComposer: false,
  templates: [],
  approvals: [],
  selectedRoutine: null,
  scheduleOpen: false,
  previousView: "workspace",
  settingsSection: null,
  settings: null,
  updateStatus: null,
  // Quiet: Settings > About reports a status that can't be read.
  loadUpdateStatus: () => api.updateStatus().then((updateStatus) => set({ updateStatus }), () => {}),
  agentModels: {},
  agents: [],
  modelsLoading: false,
  prs: {},
  prErrors: {},
  attachments: {},
  related: {},
  relatedDefaults: {},
  relatedOpen: false,
  packs: [],
  skills: [],
  profiles: [],
  pins: [],
  savingPins: false,
  newWorkspaceOpen: false,
  attemptGroups: {},
  selectedAttemptGroup: null,
  newWorkspaceAttempts: 1,
  newWorkspacePrefill: null,
  ticketOpen: false,
  pluginTab: "Skills",
  pluginsFrom: "workspace",
  paletteOpen: false,
  shipOpen: readFlag("shipOpen"),
  simplifyOpen: false,
  simplify: {},
  reviews: {},
  sidebarCollapsed: readFlag("sidebarCollapsed"),
  focusMode: false,
  error: null,
  transcriptErrors: {},
  shipping: {},
  settingsError: null,

  loadModels: async (refresh = false) => {
    if (get().modelsLoading) return;
    set({ modelsLoading: true });
    try {
      // At startup only Claude and Codex: asking the others starts them.
      await Promise.all((refresh ? offeredAgents(get().agents) : CORE_AGENTS).map(async (agent) => {
        if (!refresh && get().agentModels[agent]) return;
        try {
          const models = await api.agentModels(agent, refresh);
          set((s) => ({ agentModels: { ...s.agentModels, [agent]: models } }));
        } catch (e) {
          // Transport failure: keep the previous list (or the picker's built-in fallback).
          if (refresh) get().setError(actionFailure("Couldn’t refresh " + agentLabel[agent] + " models.", e, "Check the installation in Settings and try again."));
        }
      }));
    } finally {
      set({ modelsLoading: false });
    }
  },

  loadAgents: async () => {
    try {
      set({ agents: await api.agentCatalog() });
    } catch {
      // Claude and Codex are offered without it; Settings > Agents shows what was found.
    }
  },

  loadAgentModels: async (agent) => {
    if (get().agentModels[agent]) return;
    try {
      const models = await api.agentModels(agent);
      if (models.length) set((s) => ({ agentModels: { ...s.agentModels, [agent]: models } }));
    } catch {
      // The picker still has the agent's default and typing an id.
    }
  },

  loadSettings: async () => {
    set({ settingsError: null });
    try {
      set({ settings: await api.getSettings(), settingsError: null });
    } catch (e) {
      set({ settingsError: errorDetail(e) });
    }
  },

  loadTranscript: async (id) => {
    set((s) => {
      const { [id]: _drop, ...rest } = s.transcriptErrors;
      return { transcriptErrors: rest };
    });
    try {
      await transcripts.load(id, () => api.loadEvents(id), (evs) => set((s) => ({ transcripts: { ...s.transcripts, [id]: evs } })));
    } catch (e) {
      set((s) => ({ transcriptErrors: { ...s.transcriptErrors, [id]: String(e) } }));
    }
  },

  interrupt: async (id) => {
    try {
      await api.interrupt(id);
    } catch (e) {
      get().setError(String(e));
    }
  },

  archiveWorkspace: async (id) => {
    const ws = get().workspaces.find((w) => w.id === id);
    if (!ws) return;
    const ok = await confirmAction(`Archive "${ws.name}" and delete its worktree?\n\nThe branch ${ws.branch} is kept.`, "Archive");
    if (!ok) return;
    try {
      if (await archiveWithWorktree(id, ws.name)) get().removeWorkspace(id);
    } catch (e) {
      get().setError(String(e));
    }
  },

  init: () => {
    initializing ??= (async () => {
      const [repos, workspaces, sums] = await Promise.all([api.listRepos(), api.listWorkspaces(), api.workspaceSummaries()]);
      set({ repos, workspaces, summaries: Object.fromEntries(sums.map((x) => [x.workspaceId, x])) });
      pruneDrafts(workspaces.map((w) => w.id));
      api
        .allWorkspaceUsage()
        .then((list) => set({ usage: Object.fromEntries(list.map((u) => [u.workspaceId, u])) }))
        .catch(e => get().setError(actionFailure("Couldn’t load workspace usage.", e, "Reload Orbit to refresh token totals.")));
      api
        .getRateLimits()
        .then((list) => set((s) => ({ rateLimits: { ...s.rateLimits, ...Object.fromEntries(list.map((l) => [l.agent, l])) } })))
        .catch(e => get().setError(actionFailure("Couldn’t load agent usage limits.", e, "Check the provider’s remaining quota before starting more work.")));
      await events.onRateLimits((l) => set((s) => ({ rateLimits: { ...s.rateLimits, [l.agent]: l } })));
      await orchestratorApi.onChanged(o => { get().upsertOrchestration(o); void api.listWorkspaces().then(workspaces => set({ workspaces })).catch(e => get().setError(actionFailure("Couldn’t refresh split workspaces.", e, "Reopen Orbit to see their latest status."))); });
      for (const o of await orchestratorApi.list()) get().upsertOrchestration(o);
      await events.onGoalChanged(() => void get().refreshGoals());
      await events.onSettingsChanged((settings) => set({ settings, settingsError: null }));
      await get().refreshGoals();
      await events.onWorkspace((ws) => get().upsertWorkspace(ws));
      await events.onForecast((forecast) => set({ forecast }));
      await events.onAgentEvent(onAgentEvent);
      await events.onAppError((message) => get().setError(message));
      await events.onWorkspaceArchived((id) => get().removeWorkspace(id));
      await events.onRoutinesChanged(() => void get().refreshRoutines());
      void get().refreshRoutines();
      void get().refreshTemplates();
      await approvalsApi.onChanged(() => void get().refreshApprovals());
      void get().refreshApprovals();
      await events.onSimplify(onSimplify);
      startScriptEvents();
      await events.onReview((e) =>
        set((s) => ({
          reviews: {
            ...s.reviews,
            [e.workspaceId]: { status: e.status, review: e.review ?? s.reviews[e.workspaceId]?.review ?? null, error: e.error ?? null },
          },
        })),
      );
      await events.onAttempts((g) => get().upsertAttemptGroup(g));
      for (const id of new Set(workspaces.map((w) => w.attemptGroup).filter((g): g is string => !!g))) {
        api.attemptGroup(id).then(g => get().upsertAttemptGroup(g), e => get().setError(actionFailure("Couldn’t load an attempt group.", e, "Reload Orbit to try again.")));
      }
      for (const ws of workspaces) void get().refreshChanges(ws.id);
      void get().loadSkills().catch(e => get().setError(actionFailure("Couldn’t load plugins.", e, "Reload Orbit to refresh skills and profiles.")));
      void get().loadSettings();
      await events.onUpdateFound(() => void get().loadUpdateStatus());
      void get().loadUpdateStatus();
      void get().loadModels();
      void get().loadAgents();
      const last = localStorage.getItem("selectedWorkspace");
      // Don't override navigation made while the async subscriptions were starting.
      if (last && get().view === "workspace" && !get().selectedId && !get().newWorkspaceOpen &&
          workspaces.some(w => w.id === last)) get().select(last);
    })().catch((e) => {
      initializing = null;
      throw e;
    });
    return initializing;
  },

  select: (id) => {
    if (get().newWorkspaceOpen) get().setNewWorkspaceOpen(false);
    set({ selectedId: id, view: "workspace", previousView: "workspace" });
    if (id) get().loadChat(id);
  },
  openInboxThread: (id) => {
    set(id ? { inboxThread: id, selectedId: id } : { inboxThread: null });
    if (id) get().loadChat(id);
  },
  loadChat: (id) => {
    void markSeen(id);
    localStorage.setItem("selectedWorkspace", id);
    if (!get().transcripts[id]) {
      void get().loadTranscript(id);
    }
    void get().refreshChanges(id);
    void get().refreshPr(id);
    void get().loadReview(id);
    void get().refreshAttachments(id);
    void get().refreshRelated(id);
    const repoId = get().workspaces.find((w) => w.id === id)?.repoId;
    if (repoId && !get().relatedDefaults[repoId]) {
      api
        .getRelatedDefaults(repoId)
        .then((paths) => set((s) => ({ relatedDefaults: { ...s.relatedDefaults, [repoId]: paths } })))
        .catch(e => {
          if (get().selectedId === id) get().setError(actionFailure("Couldn’t load related folder defaults.", e, "Reopen this workspace to retry."));
        });
    }
  },

  toggleBulk: (id) => set((s) => ({ bulk: s.bulk.includes(id) ? s.bulk.filter((x) => x !== id) : [...s.bulk, id], bulkAnchor: id })),
  setBulk: (ids, anchor) => set((s) => ({ bulk: ids, bulkAnchor: anchor === undefined ? s.bulkAnchor : anchor })),
  clearBulk: () => set({ bulk: [], bulkAnchor: null, bulkComposer: false }),
  setBulkComposer: (open) => set({ bulkComposer: open }),
  setView: (view) => {
    if (get().newWorkspaceOpen) get().setNewWorkspaceOpen(false);
    if (view === "inbox") set({ inboxThread: null });
    set((s) => ({ view, previousView: view === "settings" ? s.previousView : view }));
  },

  refreshApprovals: async () => {
    try {
      set({ approvals: await approvalsApi.list() });
    } catch (e) {
      get().setError(actionFailure("Couldn’t load pending approvals.", e, "Check the inbox again before approving more actions."));
    }
  },
  decideApproval: async (id, decision, note, pattern) => {
    try {
      await approvalsApi.decide(id, decision, note, pattern);
      await get().refreshApprovals();
      return true;
    } catch (e) {
      get().setError(String(e));
      await get().refreshApprovals();
      return false;
    }
  },

  openPalette: () => set({ paletteOpen: true }),
  refreshRoutines: async () => {
    try {
      const routines = await api.listRoutines();
      set((s) => ({ routines, routinesTick: s.routinesTick + 1 }));
    } catch (e) {
      get().setError(actionFailure("Couldn’t refresh routines.", e, "Reload Orbit to see the current schedule."));
    }
  },
  refreshTemplates: async () => {
    try {
      set({ templates: await templateApi.list() });
    } catch (e) {
      get().setError(actionFailure("Couldn’t load templates.", e, "Reload Orbit to refresh the template list."));
    }
  },
  setRoutinesTab: (tab) => set({ routinesTab: tab }),
  openBacklog: (repoId) =>
    set((s) => ({
      view: "routines",
      routinesTab: "backlog",
      backlogRepo: repoId ?? s.backlogRepo ?? s.repos[0]?.id ?? null,
      paletteOpen: false,
      previousView: s.view === "settings" ? s.previousView : "routines",
    })),
  setSelectedRoutine: (id) => set({ selectedRoutine: id }),
  setScheduleOpen: (open) => set({ scheduleOpen: open }),
  newRoutine: () => set((s) => ({ view: "routines", selectedRoutine: "new", previousView: s.view === "settings" ? s.previousView : "routines" })),

  openSettingsAt: (section) =>
    set((s) => ({ newWorkspaceOpen:false, settingsSection: section, ...(s.view === "settings" ? {} : { view: "settings" as const, previousView: s.view }) })),
  openSettings: () => set((s) => (s.view === "settings" ? s : { newWorkspaceOpen:false, view: "settings", previousView: s.view })),
  closeSettings: () => set((s) => (s.view === "settings" ? { view: s.previousView } : s)),

  updateSettings: async (patch) => {
    const before = get().settings;
    // Keep first-run access gated until the native write succeeds.
    if (before && !before.accessPending) set({ settings: optimisticSettings(before, patch) });
    const shown = get().error;
    try {
      set({ settings: await api.updateSettings(patch) });
      set(s => ({ error: afterSuccess(s.error, shown, "Couldn’t save settings.") }));
      return true;
    } catch (e) {
      if (before) set({ settings: before });
      get().setError(actionFailure("Couldn’t save settings.", e, "Check your choice and try again."));
      return false;
    }
  },

  dismiss: async (id) => {
    try {
      const dismissedSeq = await api.dismissWorkspace(id);
      patchWorkspace(id, { dismissedSeq });
    } catch (e) {
      get().setError(String(e));
    }
  },

  compactSession: async (id) => {
    try {
      await api.compactSession(id);
    } catch (e) {
      get().setError(String(e));
    }
  },

  newSession: async (id, withBrief) => {
    if (!await confirmTakeover(id, true)) return;
    try {
      if (withBrief ?? get().settings?.handoffBrief ?? true) await api.newSessionWithBrief(id);
      else await api.newSession(id);
    } catch (e) {
      // Declining the takeover is not an error; there was no message to lose.
      if (e !== NOT_SENT) get().setError(String(e));
    }
  },

  trustRepoId: null,
  welcomeOpen: false,
  setRepoTrusted: async (repoId, trusted) => {
    const shown = get().error;
    try {
      const repo = await api.setRepoTrusted(repoId, trusted);
      set(s => ({ error: afterSuccess(s.error, shown, "Couldn’t change project trust.") }));
      set((s) => ({ repos: s.repos.map((r) => (r.id === repo.id ? repo : r)) }));
      return true;
    } catch (e) {
      get().setError(actionFailure("Couldn’t change project trust.", e, "Try again."));
      return false;
    }
  },

  removeRepo: async (repoId) => {
    const repo = get().repos.find((r) => r.id === repoId);
    if (!repo) return;
    const open = get().workspaces.filter((w) => w.repoId === repoId).length;
    if (open) {
      get().setError(`${repo.name} has ${open === 1 ? "1 open chat" : `${open} open chats`}. Archive ${open === 1 ? "it" : "them"} first, then remove the project.`);
      return;
    }
    if (!await confirmAction(`Remove ${repo.name} from Orbit?\n\nIts archived chats, backlog, routines, project notes and settings in Orbit are deleted. The repository, its branches and any files on disk stay.`, "Remove project")) return;
    try {
      // Unsaved edits could not be saved once Orbit no longer knows the folder.
      const { useCode } = await import("./code");
      const roots = () => useCode.getState().roots.filter((r) => samePath(r.path, repo.path));
      for (const root of roots()) await useCode.getState().closeRoot(root.path);
      if (roots().length) return;
      await api.removeRepo(repoId);
      set((s) => ({ repos: s.repos.filter((r) => r.id !== repoId), backlogRepo: s.backlogRepo === repoId ? null : s.backlogRepo, selectedRoutine: null }));
      const { useMemory } = await import("./memory");
      if (useMemory.getState().scope === repoId) useMemory.getState().selectScope(null);
      const { useToolbox } = await import("./toolbox");
      useToolbox.setState((s) => ({ runs: Object.fromEntries(Object.entries(s.runs).filter(([, r]) => r.repoId !== repoId)) }));
    } catch (e) {
      get().setError(actionFailure("Couldn’t remove the project.", e, "Try again."));
    }
  },

  pickRepo: async () => {
    const repo = await api.pickRepo();
    if (!repo) return null;
    set((s) => ({
      repos: s.repos.some((r) => r.id === repo.id)
        ? s.repos
        : [...s.repos, repo].sort((a, b) => a.name.localeCompare(b.name)),
    }));
    return repo;
  },

  createSampleProject: async () => {
    const repo = await api.createSampleProject();
    set((s) => ({
      repos: s.repos.some((r) => r.id === repo.id)
        ? s.repos
        : [...s.repos, repo].sort((a, b) => a.name.localeCompare(b.name)),
    }));
    return repo;
  },

  refreshChanges: async (id) => {
    try {
      const files = await api.workspaceChanges(id);
      set((s) => ({ changes: { ...s.changes, [id]: files } }));
    } catch (e) {
      // A background refresh for an unrelated workspace should not interrupt this one.
      if (get().selectedId === id) get().setError(actionFailure("Couldn’t load file changes.", e, "Check that the worktree still exists and reopen this workspace."));
    }
  },

  loadReview: async (id) => {
    try {
      const review = await api.latestReview(id);
      set((s) => (s.reviews[id]?.status === "running" ? s : { reviews: { ...s.reviews, [id]: { status: "idle", review, error: null } } }));
    } catch (e) {
      if (get().selectedId === id) get().setError(actionFailure("Couldn’t load the latest review.", e, "Reopen this workspace to retry."));
    }
  },
  runReview: async (id) => {
    set((s) => ({ reviews: { ...s.reviews, [id]: { status: "running", review: s.reviews[id]?.review ?? null, error: null } } }));
    try {
      await api.runReview(id);
    } catch (e) {
      get().setError(String(e));
    }
  },
  refreshPr: async (id, manual = false) => {
    try {
      const pr = await api.prStatus(id);
      set(s => ({ prs: { ...s.prs, [id]: pr }, prErrors: { ...s.prErrors, [id]: undefined } }));
    } catch (e) {
      // Automatic probes can run without a remote. Keep errors next to the PR instead of raising a toast for every workspace.
      const problem = actionFailure("Couldn’t refresh the pull request.", e, "Check GitHub CLI access and the repository remote, then try again.");
      set(s => ({ prErrors: { ...s.prErrors, [id]: problem } }));
      if (manual && !get().shipOpen) get().setError(problem);
    }
  },

  refreshAttachments: async (workspaceId) => {
    try {
      const list = await api.listAttachments(workspaceId);
      set((s) => ({ attachments: { ...s.attachments, [workspaceId]: list } }));
    } catch (e) {
      get().setError(actionFailure("Couldn’t refresh attached folders.", e, "Reopen this workspace to check the attached folders."));
    }
  },

  refreshRelated: async (workspaceId) => {
    try {
      const found = await api.discoverRelated(workspaceId);
      set((s) => ({ related: { ...s.related, [workspaceId]: found } }));
    } catch {
      // Discovery is a nicety: no suggestions beats an error toast.
    }
  },

  attachFolder: async (workspaceId, path) => {
    try {
      await api.attachFolder(workspaceId, path);
      await get().refreshAttachments(workspaceId);
      void get().refreshRelated(workspaceId);
    } catch (e) {
      get().setError(String(e));
    }
  },

  pickAttachFolder: async (workspaceId) => {
    const shown = get().error;
    try {
      if (!(await api.pickAttachFolder(workspaceId))) return;
      set(s => ({ error: afterSuccess(s.error, shown, "Couldn’t attach the folder.") }));
      await get().refreshAttachments(workspaceId);
      void get().refreshRelated(workspaceId);
    } catch (e) {
      get().setError(actionFailure("Couldn’t attach the folder.", e, "Check folder access and try again."));
    }
  },

  detachFolder: async (workspaceId, id) => {
    try {
      await api.detachFolder(id);
      await get().refreshAttachments(workspaceId);
      void get().refreshRelated(workspaceId);
    } catch (e) {
      get().setError(String(e));
    }
  },

  setAttachmentEditable: async (workspaceId, id, editable) => {
    try {
      await api.setAttachmentEditable(id, editable);
    } catch (e) {
      get().setError(String(e));
    }
    await get().refreshAttachments(workspaceId);
  },

  setRelatedDefault: async (repoId, path, enabled) => {
    try {
      await api.setRelatedDefault(repoId, path, enabled);
      const paths = await api.getRelatedDefaults(repoId);
      set((s) => ({ relatedDefaults: { ...s.relatedDefaults, [repoId]: paths } }));
    } catch (e) {
      get().setError(String(e));
    }
  },

  setRelatedOpen: (open) => set({ relatedOpen: open }),

  loadSkills: async () => {
    const [packs, skills, pins, profiles] = await Promise.all([
      api.listPacks(),
      api.listSkills(),
      api.getPins(),
      api.listProfiles(),
    ]);
    set({ packs, skills, pins, profiles });
  },

  setProfile: async (workspaceId, profile) => {
    try {
      get().upsertWorkspace(await api.setWorkspaceProfile(workspaceId, profile));
      return true;
    } catch (e) {
      get().setError(String(e));
      return false;
    }
  },

  togglePin: async (skillId) => {
    const pins = get().pins.includes(skillId) ? get().pins.filter((p) => p !== skillId) : [...get().pins, skillId];
    await get().savePins(pins);
  },
  savePins: async (pins) => {
    if (get().savingPins) return;
    set({ savingPins: true });
    try {
      await api.setPins(pins);
      set({ pins });
    } catch (e) {
      get().setError(actionFailure("Couldn’t save pinned skills.", e, "Your previous pins are unchanged. Try again."));
    } finally {
      set({ savingPins: false });
    }
  },

  runSkill: async (workspaceId, skillId, args = "") => {
    if (!await confirmTakeover(workspaceId)) return false;
    try {
      await api.runSkill(workspaceId, skillId, args);
      return true;
    } catch (e) {
      get().setError(actionFailure("Couldn’t start /" + skillId + ".", e, "Check that the pack is enabled in Plugins and try again."));
      return false;
    }
  },

  ship: async (workspaceId, anyway = false) => {
    if (get().shipping[workspaceId] || !await confirmTakeover(workspaceId, true)) return;
    set((s) => ({ shipping: { ...s.shipping, [workspaceId]: true } }));
    try {
      const res = await api.prepareShip(workspaceId, anyway);
      if (!res.ok) {
        const cmd = res.checks?.command ?? "the check command";
        get().setError(`Checks failed (${cmd}). Fix them from the inbox, or Ship anyway.`);
        return;
      }
      await api.runSkill(workspaceId, "shipkit:ship", res.notes ?? "");
    } catch (e) {
      get().setError(String(e));
    } finally {
      set((s) => ({ shipping: { ...s.shipping, [workspaceId]: false } }));
    }
  },

  undoLastTurn: async (workspaceId) => {
    try {
      await api.undoLastTurn(workspaceId);
      void get().refreshChanges(workspaceId);
    } catch (e) {
      get().setError(String(e));
    }
  },

  rewindTo: async (workspaceId, seq) => {
    try {
      const pv = await api.rewindPreview(workspaceId, seq);
      const files = pv.files.length ? `${pv.files.length} file${pv.files.length === 1 ? "" : "s"} will change${pv.files.length <= 6 ? `: ${pv.files.join(", ")}` : ""}.` : "No files change.";
      const n = pv.droppedTurns.length;
      const ok = await confirmAction(`Rewind to turn ${pv.target.turnIndex}?

${n} turn${n === 1 ? "" : "s"} dropped. ${files}
The code as it is now, uncommitted work included, stays in git under refs/orbit/rewind.`, "Rewind");
      if (!ok) return;
      get().upsertWorkspace(await api.rewindWorkspace(workspaceId, seq));
      await get().loadTranscript(workspaceId);
      set((s) => ({ rewound: { ...s.rewound, [workspaceId]: { seq, turn: pv.target.turnIndex } } }));
      void get().refreshChanges(workspaceId);
    } catch (e) {
      get().setError(String(e));
    }
  },

  branchFromTurn: async (workspaceId, seq) => {
    // Making the worktree takes a few seconds; a second click must not make a second branch.
    if (branching.has(workspaceId)) return;
    branching.add(workspaceId);
    try {
      const ws = await api.branchFromTurn(workspaceId, seq);
      get().upsertWorkspace(ws);
      // Don't pull you out of something you opened in the meantime.
      if (get().selectedId === workspaceId && get().view === "workspace") get().select(ws.id);
    } catch (e) {
      get().setError(String(e));
    } finally {
      branching.delete(workspaceId);
    }
  },

  rewindOneTurn: async (workspaceId) => {
    try {
      const points = await api.workspaceTurnPoints(workspaceId);
      if (points.length < 2) {
        get().setError("There is no earlier turn with a saved checkpoint to rewind to.");
        return;
      }
      await get().rewindTo(workspaceId, points[points.length - 2].seq);
    } catch (e) {
      get().setError(String(e));
    }
  },

  syncNow: async (workspaceId) => {
    try {
      get().upsertWorkspace(await api.syncNow(workspaceId));
      void get().refreshChanges(workspaceId);
    } catch (e) {
      get().setError(String(e));
    }
  },

  forecast: [],
  refreshForecast: async () => {
    try {
      set({ forecast: await api.conflictForecast() });
    } catch {
      // A forecast is a hint; keep the last known one.
    }
  },
  overlaps: [],
  refreshOverlaps: async () => {
    try {
      set({ overlaps: await api.workspaceOverlaps() });
    } catch {
      // Overlap is a hint; keep the last known pairs.
    }
  },

  openPlugins: (pluginTab = "Skills") => set(s => ({
    pluginsFrom: s.view === "plugins" ? s.pluginsFrom : s.view,
    view: "plugins", pluginTab, newWorkspaceOpen: false,
  })),
  closePlugins: () => set(s => ({ view: s.pluginsFrom })),
  setNewWorkspaceOpen: (open) => {
    set({ newWorkspaceOpen: open, ...(!open ? { newWorkspacePrefill: null, newWorkspaceAttempts: 1, newOrchestration: false } : {}) });
    // The chat behind New chat comes back into view: what finished there is now read.
    const { selectedId } = get();
    if (!open && selectedId && isOnScreen(get(), selectedId)) void markSeen(selectedId);
  },
  newWorkspaceWithAttempts: () => set({ newWorkspaceOpen: true, newWorkspaceAttempts: 2, paletteOpen: false }),
  openAttempts: (id) => set((s) => ({ selectedAttemptGroup: id, view: "attempts", previousView: "attempts", paletteOpen: false, selectedId: s.selectedId })),
  upsertAttemptGroup: (g) => set((s) => ({ attemptGroups: { ...s.attemptGroups, [g.id]: g } })),
  setTicketOpen: (open, repoId) => set({ ticketOpen: open, ticketRepoId: repoId }),
  snooze: async (id, until) => {
    try {
      get().upsertWorkspace(await api.snoozeWorkspace(id, until));
    } catch (e) {
      get().setError(String(e));
    }
  },
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  setShipOpen: (open) => {
    writeFlag("shipOpen", open);
    set(open ? { shipOpen: true, simplifyOpen: false } : { shipOpen: false });
  },
  setSimplifyOpen: (open) => {
    set({ simplifyOpen: open });
    const id = get().selectedId;
    if (open && id) void get().loadSimplify(id);
  },
  loadSimplify: async (workspaceId) => {
    try {
      const st = await api.simplifyState(workspaceId);
      set((s) => ({ simplify: { ...s.simplify, [workspaceId]: st } }));
    } catch (e) {
      get().setError(actionFailure("Couldn’t load Simplify.", e, "Close and reopen Simplify to retry."));
    }
  },
  simplifyFind: async (workspaceId) => {
    try {
      const st = await api.simplifyFind(workspaceId);
      set((s) => ({ simplify: { ...s.simplify, [workspaceId]: st } }));
    } catch (e) {
      get().setError(String(e));
    }
  },
  simplifyApply: async (workspaceId, candidateIds) => {
    try {
      const st = await api.simplifyApply(workspaceId, candidateIds);
      set((s) => ({ simplify: { ...s.simplify, [workspaceId]: st } }));
    } catch (e) {
      get().setError(String(e));
    }
  },
  simplifyCancel: async (workspaceId) => {
    try {
      await api.simplifyCancel(workspaceId);
    } catch (e) {
      get().setError(String(e));
    }
  },
  setSidebarCollapsed: (collapsed) => {
    writeFlag("sidebarCollapsed", collapsed);
    set({ sidebarCollapsed: collapsed });
  },
  setFocusMode: (on) => set({ focusMode: on }),
  setError: (error) => set({ error: error == null ? null : errorDetail(error) }),

  upsertWorkspace: (ws) =>
    set((s) => {
      const exists = s.workspaces.some((w) => w.id === ws.id);
      return {
        workspaces: exists ? s.workspaces.map((w) => (w.id === ws.id ? ws : w)) : [ws, ...s.workspaces],
      };
    }),

  removeWorkspace: (id) =>
    set((s) => ({
      workspaces: s.workspaces.filter((w) => w.id !== id),
      bulk: s.bulk.filter((x) => x !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
    })),
}));

// A workspace that leaves the list (archived, or its project removed) takes its unsent draft with it.
useApp.subscribe((s, prev) => {
  if (s.workspaces === prev.workspaces) return;
  const live = new Set(s.workspaces.map((w) => w.id));
  for (const w of prev.workspaces) if (!live.has(w.id)) removeDraft(w.id);
});

function patchWorkspace(id: string, patch: Partial<Workspace>) {
  useApp.setState((s) => ({ workspaces: s.workspaces.map((w) => (w.id === id ? { ...w, ...patch } : w)) }));
}

async function markSeen(id: string) {
  try {
    patchWorkspace(id, { seenSeq: await api.markSeen(id) });
  } catch {
    // Non-critical: the dot just stays until the next open.
  }
}

/** Apply one event to a workspace's summary without another IPC round trip. */
function foldSummary(prev: Summary | undefined, id: string, seq: number | null, ts: number, event: AgentEvent): Summary {
  const next: Summary = prev
    ? { ...prev }
    : {
        workspaceId: id,
        lastSeq: 0,
        lastActivityTs: ts,
        lastTurnSeq: 0,
        lastTurnError: null,
        lastTurnInterrupted: false,
        lastAssistantText: null,
        lastUserText: null,
        routineName: null,
      };
  if (seq !== null) {
    next.lastSeq = Math.max(next.lastSeq, seq);
    next.lastActivityTs = ts;
  }
  if (event.type === "turnStarted") next.turnStartedAt = ts;
  if (event.type === "turnCompleted" || event.type === "sessionReset" || event.type === "exited") next.turnStartedAt = null;
  if (event.type === "toolCall") next.doing = doing(event);
  else if (event.type === "toolResult" || event.type === "turnStarted" || next.turnStartedAt === null) next.doing = null;
  if (event.type === "message") next.lastAssistantText = event.text;
  else if (event.type === "userMessage") {
    next.lastUserText = event.skill ? `/${event.skill} ${event.text}`.trim() : event.text;
    next.firstUserText ??= next.lastUserText.slice(0, 600);
  }
  else if (event.type === "turnCompleted") {
    if (seq !== null) next.lastTurnSeq = seq;
    next.lastTurnError = event.isError ? (event.error ?? "Turn failed") : null;
    next.lastTurnInterrupted = !!event.interrupted;
  }
  return next;
}

function patchUsage(all: Record<string, WorkspaceUsage>, id: string, event: AgentEvent) {
  const next = applyUsage(all[id], id, event);
  return next && next !== all[id] ? { ...all, [id]: next } : all;
}

/** Simplify commits and reverts change the branch outside any tool result, so re-read the diff after each step. */
function onSimplify(st: SimplifyState) {
  const { getState: get, setState: set } = useApp;
  set((s) => ({ simplify: { ...s.simplify, [st.workspaceId]: st } }));
  if (st.phase === "applying" || st.phase === "done") {
    clearTimeout(changeTimers[st.workspaceId]);
    changeTimers[st.workspaceId] = window.setTimeout(() => void get().refreshChanges(st.workspaceId), 400);
  }
}

function onAgentEvent({ workspaceId: id, seq, ts, event }: AgentEventPayload) {
  const { getState: get, setState: set } = useApp;
  if (event.type === "plan" || event.type === "turnStarted" || event.type === "sessionReset") planLoads.delete(id);
  // Live tool-input previews are for the Code view's Watch mode (its own listener), not the chat or inbox.
  if (event.type === "toolDraft") return;
  if (event.type === "handoffProgress") {
    set((s) => ({ handoffWriting: { ...s.handoffWriting, [id]: event.active } }));
    return;
  }
  if (event.type === "textDelta") {
    set((s) => ({ live: { ...s.live, [id]: (s.live[id] ?? "") + event.text } }));
    return;
  }
  if (seq !== null) transcripts.received(id, { seq, ts, event });
  const clearsLive = event.type === "message" || event.type === "turnCompleted" || event.type === "exited";
  set((s) => {
    const loaded = s.transcripts[id];
    return {
      // Only append to transcripts already loaded; unloaded ones fetch the full history on open.
      transcripts: loaded && seq !== null ? { ...s.transcripts, [id]: [...loaded, { seq, ts, event }] } : s.transcripts,
      live: clearsLive ? { ...s.live, [id]: "" } : s.live,
      summaries: { ...s.summaries, [id]: foldSummary(s.summaries[id], id, seq, ts, event) },
      usage: patchUsage(s.usage, id, event),
      plans:
        event.type === "plan"
          ? { ...s.plans, [id]: event }
          : event.type === "turnStarted" || event.type === "sessionReset"
            ? { ...s.plans, [id]: null }
            : s.plans,
    };
  });
  // The workspace the user is looking at never counts as unread.
  if (
    event.type === "turnCompleted" &&
    isOnScreen(get(), id) &&
    document.visibilityState === "visible"
  ) {
    void markSeen(id);
  }
  // File edits land via tool results; debounce the git query.
  if (event.type === "toolResult" || event.type === "turnCompleted") {
    clearTimeout(changeTimers[id]);
    changeTimers[id] = window.setTimeout(() => void get().refreshChanges(id), 400);
  }
  // Agents open and update PRs from inside turns.
  if (event.type === "turnCompleted") void get().refreshPr(id);
}

export function diffTotals(files: FileChange[] | undefined) {
  return (files ?? []).reduce(
    (acc, f) => ({ additions: acc.additions + f.additions, deletions: acc.deletions + f.deletions }),
    { additions: 0, deletions: 0 },
  );
}
