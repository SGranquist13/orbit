import { BackForward } from "./BackForward";
import { updateWaiting } from "../lib/updates";
import { broke, sidebarGroups } from "../lib/sidebar";
import { menuRow } from "../lib/menuRow";
import { Menu, ListRow } from "./ui";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Radar, Blocks, ChevronDown, ChevronRight,  Clock, FolderPlus,  Inbox,  PanelLeft, Plus, Search, Settings, Wrench } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { attemptsReady } from "../lib/attempts";
import { attentionReason, hasApproval, isUnread, waitsOnYou } from "../lib/attention";
import { archiveWithWorktree } from "../lib/archive";
import { confirmAction } from "../lib/confirm";
import { api, type Repo, type Workspace } from "../lib/ipc";
import { waitingLabel } from "../lib/forecast";
import { diffTotals, useApp } from "../stores/app";

import { usePrReview } from "../stores/prReview";
import { runAtWork, useToolbox, waitingRun } from "../stores/toolbox";
import { needsUser } from "../lib/toolbox/view";
import { actionFailure } from "../lib/actionErrors";
import { useRelease } from "../stores/release";
import { TargetBadge } from "./TargetBadge";
import { askToTrust } from "./ProjectTrust";
import {  OrbitMark, StatusDot, ThemeToggle, WorkingMark, cn } from "./ui";

export async function pickRepo() {
  try {
    const repo = await useApp.getState().pickRepo();
    if (!repo) return null;
    if (!repo.trusted) askToTrust(repo.id);
    return repo;
  } catch (e) {
    useApp.getState().setError(actionFailure("Couldn’t add project.", e, "Choose a local Git repository and try again."));
    return null;
  }
}

type AppState = ReturnType<typeof useApp.getState>;
type Runs = ReturnType<typeof useToolbox.getState>["runs"];
type Mark = "needs" | "failed" | null;

/** Whether this chat waits on you, and if so whether something broke. */
function markOf(s: AppState, runs: Runs, ws: Workspace): Mark {
  // Attempts are compared together once all have finished; until then one waits alone only for an approval.
  if (ws.attemptGroup && s.attemptGroups[ws.attemptGroup]?.status === "running" && !hasApproval(s.approvals, ws.id)) return null;
  const usage = s.usage[ws.id];
  const reason = attentionReason(ws, s.summaries[ws.id], s.prs[ws.id], undefined, s.reviews[ws.id]?.review,
    { contextTokens: usage?.contextTokens ?? null, contextWindow: usage?.contextWindow ?? null, suggestAt: s.settings?.handoffSuggestAt ?? 80 },
    s.goals[ws.id], Object.values(s.orchestrations).find(o => o.leadWorkspaceId === ws.id), undefined, hasApproval(s.approvals, ws.id), waitingRun(runs, ws.id)?.updatedAt);
  return waitsOnYou(reason) ? (broke(ws, reason) ? "failed" : "needs") : null;
}

