import { Target } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { reasonMeta, timeAgo, type Reason } from "../lib/attention";
import { COLUMNS, columnFor, moveAllowed, rangeBetween, recentlyArchived, type Column } from "../lib/board";
import { api, backlogApi, type BacklogItem, type Goal, type PrStatus, type Workspace } from "../lib/ipc";
import { diffTotals, useApp } from "../stores/app";
import { reasonOf } from "../stores/bulk";
import { runAtWork, useToolbox } from "../stores/toolbox";
import { AgentIcon, DiffStat, StatusDot, Tabs, cn, PageTitle } from "./ui";
import { MissionControl, headline } from "./MissionControl";
import { finished } from "../lib/missionControl";

/** Workspaces dragged to Done this session: they have no reason left, so they would otherwise vanish from the board. */
const settled = new Set<string>();

type WsCard = { key: string; column: Column; kind: "ws"; ws: Workspace; reason: Reason | null };
/** Why the inbox lists this card's chat, if it does. */
const reasonFor = (card: Card) => (card.kind === "ws" ? card.reason : null);
type Card =
  | WsCard
  | { key: string; column: "backlog"; kind: "backlog"; item: BacklogItem }
  | { key: string; column: "done"; kind: "archived"; ws: Workspace };

const checksTone = (pr: PrStatus) => (pr.checks.failed > 0 ? "bg-bad" : pr.checks.pending > 0 ? "bg-warn" : "bg-ok");

