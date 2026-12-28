import { updateWaiting } from "../lib/updates";
import { recents } from "../lib/recents";
import { Menu, ListRow } from "./ui";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Target, Radar, Blocks, ChevronDown, ChevronRight,  Clock, FolderPlus,  Inbox,  PanelLeft, Plus, Search, Settings, Wrench } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { attentionReason, hasApproval, isUnread } from "../lib/attention";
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
import {  OrbitMark, StatusDot, ThemeToggle, cn } from "./ui";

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

export function Sidebar() {
  const keyLabel = useKeybindingLabels();
  const repos = useApp((s) => s.repos);
  const workspaces = useApp((s) => s.workspaces);

  const view = useApp((s) => s.view);
  const summaries = useApp((s) => s.summaries);
  const prs = useApp((s) => s.prs);
  const reviews = useApp((s) => s.reviews);
  const usage = useApp((s) => s.usage);
  const handoffSuggestAt = useApp((s) => s.settings?.handoffSuggestAt ?? 80);
  const goals = useApp((s) => s.goals);
  const orchestrations = useApp(s => s.orchestrations);
  const approvals = useApp((s) => s.approvals);
  const toolboxRuns = useToolbox(s => s.runs);
  const needsYou = workspaces.filter((w) => attentionReason(w, summaries[w.id], prs[w.id], undefined, reviews[w.id]?.review, { contextTokens: usage[w.id]?.contextTokens ?? null, contextWindow: usage[w.id]?.contextWindow ?? null, suggestAt: handoffSuggestAt }, goals[w.id], Object.values(orchestrations).find(o => o.leadWorkspaceId === w.id), undefined, hasApproval(approvals, w.id), waitingRun(toolboxRuns, w.id)?.updatedAt)).length;
  const toolboxWaiting = Object.values(toolboxRuns).filter(r => needsUser(r.state) && !r.shipping && repos.some(repo => repo.id === r.repoId)).length;
  const collapsed = useApp(s => s.sidebarCollapsed);
  const pinned = workspaces.filter(w => w.pinned);
  const [byProject, setByProject] = useState(false);
  const projects = byProject || !workspaces.length;
  useEffect(() => void usePrReview.getState().loadQueue(), []);
  const nav = [
    { label: "New chat", icon: Plus, shortcut: "workbench.newWorkspace", run: () => useApp.getState().setNewWorkspaceOpen(true) },
    { label: "Search", icon: Search, shortcut: "workbench.commandPalette", run: () => useApp.getState().setPaletteOpen(true) },
    { label: "Inbox", icon: Inbox, shortcut: "views.inbox", count: needsYou, active: view === "inbox", run: () => useApp.getState().setView(view === "inbox" ? "workspace" : "inbox") },
    { label: "Mission control", icon: Radar, shortcut: "views.control",
      count: workspaces.filter(w => w.status === "running" || goals[w.id]?.status === "running" || runAtWork(toolboxRuns, w.id)).length,
      active: view === "control" || view === "board", run: () => useApp.getState().setView("control") },
    { label: "Agent Toolbox", icon: Wrench, shortcut: "views.toolbox", count: toolboxWaiting, active: view === "toolbox", run: () => useApp.getState().setView("toolbox") },
  ];
  return (
    <aside className={cn("flex h-full shrink-0 flex-col border-r border-line bg-panel", collapsed ? "w-[52px]" : "w-[232px]")}>
      <div className="flex h-12 shrink-0 items-center gap-2 px-3" data-tauri-drag-region>
        {!collapsed && <><OrbitMark size={28} /><span className="flex-1 text-[15px] font-semibold tracking-tight">orbit</span></>}
        <button aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={`${collapsed ? "Expand" : "Collapse"} sidebar (${keyLabel("workbench.toggleSidebar")})`}
          className="grid size-7 place-items-center rounded text-dim hover:bg-hover" onClick={() => useApp.getState().setSidebarCollapsed(!collapsed)}>
          <PanelLeft className="size-4" />
        </button>
      </div>
      <nav aria-label="Main" className="shrink-0 space-y-0.5 px-2 py-1">
        {nav.map(({icon: Icon, label, shortcut, active, count, run}) =>
          <ListRow key={label} data-nav={label} aria-label={label} aria-current={active ? "page" : undefined} onClick={run}
            title={label + (shortcut && keyLabel(shortcut) ? " (" + keyLabel(shortcut) + ")" : "")}
            className={cn("relative gap-3 font-medium text-dim hover:text-fg", active && "bg-raised text-fg", collapsed && "justify-center px-0")}>
            <Icon className="size-4 shrink-0" />
            {!collapsed && <span className="flex-1">{label}</span>}
            {!!count && <span data-nav-count className={cn("rounded bg-hover px-1.5 text-[12px] tabular-nums",collapsed && "absolute top-0 right-0 px-1 text-[10px]")}>{count}</span>}
          </ListRow>)}
      </nav>
      {collapsed ? <div className="min-h-0 flex-1 overflow-y-auto px-2">
        {workspaces.map(ws => <button key={ws.id} data-shortcut-id={ws.id} title={ws.name} aria-label={ws.name} className="grid h-8 w-full place-items-center rounded hover:bg-hover" onClick={() => useApp.getState().select(ws.id)}><StatusDot status={ws.status} unread={isUnread(ws,summaries[ws.id])} /></button>)}
      </div> : <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {workspaces.length > 0 && <div role="group" aria-label="Browse chats" className="mb-2 mt-4 flex items-center gap-1 border-b border-line">
          {(["Recents", "Projects"] as const).map(label => <button key={label}
            className={cn("flex-1 border-b-2 py-2 text-[12px] font-medium", byProject === (label === "Projects") ? "border-fg text-fg" : "border-transparent text-mute hover:text-fg")}
            aria-pressed={byProject === (label === "Projects")} onClick={() => setByProject(label === "Projects")}>{label}</button>)}
        </div>}
        {!projects && [{label:"Pinned",rows:pinned},{label:"Recents",rows:recents(workspaces)}].map(({label,rows}) =>
          rows.length > 0 && <section key={label} aria-label={label}>
            {pinned.length > 0 && <h2 className="mb-1 mt-3 px-2 text-[12px] text-mute">{label}</h2>}
            <ul>{rows.map(ws => <WorkspaceRow key={ws.id} ws={ws} shortcut />)}</ul>
          </section>)}
        <div hidden={!projects} aria-label="Workspaces by project">
        {repos.map((repo) => (
          <RepoGroup key={repo.id} repo={repo} workspaces={workspaces.filter((w) => w.repoId === repo.id)} />
        ))}
        </div>
        {repos.length === 0 && (
          <p className="px-2 pt-6 text-center text-[12px] leading-relaxed text-mute">
            Add a repository to start running agents in parallel worktrees.
          </p>
        )}
      </div>}
      <div className={cn("flex shrink-0 items-center gap-1 border-t border-line p-2", collapsed && "flex-col")}>
        {!collapsed && <button aria-label="Add repository" title="Add repository" onClick={() => void pickRepo()} className="flex flex-1 items-center gap-2 rounded px-2 py-1 text-[12px] text-dim hover:bg-hover"><FolderPlus className="size-4"/>Add repo</button>}
        <button data-nav="Plugins" aria-label="Plugins" title="Plugins" aria-current={view === "plugins" ? "page" : undefined}
          onClick={() => useApp.getState().openPlugins()}
          className={cn("grid size-7 place-items-center rounded hover:bg-hover", view === "plugins" ? "bg-raised text-fg" : "text-dim")}>
          <Blocks className="size-4" />
        </button>
        <SettingsButton />
        <ThemeToggle />
      </div>
    </aside>
  );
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
      className={cn("relative grid size-7 shrink-0 place-items-center rounded-[4px] hover:bg-hover hover:text-fg", active ? "bg-raised text-fg" : "text-dim")}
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
        className="label flex h-6 w-full items-center gap-1 px-2 text-mute hover:text-dim"
      >
        {collapsed ? <ChevronRight className="size-3" strokeWidth={3} /> : <ChevronDown className="size-3" strokeWidth={3} />}
        <span className="flex-1 truncate text-left">{repo.name}</span>
        <span>{workspaces.length}</span>
      </button>
      {!collapsed && (
        <ul className="mt-0.5 space-y-px">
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
  return <li><div className="flex items-center"><button className="px-1 text-mute" onClick={() => setOpen(!open)} aria-label={open ? "Collapse orchestration" : "Expand orchestration"}>{open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}</button><ul className="min-w-0 flex-1"><WorkspaceRow ws={ws} suffix={`${o.parts.filter(p => p.status === "merged").length}/${o.parts.length}`} /></ul></div>{open && <ul className="ml-4 space-y-px border-l border-line pl-1">{o.parts.map(p => { const child = members.find(w => w.id === p.workspaceId); return child ? <WorkspaceRow key={p.id} ws={child} label={`Part ${p.idx + 1}`} /> : null; })}</ul>}</li>;
}

function AttemptGroupRow({ id, members }: { id: string; members: Workspace[] }) {
  const [open, setOpen] = useState(true);
  const group = useApp((s) => s.attemptGroups[id]);
  const selected = useApp((s) => s.view === "attempts" && s.selectedAttemptGroup === id);
  const running = members.some((w) => w.status === "running");
  const title = group?.prompt.split("\n")[0] || members[0].name.replace(/\s·\s[A-D]$/, "");
  return (
    <li>
      <div className={cn("relative flex h-8 items-center rounded-[4px] pr-2 text-[12px] font-medium transition-colors", selected ? "bg-raised text-fg" : "text-dim hover:bg-hover/70 hover:text-fg")}>
        <button onClick={() => setOpen((o) => !o)} aria-label={open ? "Collapse attempts" : "Expand attempts"} className="grid h-8 w-6 shrink-0 place-items-center text-mute hover:text-dim">
          {open ? <ChevronDown className="size-3" strokeWidth={3} /> : <ChevronRight className="size-3" strokeWidth={3} />}
        </button>
        <button data-attempt-group={id} onClick={() => useApp.getState().openAttempts(id)} className="relative flex min-w-0 flex-1 items-center gap-2 text-left">
          {selected && <span className="absolute inset-y-0 -left-6 w-[3px] bg-accent" />}
          {running && <span className="size-2 shrink-0 bg-run" aria-label="Running" />}
          <span className="relative min-w-0 flex-1 truncate">{title}</span>
          <span className="relative shrink-0 text-[11px] text-mute">Best of {members.length}</span>
        </button>
      </div>
      {open && (
        <ul className="ml-4 space-y-px border-l border-line pl-1">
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
      className="fixed z-50 min-w-[190px] rounded-[6px] border-[1.5px] border-line-strong bg-raised p-1 shadow-pop"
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
            className={cn(
              "flex h-7 w-full items-center rounded-[4px] px-2.5 text-left text-[12.5px] font-medium disabled:opacity-40",
              it.danger ? "text-bad hover:bg-hover" : "text-dim hover:bg-hover hover:text-fg",
            )}
          >
            {it.label}
          </button>
        ),
      )}
    </Menu>
  );
}

function WorkspaceRow({ ws, label, suffix, shortcut }: { shortcut?: boolean; ws: Workspace; label?: string; suffix?: string }) {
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
  const goal = useApp((s) => s.goals[ws.id]);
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
          className="h-8 w-full rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium focus:outline-none"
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
        title={`${ws.name} · ${ws.agent} · ${ws.branch} · +${totals.additions} −${totals.deletions}`}
        onClick={(e) => (e.ctrlKey || e.metaKey ? useApp.getState().toggleBulk(ws.id) : useApp.getState().select(ws.id))}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        className={cn(
          renaming && "hidden",
          "group relative flex h-8 w-full items-center gap-2.5 overflow-hidden rounded-[4px] px-2 text-left text-[12px] font-medium transition-colors",
          selected ? "bg-raised text-fg" : "text-dim hover:bg-hover/70 hover:text-fg",
          picked && "bg-hover text-fg ring-[1.5px] ring-inset ring-fg",
        )}
      >
        {/* A running goal replaces the status dot so the narrow row keeps room for the name. */}
        {goal?.status === "running" ? <Target className="relative size-3 shrink-0 text-run" aria-label="Goal running" /> : <StatusDot status={ws.status} unread={unread} />}
        <span className={cn("relative min-w-0 flex-1 truncate", unread && "text-fg")}>{label ?? ws.name}</span>
        {suffix && <span className="relative shrink-0 text-[10px] text-mute">{suffix}</span>}
        {ws.afterWorkspaceId && (
          <span data-testid="waiting-chip" title={waitingLabel(ws, () => waitName) ?? ""} className="relative flex max-w-[96px] shrink-0 items-center gap-1 truncate text-[10px] text-mute">
            <Clock className="size-3" />
            Waiting
          </span>
        )}
        {!suffix && !ws.afterWorkspaceId && <TargetBadge targetId={ws.targetId} compact />}
        {!suffix && !ws.targetId && !ws.afterWorkspaceId && ws.routineId && (
          <span title="Started by a routine" className="relative shrink-0 text-mute">
            <Clock className="size-3" />
          </span>
        )}
        {!suffix && !ws.targetId && !ws.afterWorkspaceId && !ws.routineId && running && plan && plan.items.length > 0 && (
          <span title="Plan progress" className="relative shrink-0 text-[10.5px] font-medium tabular-nums text-mute">
            {planDone}/{plan.items.length}
          </span>
        )}
      </button>
    </li>
  );
}


export async function togglePin(ws: Workspace) {
  try { useApp.getState().upsertWorkspace(await api.pinWorkspace(ws.id,!ws.pinned)); }
  catch (e) { useApp.getState().setError(String(e)); }
}