/** "40s", "6m", "2h": how long the current turn has been going. */
const elapsed = (ms: number) => ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))}s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`;

export function Sidebar() {
  const keyLabel = useKeybindingLabels();
  const repos = useApp((s) => s.repos);
  const workspaces = useApp((s) => s.workspaces);

  // New chat covers the page behind it, so nothing else is marked as open.
  const view = useApp((s) => s.newWorkspaceOpen ? null : s.view);
  const goals = useApp((s) => s.goals);
  const toolboxRuns = useToolbox(s => s.runs);
  // One letter per chat, so the list only re-renders when a chat changes group.
  const marks = useApp(s => s.workspaces.map(w => markOf(s, toolboxRuns, w)?.[0] ?? "-").join(""));
  const toolboxWaiting = Object.values(toolboxRuns).filter(r => needsUser(r.state) && !r.shipping && repos.some(repo => repo.id === r.repoId)).length;
  const collapsed = useApp(s => s.sidebarCollapsed);
  const [byProject, setByProject] = useState(false);
  const projects = byProject || !workspaces.length;
  useEffect(() => void usePrReview.getState().loadQueue(), []);
  const working = (w: Workspace) => w.status === "running" || goals[w.id]?.status === "running" || !!runAtWork(toolboxRuns, w.id);
  const groups = sidebarGroups(workspaces, w => marks[workspaces.indexOf(w)] !== "-", working);
  const grouped = [...groups.needs, ...groups.working, ...groups.recent];
  const toCompare = useApp(s => Object.values(s.attemptGroups).filter(g => g.status === "running" && attemptsReady(g.attempts)).length);
  const nav = [
    { label: "New chat", icon: Plus, shortcut: "workbench.newWorkspace", run: () => useApp.getState().setNewWorkspaceOpen(true) },
    { label: "Search", icon: Search, shortcut: "workbench.commandPalette", run: () => useApp.getState().setPaletteOpen(true) },
    { label: "Inbox", icon: Inbox, shortcut: "views.inbox", count: groups.needs.length + toCompare, active: view === "inbox", run: () => useApp.getState().setView(view === "inbox" ? "workspace" : "inbox") },
    { label: "Mission control", icon: Radar, shortcut: "views.control", count: workspaces.filter(working).length,
      active: view === "control" || view === "board", run: () => useApp.getState().setView("control") },
    { label: "Agent Toolbox", icon: Wrench, shortcut: "views.toolbox", count: toolboxWaiting, active: view === "toolbox", run: () => useApp.getState().setView("toolbox") },
  ];
  return (
    <aside data-sidebar className={cn("flex h-full shrink-0 flex-col bg-panel", collapsed ? "w-[52px]" : "w-[232px]")}>
      <div className={cn("flex shrink-0 items-center", collapsed ? "flex-col gap-1 pb-2 pt-3.5" : "h-14 gap-1 pl-4 pr-2")} data-tauri-drag-region>
        {!collapsed && <><OrbitMark size={26} /><span className="ml-1 flex-1 text-[15px] font-semibold tracking-tight">orbit</span><BackForward /></>}
        <button aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={`${collapsed ? "Expand" : "Collapse"} sidebar (${keyLabel("workbench.toggleSidebar")})`}
          className="grid size-7 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg" onClick={() => useApp.getState().setSidebarCollapsed(!collapsed)}>
          <PanelLeft className="size-4" />
        </button>
        {collapsed && <BackForward stacked />}
      </div>
      <nav aria-label="Main" className="shrink-0 px-2">
        {nav.map(({icon: Icon, label, shortcut, active, count, run}) =>
          <ListRow key={label} data-nav={label} aria-label={label} aria-current={active ? "page" : undefined} onClick={run}
            title={label + (shortcut && keyLabel(shortcut) ? " (" + keyLabel(shortcut) + ")" : "")}
            className={cn("relative gap-3 rounded-[8px] text-dim hover:text-fg", active && "bg-raised text-fg", collapsed && "justify-center px-0")}>
            <Icon className="size-4 shrink-0" />
            {!collapsed && <span className="flex-1">{label}</span>}
            {!!count && <span data-nav-count className={cn("text-[12px] tabular-nums text-mute", collapsed && "absolute right-0.5 top-0 text-[10px]")}>{count}</span>}
          </ListRow>)}
      </nav>
      {collapsed ? <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2">
        {[...grouped, ...workspaces.filter(w => !grouped.includes(w)).sort((a, b) => b.updatedAt - a.updatedAt)].map(ws => <CollapsedRow key={ws.id} ws={ws} />)}
      </div> : <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {workspaces.length > 0 && <div role="group" aria-label="Browse chats" className="flex gap-1">
          {(["Chats", "Projects"] as const).map(label => <button key={label}
            className={cn("rounded-full px-2 py-0.5 text-[12px]", byProject === (label === "Projects") ? "bg-hover text-fg" : "text-mute hover:text-fg")}
            aria-pressed={byProject === (label === "Projects")} onClick={() => setByProject(label === "Projects")}>{label}</button>)}
        </div>}
        {!projects && <ChatGroups groups={groups} />}
        <div hidden={!projects} aria-label="Workspaces by project">
        {repos.map((repo) => (
          <RepoGroup key={repo.id} repo={repo} workspaces={workspaces.filter((w) => w.repoId === repo.id)} />
        ))}
        </div>
        {repos.length === 0 && (
          <p className="px-2 pt-6 text-[13px] text-mute">Add a project to start your first chat.</p>
        )}
      </div>}
      <div className={cn("flex shrink-0 items-center gap-1 p-2", collapsed && "flex-col")}>
        <button aria-label="Add project" title="Add project" onClick={() => void pickRepo()}
          className={cn("flex h-8 items-center gap-2 rounded-[8px] text-[13px] text-dim hover:bg-hover hover:text-fg", collapsed ? "w-7 justify-center" : "min-w-0 flex-1 px-2")}>
          <FolderPlus className="size-4 shrink-0"/>{!collapsed && <span className="truncate">Add project</span>}
        </button>
        <button data-nav="Plugins" aria-label="Plugins" title="Plugins" aria-current={view === "plugins" ? "page" : undefined}
          onClick={() => useApp.getState().openPlugins()}
          className={cn("grid size-7 shrink-0 place-items-center rounded-lg hover:bg-hover hover:text-fg", view === "plugins" ? "bg-raised text-fg" : "text-dim")}>
          <Blocks className="size-3.5" />
        </button>
        <SettingsButton />
        <ThemeToggle />
      </div>
    </aside>
  );
}

function ChatGroups({ groups }: { groups: ReturnType<typeof sidebarGroups<Workspace>> }) {
  const [now, setNow] = useState(Date.now());
  const busy = groups.working.length > 0;
  useEffect(() => {
    if (!busy) return;
    const tick = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(tick);
  }, [busy]);
  const summaries = useApp((s) => s.summaries);
  return <>{([["Needs you", groups.needs], ["Working", groups.working], ["Recent", groups.recent]] as const).map(([label, rows]) =>
    rows.length > 0 && <section key={label} aria-label={label} className="mt-3">
      <h2 className="px-2 pb-1 text-[12px] font-normal text-mute">{label}</h2>
      <ul>{rows.map(ws => {
        const started = label === "Working" ? summaries[ws.id]?.turnStartedAt : null;
        return <WorkspaceRow key={ws.id} ws={ws} shortcut time={started ? elapsed(now - started) : undefined} />;
      })}</ul>
    </section>)}</>;
}

/** The dot for a row: the planet while working, white when it waits on you, red when something broke. */
export function ChatDot({ ws }: { ws: Workspace }) {
  const toolboxRuns = useToolbox(s => s.runs);
  const mark = useApp(s => markOf(s, toolboxRuns, ws));
  const unread = useApp((s) => isUnread(ws, s.summaries[ws.id]));
  const goalRunning = useApp((s) => s.goals[ws.id]?.status === "running");
  const toolboxAtWork = runAtWork(toolboxRuns, ws.id);
  if (mark) return <StatusDot status={mark === "failed" ? "error" : "idle"} needsYou={mark === "needs"} unread={unread} />;
  return <>
    <StatusDot status={goalRunning || toolboxAtWork ? "running" : ws.status} unread={unread} />
    {goalRunning && <span className="sr-only">Goal running</span>}
  </>;
}

function CollapsedRow({ ws }: { ws: Workspace }) {
  return <button data-shortcut-id={ws.id} title={ws.name} aria-label={ws.name} className="grid h-8 w-full place-items-center rounded-[8px] hover:bg-hover" onClick={() => useApp.getState().select(ws.id)}><ChatDot ws={ws} /></button>;
}

function SettingsButton() {
  const keyLabel = useKeybindingLabels();
  const active = useApp((s) => s.view === "settings");
  const update = useApp((s) => updateWaiting(s.updateStatus, s.settings?.updateChecks ?? false));
  const name = update ? "Settings, update available" : "Settings";
  return (
    <button
      onClick={() => (active ? useApp.getState().closeSettings() : useApp.getState().openSettings())}
      title={name + (keyLabel("workbench.settings") ? ` (${keyLabel("workbench.settings")})` : "")}
      aria-label={name}
      className={cn("relative grid size-7 shrink-0 place-items-center rounded-lg hover:bg-hover hover:text-fg", active ? "bg-raised text-fg" : "text-dim")}
    >
      <Settings className="size-3.5" />
      {update && <span aria-hidden="true" data-update-dot className="absolute right-1 top-1 size-1.5 rounded-full bg-accent" />}
    </button>
  );
}

function RepoGroup({ repo, workspaces }: { repo: Repo; workspaces: Workspace[] }) {
  const [collapsed, setCollapsed] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const groups = useApp((s) => s.attemptGroups);
  const orchestrations = useApp(s => s.orchestrations);
  // Best of N attempts collapse into one row (at the position of their first member) with A/B/C children.
  const items = useMemo(() => {
    const out: ({ kind: "ws"; ws: Workspace } | { kind: "group"; id: string; members: Workspace[] })[] = [];
    const seen = new Set<string>();
    for (const ws of workspaces) {
      if (Object.values(orchestrations).some(o => o.parts.some(p => p.workspaceId === ws.id || p.reviewerWorkspaceId === ws.id))) continue;
      // A decided group (kept or cancelled) is just a workspace again.
      if (!ws.attemptGroup || (groups[ws.attemptGroup] && groups[ws.attemptGroup].status !== "running")) out.push({ kind: "ws", ws });
      else if (!seen.has(ws.attemptGroup)) {
        seen.add(ws.attemptGroup);
        out.push({ kind: "group", id: ws.attemptGroup, members: workspaces.filter((w) => w.attemptGroup === ws.attemptGroup) });
      }
    }
    return out;
  }, [workspaces, groups, orchestrations]);
  return (
    <section className="mt-3">
      {menu && <RepoMenu repo={repo} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      <button
        onClick={() => setCollapsed((c) => !c)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        data-repo={repo.id}
        className="flex h-6 w-full items-center gap-1 px-2 text-[12px] text-mute hover:text-fg"
      >
        {collapsed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
        <span className="flex-1 truncate text-left">{repo.name}</span>
        <span className="tabular-nums">{workspaces.length}</span>
      </button>
      {!collapsed && (
        <ul className="mt-0.5">
          {items.map((it) => (it.kind === "ws" ? <OrchestrationRow key={it.ws.id} ws={it.ws} members={workspaces} /> : <AttemptGroupRow key={it.id} id={it.id} members={it.members} />))}
        </ul>
      )}
    </section>
  );
}

function OrchestrationRow({ ws, members }: { ws: Workspace; members: Workspace[] }) {
  const o = useApp(s => Object.values(s.orchestrations).find(x => x.leadWorkspaceId === ws.id));
  const [open, setOpen] = useState(true);
  if (!o) return <WorkspaceRow ws={ws} />;
  return <li><div className="flex items-center"><button className="px-1 text-mute" onClick={() => setOpen(!open)} aria-label={open ? "Collapse orchestration" : "Expand orchestration"}>{open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}</button><ul className="min-w-0 flex-1"><WorkspaceRow ws={ws} suffix={`${o.parts.filter(p => p.status === "merged").length}/${o.parts.length}`} /></ul></div>{open && <ul className="ml-4">{o.parts.map(p => { const child = members.find(w => w.id === p.workspaceId); return child ? <WorkspaceRow key={p.id} ws={child} label={`Part ${p.idx + 1}`} /> : null; })}</ul>}</li>;
}

function AttemptGroupRow({ id, members }: { id: string; members: Workspace[] }) {
  const [open, setOpen] = useState(true);
  const group = useApp((s) => s.attemptGroups[id]);
  const selected = useApp((s) => s.view === "attempts" && s.selectedAttemptGroup === id);
  const running = members.some((w) => w.status === "running");
  const title = group?.prompt.split("\n")[0] || members[0].name.replace(/\s·\s[A-D]$/, "");
  return (
    <li>
      <div className={cn("flex h-8 items-center rounded-[8px] pr-2 text-[13px]", selected ? "bg-raised text-fg" : "text-dim hover:bg-hover hover:text-fg")}>
        <button onClick={() => setOpen((o) => !o)} aria-label={open ? "Collapse attempts" : "Expand attempts"} className="grid h-8 w-6 shrink-0 place-items-center text-mute hover:text-fg">
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        <button data-attempt-group={id} onClick={() => useApp.getState().openAttempts(id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          {running && <span aria-label="Running" role="img" className="inline-flex"><WorkingMark /></span>}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className="shrink-0 text-[12px] text-mute">Best of {members.length}</span>
        </button>
      </div>
      {open && (
        <ul className="ml-4">
          {members.map((w, i) => (
            <WorkspaceRow key={w.id} ws={w} label={`Attempt ${"ABCD"[i]}`} />
          ))}
        </ul>
      )}
    </li>
  );
}

type MenuItem = { label: string; run: () => void; danger?: boolean; disabled?: boolean } | "sep";

/** Right-click menu for a repository header. */
function RepoMenu({ repo, x, y, onClose }: { repo: Repo; x: number; y: number; onClose: () => void }) {
  const items: MenuItem[] = [
    { label: "Backlog...", run: () => useApp.getState().openBacklog(repo.id) },
    { label: "Release...", run: () => void useRelease.getState().open(repo.id) },
    { label: "Open repository folder", run: () => void revealItemInDir(repo.path).catch((e) => useApp.getState().setError(String(e))) },
    "sep",
    { label: "Remove from Orbit…", danger: true, run: () => void useApp.getState().removeRepo(repo.id) },
  ];
  return <PopMenu x={x} y={y} items={items} onClose={onClose} />;
}

/** Right-click menu for a workspace row. */
function WorkspaceMenu({ ws, x, y, onRename, onClose }: { ws: Workspace; x: number; y: number; onRename: () => void; onClose: () => void }) {
  const fail = (e: unknown) => useApp.getState().setError(String(e));
  const items: MenuItem[] = [
    { label: ws.pinned ? "Unpin workspace" : "Pin workspace", run: () => void togglePin(ws) },
    { label: "Rename", run: onRename },
    { label: "Reveal in Explorer", run: () => void revealItemInDir(ws.path).catch(fail) },
    { label: "Copy branch name", run: () => void navigator.clipboard.writeText(ws.branch).catch(fail) },
    "sep",
    { label: "New session", run: () => void useApp.getState().newSession(ws.id) },
    { label: "Stop agent", disabled: ws.status !== "running", run: () => void api.interrupt(ws.id).catch(fail) },
    "sep",
    {
      label: "Archive…",
      danger: true,
      run: () => {
        void (async () => {
          const ok = await confirmAction(`Archive "${ws.name}" and delete its worktree?