/** The fleet as columns: what is queued, running, waiting on you, in review and finished. */
export function Board() {
  const liveView = useApp(s => s.view === "control");
  const approvals = useApp(s => s.approvals);
  const workspaces = useApp((s) => s.workspaces);
  const repos = useApp((s) => s.repos);
  const summaries = useApp((s) => s.summaries);
  const prs = useApp((s) => s.prs);
  const goals = useApp((s) => s.goals);
  const reviews = useApp((s) => s.reviews);
  const usage = useApp((s) => s.usage);
  const forecast = useApp((s) => s.forecast);
  const orchestrations = useApp((s) => s.orchestrations);
  const attemptGroups = useApp((s) => s.attemptGroups);
  const settings = useApp((s) => s.settings);
  // Toolbox runs feed reasonOf.
  const toolboxRuns = useToolbox((s) => s.runs);
  const bulk = useApp((s) => s.bulk);
  const [chosenRepo, setRepoId] = useState<string>("");
  // The filter of a project that has since been removed no longer applies.
  const repoId = useApp((s) => s.repos.some((r) => r.id === chosenRepo)) ? chosenRepo : "";
  const [backlog, setBacklog] = useState<BacklogItem[]>([]);
  const [archived, setArchived] = useState<Workspace[]>([]);
  const [backlogReady, setBacklogReady] = useState(false);
  const [archivesReady, setArchivesReady] = useState(false);
  const [drag, setDrag] = useState<Card | null>(null);
  const [over, setOver] = useState<Column | null>(null);
  const [tick, setTick] = useState(0);

  const refreshBacklog = useCallback(async () => {
    try {
      setBacklog(await backlogApi.list());
    } catch (e) {
      useApp.getState().setError("Could not load the backlog. Reopen this view to retry. " + String(e));
    } finally {
      setBacklogReady(true);
    }
  }, []);
  useEffect(() => {
    void refreshBacklog();
    let off: (() => void) | undefined;
    let live = true;
    backlogApi.onChanged(() => void refreshBacklog()).then((u) => (live ? (off = u) : u()), e => {
      if (live) useApp.getState().setError("Couldn’t watch backlog changes. Reopen this view to retry. " + String(e));
    });
    return () => {
      live = false;
      off?.();
    };
  }, [refreshBacklog]);
  // Archived workspaces come from the backend; refetch whenever the live list changes.
  useEffect(() => {
    let live = true;
    api.listArchivedWorkspaces().then(rows => {
      if (live) setArchived(rows);
    }, e => {
      if (live) useApp.getState().setError("Could not load archives. Reopen this view to retry. " + String(e));
    }).finally(() => { if (live) setArchivesReady(true); });
    return () => { live = false; };
  }, [workspaces.length]);
  // PR state decides Review and Done, so keep it fresh while the board is open.
  useEffect(() => {
    let cancelled = false;
    const refreshAll = async () => {
      for (const w of useApp.getState().workspaces) {
        if (cancelled) return;
        await useApp.getState().refreshPr(w.id);
      }
    };
    void refreshAll();
    const t = window.setInterval(() => void refreshAll(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);

  const repoName = useMemo(() => Object.fromEntries(repos.map((r) => [r.id, r.name])), [repos]);
  const { columns, hidden } = useMemo(() => {
    const cols: Record<Column, Card[]> = { backlog: [], running: [], needs: [], review: [], done: [] };
    const state = useApp.getState();
    const wsCards: WsCard[] = [];
    let idle = 0;
    for (const ws of workspaces) {
      if (repoId && ws.repoId !== repoId) continue;
      if (ws.attemptGroup && attemptGroups[ws.attemptGroup]?.status === "running") continue;
      const reason = reasonOf(state, ws);
      let col = columnFor(ws, summaries[ws.id], prs[ws.id], goals[ws.id], reason, runAtWork(toolboxRuns, ws.id));
      if (settled.has(ws.id) && col !== "running") col = "done";
      if (!col) {
        idle += 1;
        continue;
      }
      wsCards.push({ key: ws.id, column: col, kind: "ws", ws, reason });
    }
    wsCards.sort((a, b) => (summaries[b.ws.id]?.lastActivityTs ?? 0) - (summaries[a.ws.id]?.lastActivityTs ?? 0));
    for (const c of wsCards) cols[c.column].push(c);
    for (const item of backlog.filter((i) => i.status === "queued" && (!repoId || i.repoId === repoId)).sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)) {
      cols.backlog.push({ key: item.id, column: "backlog", kind: "backlog", item });
    }
    const live = new Set(workspaces.map((w) => w.id));
    for (const ws of archived.filter((w) => !live.has(w.id) && recentlyArchived(w) && (!repoId || w.repoId === repoId)).sort((a, b) => b.updatedAt - a.updatedAt)) {
      cols.done.push({ key: ws.id, column: "done", kind: "archived", ws });
    }
    return { columns: cols, hidden: idle };
    // reasonOf reads the whole store, so these are its inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces, approvals, summaries, prs, goals, reviews, usage, forecast, orchestrations, attemptGroups, settings, backlog, archived, repoId, tick, toolboxRuns]);

  const drop = (to: Column) => {
    const card = drag;
    setDrag(null);
    setOver(null);
    if (!card || !moveAllowed(card.column, to, reasonFor(card))) return;
    if (card.kind === "backlog") {
      backlogApi.startNow(card.item.id).catch((e) => useApp.getState().setError(String(e))).finally(() => void refreshBacklog());
    } else if (card.kind === "ws") {
      settled.add(card.ws.id);
      void useApp.getState().dismiss(card.ws.id).finally(() => setTick((n) => n + 1));
    }
  };

  const pick = (card: Card, e: React.MouseEvent) => {
    if (card.kind === "archived") return;
    if (card.kind === "backlog") return useApp.getState().openBacklog(card.item.repoId);
    const s = useApp.getState();
    if (e.shiftKey) {
      const order = columns[card.column].flatMap((c) => (c.kind === "ws" ? [c.ws.id] : []));
      const range = rangeBetween(order, s.bulkAnchor, card.ws.id);
      s.setBulk([...new Set([...s.bulk, ...range])], card.ws.id);
    } else if (e.ctrlKey || e.metaKey) s.toggleBulk(card.ws.id);
    else s.select(card.ws.id);
  };

  const controls = <>
        <select
          aria-label="Repository"
          value={repoId}
          onChange={(e) => setRepoId(e.target.value)}
          className="h-7 max-w-48 rounded bg-panel px-2 text-[13px] text-fg"
        >
          <option value="">All projects</option>
          {repos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <Tabs value={liveView ? "Live" : "Board"} options={["Live", "Board"] as const}
          onChange={tab => useApp.getState().setView(tab === "Live" ? "control" : "board")} />
  </>;
  const done = columns.review.filter((c) => c.kind === "ws" && !!c.reason && finished.has(c.reason)).length;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={liveView ? "mission-control" : "board"}>
      {!liveView && <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-4 px-6 py-2.5">
        <h1 className="mr-auto text-[15px] font-semibold">Mission control</h1>
        {controls}
      </div>}
      {liveView ? <MissionControl controls={controls} repoId={repoId} repoName={repoName} archived={archived} backlog={backlog}
        loading={!archivesReady || !backlogReady} refresh={refreshBacklog} /> : <>
      <div className="shrink-0 px-6 pb-2 pt-2">
        <PageTitle sub={[done && `${done} finished, ready for a look`, hidden && `${hidden} idle not shown`].filter(Boolean).join(" · ") || undefined}>{headline(columns.needs.length, columns.running.length)}</PageTitle>
      </div>
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 py-3">
        {COLUMNS.map((col) => {
          const cards = columns[col.id];
          const allowed = !!drag && moveAllowed(drag.column, col.id, reasonFor(drag));
          return (
            <section
              key={col.id}
              data-testid={`board-col-${col.id}`}
              title={col.id === "running" ? "Drag a queued task here to start it" : col.id === "done" ? "Drag a card from Needs you or Review here to dismiss it" : undefined}
              onDragOver={(e) => {
                if (!drag) return;
                e.dataTransfer.dropEffect = allowed ? "move" : "none";
                if (allowed) e.preventDefault();
                setOver(col.id);
              }}
              onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                drop(col.id);
              }}
              className={cn(
                "flex min-w-[220px] flex-1 basis-0 flex-col rounded-2xl",
                drag && allowed && "bg-hover/50",
                drag && !allowed && over === col.id && "cursor-not-allowed opacity-60",
              )}
            >
              <h2 className="flex items-center gap-2 px-3 py-2 text-[13px] font-medium text-mute">
                {col.label}
                <span className="tabular-nums">{cards.length}</span>
              </h2>
              <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-2">
                {cards.length === 0 && <li className="px-3 py-2 text-[13px] text-mute">Nothing here</li>}
                {cards.map((card) => (
                  <li key={card.key}>
                    <BoardCard
                      card={card}
                      repo={repoName[card.kind === "backlog" ? card.item.repoId : card.ws.repoId]}
                      selected={card.kind === "ws" && bulk.includes(card.ws.id)}
                      dragging={drag?.key === card.key}
                      onClick={(e) => pick(card, e)}
                      onDragStart={() => setDrag(card)}
                      onDragEnd={() => (setDrag(null), setOver(null))}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      </>}
    </div>
  );
}

function BoardCard({ card, repo, selected, dragging, onClick, onDragStart, onDragEnd }: {
  card: Card;
  repo: string | undefined;
  selected: boolean;
  dragging: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const base = "w-full rounded-xl border bg-panel p-3 text-left";
  const drags = {
    draggable: card.kind !== "archived",
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("text/plain", card.key);
      e.dataTransfer.effectAllowed = "move";
      onDragStart();
    },
    onDragEnd,
  };
  if (card.kind === "backlog") {
    const { item } = card;
    return (
      <button {...drags} data-board-card={item.id} onClick={onClick} className={cn(base, "border-transparent hover:border-line-strong", dragging && "opacity-40")}>
        <p className="line-clamp-2 text-[13px] font-medium text-fg">{item.text}</p>
        <div className="mt-1.5 flex items-center gap-2 text-[12px] text-mute">
          {item.agent && <AgentIcon agent={item.agent} className="size-3" />}
          <span title={repo} className="min-w-0 flex-1 truncate">{repo}</span>
          {item.runAsGoal && <Target className="size-3 shrink-0" aria-label="Runs as a goal" />}
        </div>
      </button>
    );
  }
  if (card.kind === "archived") {
    const { ws } = card;
    return (
      <div data-board-card={ws.id} className={cn(base, "border-transparent")}>
        <p title={ws.name} className="truncate text-[13px] font-medium text-dim">{ws.name}</p>
        <div className="mt-1.5 flex items-center gap-2 text-[12px] text-mute">
          <AgentIcon agent={ws.agent} className="size-3" />
          <span title={repo} className="min-w-0 flex-1 truncate">{repo}</span>
          <span className="shrink-0">Archived {timeAgo(ws.updatedAt)}</span>
        </div>
      </div>
    );
  }
  return <WorkspaceCard card={card} repo={repo} selected={selected} dragging={dragging} onClick={onClick} base={base} drags={drags} />;
}

function WorkspaceCard({ card, repo, selected, dragging, onClick, base, drags }: {
  card: WsCard;
  repo: string | undefined;
  selected: boolean;
  dragging: boolean;
  onClick: (e: React.MouseEvent) => void;
  base: string;
  drags: React.HTMLAttributes<HTMLButtonElement>;
}) {
  const { ws, reason } = card;
  const pr = useApp((s) => s.prs[ws.id]);
  const goal = useApp((s) => s.goals[ws.id]);
  const totals = diffTotals(useApp((s) => s.changes[ws.id]));
  const meta = reason ? reasonMeta(reason) : null;
  return (
    <button
      {...drags}
      data-board-card={ws.id}
      aria-pressed={selected}
      onClick={onClick}
      className={cn(base, selected ? "border-fg bg-raised" : "border-transparent hover:border-line-strong", dragging && "opacity-40")}
    >
      <div className="flex items-center gap-2">
        <StatusDot status={ws.status} />
        <span title={ws.name} className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{ws.name}</span>
        <AgentIcon agent={ws.agent} className="size-3" />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-mute">
        <span title={repo} className="min-w-0 max-w-full truncate">{repo}</span>
        <DiffStat additions={totals.additions} deletions={totals.deletions} />
        {pr && pr.state !== "CLOSED" && (
          <span className="inline-flex items-center gap-1 tabular-nums" title={`PR ${pr.state.toLowerCase()}`}>
            #{pr.number}
            <span className={cn("size-1.5", checksTone(pr))} />
          </span>
        )}
        <GoalProgress goal={goal} />
      </div>
      {meta && <p className={cn("mt-1 text-[12px] font-medium", meta.tone)}>{meta.label}</p>}
    </button>
  );
}

function GoalProgress({ goal }: { goal: Goal | undefined }) {
  if (!goal || ["done", "failed", "stopped"].includes(goal.status)) return null;
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={goal.objective}>
      <Target className="size-3" />
      {goal.turnsUsed}/{goal.maxTurns}
    </span>
  );
}