The branch ${ws.branch} is kept.`, "Archive");
          if (!ok) return;
          try {
            if (await archiveWithWorktree(ws.id, ws.name)) useApp.getState().removeWorkspace(ws.id);
          } catch (e) {
            fail(e);
          }
        })();
      },
    },
  ];
  return <PopMenu x={x} y={y} items={items} onClose={onClose} />;
}

/** Floating menu; closes on any outside click, blur, resize or Escape. */
function PopMenu({ items, x, y, onClose }: { items: MenuItem[]; x: number; y: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
    const close = () => onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", key);
    };
  }, [x, y, onClose]);

  return (
    <Menu onDismiss={() => onClose()}
      ref={ref}
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      className="fixed z-50 min-w-[200px] rounded-[14px] bg-raised p-2 shadow-pop"
    >
      {items.map((it, i) =>
        it === "sep" ? (
          <div key={i} className="my-1 border-t border-line" />
        ) : (
          <button
            key={it.label}
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.run();
            }}
            className={cn(menuRow, it.danger && "text-bad")}
          >
            {it.label}
          </button>
        ),
      )}
    </Menu>
  );
}

function WorkspaceRow({ ws, label, suffix, shortcut, time }: { shortcut?: boolean; ws: Workspace; label?: string; suffix?: string; time?: string }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(ws.name);
  const commitRename = () => {
    setRenaming(false);
    const name = draft.trim();
    if (name && name !== ws.name) void api.renameWorkspace(ws.id, name).catch((e) => useApp.getState().setError(String(e)));
  };
  const selected = useApp((s) => s.view === "workspace" && s.selectedId === ws.id);
  const picked = useApp((s) => s.bulk.includes(ws.id));
  const unread = useApp((s) => isUnread(ws, s.summaries[ws.id]));
  const totals = diffTotals(useApp((s) => s.changes[ws.id]));
  const running = ws.status === "running";
  const plan = useApp((s) => s.plans[ws.id]);
  const waitName = useApp((s) => (ws.afterWorkspaceId ? s.workspaces.find((w) => w.id === ws.afterWorkspaceId)?.name : undefined));
  useEffect(() => {
    if (running) useApp.getState().ensurePlan(ws.id);
  }, [running, ws.id]);
  const planDone = plan ? plan.items.filter((i) => i.status === "done").length : 0;
  return (
    <li>
      {renaming && (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          aria-label="Workspace name"
          className="h-8 w-full rounded-[8px] bg-raised px-2 text-[13px]"
        />
      )}
      {menu && (
        <WorkspaceMenu
          ws={ws}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onRename={() => {
            setDraft(ws.name);
            setRenaming(true);
          }}
        />
      )}
      <button
        data-workspace={shortcut ? undefined : ws.id} data-shortcut-id={shortcut ? ws.id : undefined}
        title={`${ws.name} · ${ws.agent} · ${ws.branch} · +${totals.additions} −${totals.deletions}${running && plan?.items.length ? ` · plan ${planDone}/${plan.items.length}` : ""}`}
        onClick={(e) => (e.ctrlKey || e.metaKey ? useApp.getState().toggleBulk(ws.id) : useApp.getState().select(ws.id))}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        className={cn(
          renaming && "hidden",
          "flex h-8 w-full items-center gap-2 overflow-hidden rounded-[8px] px-2 text-left text-[13px]",
          selected ? "bg-raised text-fg" : "text-dim hover:bg-hover hover:text-fg",
          picked && "bg-hover text-fg ring-1 ring-inset ring-fg",
        )}
      >
        <ChatDot ws={ws} />
        <span className={cn("min-w-0 flex-1 truncate", unread && "font-medium text-fg")}>{label ?? ws.name}</span>
        {suffix && <span className="shrink-0 text-[12px] tabular-nums text-mute">{suffix}</span>}
        {ws.afterWorkspaceId && (
          <span data-testid="waiting-chip" title={waitingLabel(ws, () => waitName) ?? ""} className="shrink-0 text-mute">
            <Clock className="size-3" />
            <span className="sr-only">Waiting</span>
          </span>
        )}
        {!suffix && !ws.afterWorkspaceId && <TargetBadge targetId={ws.targetId} compact />}
        {!suffix && !ws.targetId && !ws.afterWorkspaceId && ws.routineId && (
          <span title="Started by a routine" className="shrink-0 text-mute">
            <Clock className="size-3" />
          </span>
        )}
        {time && <span data-elapsed className="shrink-0 text-[12px] tabular-nums text-mute">{time}</span>}
      </button>
    </li>
  );
}


export async function togglePin(ws: Workspace) {
  try { useApp.getState().upsertWorkspace(await api.pinWorkspace(ws.id,!ws.pinned)); }
  catch (e) { useApp.getState().setError(String(e)); }
}
