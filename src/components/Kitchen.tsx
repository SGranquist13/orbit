import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { reasonMeta, timeAgo, type Reason } from "../lib/attention";
import { confirmAction } from "../lib/confirm";
import { api, backlogApi, orchestratorApi, type Approval, type BacklogItem, type OrchestrationView, type Workspace } from "../lib/ipc";
import { stationFor, stations, type Station } from "../lib/kitchen";
import { diffTotals, useApp } from "../stores/app";
import { reasonOf } from "../stores/bulk";
import { usePrReview } from "../stores/prReview";
import { usePreview } from "../stores/preview";
import { agentLabel, Button, cn, DiffStat, EmptyState, Skeleton } from "./ui";
import { DishArt, Stove } from "./DishArt";
import "./kitchen.css";

type Entry = {
  id: string;
  name: string;
  repo: string;
  agent: string;
  station: Station;
  since: number;
  step: string;
  message: string;
  ws?: Workspace;
  queued?: BacklogItem;
  archived?: boolean;
  split?: OrchestrationView;
  approval?: Approval;
  failed?: boolean;
};

type KitchenProps = {
  repoId: string;
  repoName: Record<string, string>;
  backlog: BacklogItem[];
  archived: Workspace[];
  loading: boolean;
  refresh: () => Promise<void>;
};

function describeStep(station: Station, reason: Reason | null, ws: Workspace, split?: OrchestrationView) {
  const state = useApp.getState();
  if (station === "needs") {
    if (reason) return reasonMeta(reason).label;
    return state.summaries[ws.id]?.lastTurnError || split?.error || "Run failed";
  }
  if (station === "served") return "Merged";
  if (station === "prep") {
    if (split?.status === "proposed") return "Ready to start";
    if (ws.afterWorkspaceId) return "Waiting for " + (state.workspaces.find(w => w.id === ws.afterWorkspaceId)?.name || "another workspace");
    return "Not started";
  }
  if (split?.parts.length) return split.parts.filter(p => p.status === "merged").length + " of " + split.parts.length + " parts merged";
  const checks = state.goals[ws.id]?.lastCheck;
  if (checks?.length) return checks.filter(c => c.ok).length + " of " + checks.length + " checks passed";
  if (station === "ready") return state.prs[ws.id]?.state === "OPEN" ? "PR #" + state.prs[ws.id]?.number + " open" : "Finished";
  const plan = state.plans[ws.id]?.items;
  const current = plan?.find(item => item.status === "inProgress");
  if (current) return current.text;
  return state.goals[ws.id]?.objective || state.summaries[ws.id]?.lastAssistantText || "Working";
}

function collect({ repoId, repoName, backlog, archived }: KitchenProps, now: number) {
  const groups: Record<Station, Entry[]> = { needs: [], heat: [], ready: [], prep: [], served: [] };
  const s = useApp.getState();
  const live = new Set(s.workspaces.map(w => w.id));
  const leads = new Map(Object.values(s.orchestrations).map(o => [o.leadWorkspaceId, o]));
  const children = new Set([...leads.values()].filter(o => live.has(o.leadWorkspaceId))
    .flatMap(o => o.parts.map(p => p.workspaceId)));
  const belongs = (w: { repoId: string }) => !repoId || w.repoId === repoId;
  for (const ws of s.workspaces.filter(belongs)) {
    const id = ws.id;
    const reason = reasonOf(s, ws);
    const split = leads.get(id);
    const goal = s.goals[id];
    const pr = s.prs[id];
    const summary = s.summaries[id];
    const approval = s.approvals.find(a => a.workspaceId === id && a.status === "pending");
    const station = stationFor({
      status: ws.status, reason: approval ? "approval" : reason, waiting: !!ws.afterWorkspaceId,
      split: split?.status, goal: goal?.status, changed: !!s.changes[id]?.length || ws.ahead > 0,
      pr: pr?.state, mergedAt: pr?.mergedAt,
    }, now);
    // Parts live under their lead. A blocked part must still surface its own action.
    if (!station || (children.has(id) && station !== "needs")) continue;
    const message = summary?.lastAssistantText || summary?.lastUserText || "";
    const since = approval?.createdAt ?? (station === "served" ? pr?.mergedAt :
      station === "heat" && goal?.status === "running" ? goal.startedAt :
      split?.updatedAt ?? summary?.lastActivityTs) ?? ws.updatedAt;
    groups[station].push({
      id, ws, station, split, since, approval, message, name: ws.name, repo: repoName[ws.repoId], agent: agentLabel[ws.agent],
      step: approval?.summary ?? describeStep(station, reason, ws, split),
      failed: station === "needs" && (ws.status === "error" || !!ws.checksFailed || !!pr?.checks.failed ||
        goal?.status === "failed" || split?.parts.some(p => p.status === "failed") || reason === "error"),
    });
  }
  for (const item of backlog.filter(i => belongs(i) && i.status === "queued").sort((a,b) => a.priority - b.priority || a.createdAt - b.createdAt)) {
    groups.prep.push({ id: "queue-" + item.id, name: item.text, repo: repoName[item.repoId],
      agent: item.agent ? agentLabel[item.agent] : "Default agent", step: "Queued", station: "prep",
      since: item.createdAt, queued: item, message: item.text });
  }
  for (const ws of archived.filter(belongs)) {
    if (live.has(ws.id) || !stationFor({ archivedAt: ws.updatedAt }, now)) continue;
    groups.served.push({ id: ws.id, name: ws.name, repo: repoName[ws.repoId], agent: agentLabel[ws.agent],
      station: "served", step: "Archived", message: "", since: ws.updatedAt, ws, archived: true });
  }
  groups.needs.sort((a, b) => Number(!!b.approval) - Number(!!a.approval));
  groups.served.sort((a,b) => b.since - a.since);
  return groups;
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-dish]")];
  const current = (event.target as HTMLElement).closest("li")?.querySelector<HTMLElement>("[data-dish]");
  if (!current) return;
  const index = buttons.indexOf(current);
  const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
  let next = buttons[index + (forward ? 1 : -1)];
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const x = current.getBoundingClientRect().left;
    const candidates = forward ? buttons.slice(index + 1) : buttons.slice(0, index).reverse();
    next = candidates.find(b => Math.abs(b.getBoundingClientRect().left - x) < 10) ?? next;
  }
  event.preventDefault();
  next?.focus({ preventScroll: true });
  next?.closest("li")?.scrollIntoView({ block: "nearest" });
}

export function Kitchen(props: KitchenProps) {
  // Stay responsive to the same inputs as the Inbox, without rerendering for every streamed token.
  useApp(useShallow(s => [s.workspaces, s.summaries, s.approvals, s.prs, s.changes, s.goals, s.reviews,
    s.usage, s.forecast, s.orchestrations, s.attemptGroups, s.settings, s.plans]));
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick(n => n+1), 15_000);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now();
  const groups = collect(props, now);
  const root = useRef<HTMLDivElement>(null);
  const coordinates = useRef(new Map<string, DOMRect>());
  const positions = useRef(new Map<string, { station: Station; since: number; node: HTMLElement }>());
  useLayoutEffect(() => {
    const last = positions.current;
    const next = new Map<string, { station: Station; since: number; node: HTMLElement }>();
    const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.current?.querySelectorAll<HTMLElement>("[data-entry]").forEach(node => {
      const id = node.dataset.entry!;
      const station = node.dataset.station as Station;
      const before = last.get(id);
      const since = before && before.station !== station ? now : before?.since ?? Number(node.dataset.since);
      next.set(id, { station, since, node });
      if (before && before.station !== station && motion) {
        const rect = node.getBoundingClientRect();
        const origin = coordinates.current.get(id);
        if (origin) node.animate([{ transform: "translate(" + (origin.left - rect.left) + "px," + (origin.top - rect.top) + "px)" },
          { transform: "none" }], { duration: 170, easing: "ease-out" });
      }
    });
    positions.current = next;
    const remember = () => {
      coordinates.current = new Map([...next].map(([key, value]) => [key, value.node.getBoundingClientRect()]));
    };
    remember();
    const el = root.current;
    el?.addEventListener("scroll", remember, true);
    return () => el?.removeEventListener("scroll", remember, true);
  });
  if (props.loading) return <div className="p-6"><Skeleton label="Loading workspaces" /></div>;
  if (!Object.values(groups).some(rows => rows.length)) return (
    <div className="m-auto"><EmptyState>
      <Stove />
      <h2 className="mb-4 text-[15px] font-semibold text-fg">Nothing cooking</h2>
      <Button variant="primary" onClick={() => {
        if (props.repoId) useApp.setState({ newWorkspacePrefill: { repoId: props.repoId, prompt: "" } });
        useApp.getState().setNewWorkspaceOpen(true);
      }}>New chat</Button>
    </EmptyState></div>
  );
  const section = (station: Station) => {
    const entries = groups[station];
    if (!entries.length) return null;
    return <section aria-label={stations[station]} className={"station station-" + station}>
      <h2 className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
        {stations[station]} <span className="text-[12px] font-normal tabular-nums text-dim">{entries.length}</span>
      </h2>
      <ul className="dish-grid">
        {entries.map(entry => {
          const previous = positions.current.get(entry.id);
          const since = previous ? previous.station === station ? previous.since : now : entry.since;
          return <Dish key={entry.id} entry={entry} since={since} refresh={props.refresh} />;
        })}
      </ul>
    </section>;
  };
  return <div ref={root} className="kitchen" onKeyDown={moveFocus}>
    {section("needs")}
    {(groups.heat.length + groups.ready.length + groups.prep.length + groups.served.length) > 0 && <div className="kitchen-rest">
      {section("heat")}
      {section("ready")}
      {section("prep")}
      {section("served")}
    </div>}
  </div>;
}

function Dish({ entry, since, refresh }: { entry: Entry; since: number; refresh: KitchenProps["refresh"] }) {
  const { id, station, ws, queued, archived, split, approval } = entry;
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState(false);
  const [peek, setPeek] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pr = useApp(s => s.prs[id]);
  const files = useApp(s => s.changes[id]);
  const totals = diffTotals(files);
  const checks = pr ? pr.checks.passed + " passed, " + pr.checks.failed + " failed, " + pr.checks.pending + " pending"
    : ws?.checksFailed ? "Checks failed" : "No check results";
  const diff = files ? "+" + totals.additions + " −" + totals.deletions : "No diff loaded";
  const details = [entry.message, ws?.branch, ws && diff, ws && checks].filter(Boolean).join(" · ");
  const label = [entry.name, entry.repo, entry.agent, stations[station], entry.step, timeAgo(since), details].join(", ");
  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); }
    catch (e) { useApp.getState().setError("Could not update " + entry.name + ". Check the workspace and retry. " + String(e)); }
    finally { setBusy(false); }
  };
  function open() {
    if (queued) return useApp.getState().openBacklog(queued.repoId);
    if (archived) return void act(async () => {
      if (!await confirmAction("Restore “" + entry.name + "” to open this workspace?", "Restore")) return;
      useApp.getState().upsertWorkspace(await api.restoreWorkspace(id));
      useApp.getState().select(id);
    });
    if (split?.parts.length) setParts(!parts);
    else useApp.getState().select(id);
  }
  const showParts = !!split?.parts.length;
  return <li data-entry={id} data-station={station} data-since={since} className="dish">
    <button ref={button} type="button" data-dish={id} disabled={busy} onClick={open}
      aria-label={(archived ? "Restore and open " : showParts ? "Show parts for " : "") + label}
      aria-expanded={showParts ? parts : undefined}
      onMouseEnter={() => setPeek(true)} onMouseLeave={() => setPeek(false)}
      onFocus={() => setPeek(true)} onBlur={() => setPeek(false)} onKeyDown={e => { if (e.key === "Escape") setPeek(false); }}
      className="flex w-full min-w-0 items-center gap-3 rounded text-left">
      <DishArt id={id} station={station} burners={split?.parts.length ?? 0} failed={entry.failed}
        quiet={Date.now() - entry.since > 60_000} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-[13px] font-semibold [overflow-wrap:anywhere]">{entry.name}</span>
          <span className="text-[12px] tabular-nums text-dim">{timeAgo(since)}</span>
        </span>
        <span className={cn("my-0.5 block truncate text-[12px]", entry.failed ? "text-bad" : approval ? "text-warn" : "text-dim")}>{entry.step}</span>
        <span className="flex items-center gap-2 text-[12px] text-dim">
          <span className="truncate">{entry.repo} · {entry.agent}</span>
          {files?.length ? <DiffStat {...totals} /> : null}
        </span>
      </span>
    </button>
    {peek && button.current && <Peek anchor={button.current} entry={entry} details={details} />}
    <div className="dish-actions">
      {approval ? <>
        <Button disabled={busy} onClick={() => void act(async () => {
          if (await confirmAction([entry.name, approval.summary, approval.detail.why].filter(Boolean).join("\n\n"), "Allow once")) {
            await useApp.getState().decideApproval(approval.id, "allow");
          }
        })}>Allow</Button>
        <Button disabled={busy} onClick={() => void act(() => useApp.getState().decideApproval(approval.id, "deny"))}>Deny</Button>
      </> : station === "needs" ? <Button onClick={() => useApp.getState().select(id)}>Open</Button>
      : station === "ready" ? <>
        <Button onClick={() => {
          useApp.getState().setView("review");
          void usePrReview.getState().open({ kind: "local", workspaceId: id });
        }}>Review</Button>
        <Button onClick={() => {
          useApp.getState().select(id);
          usePreview.getState().setTab(id, false);
          useApp.getState().setShipOpen(true);
        }}>Ship</Button>
      </> : queued ? <Button disabled={busy} onClick={() => void act(async () => {
        useApp.getState().upsertWorkspace(await backlogApi.startNow(queued.id));
        await refresh();
      })}>Start</Button>
      : split?.status === "proposed" ? <Button disabled={busy} onClick={() => void act(async () => {
        useApp.getState().upsertOrchestration(await orchestratorApi.start(split.id));
      })}>Start</Button>
      : archived ? <Button disabled={busy} onClick={open}>Restore</Button> : null}
      {showParts && <Button onClick={() => useApp.getState().select(id)}>Open workspace</Button>}
    </div>
    {parts && split && <div className="mt-2 space-y-1 border-t border-line pt-2 text-[12px]">
      {split.parts.map(part => {
        const text = part.title + " · " + part.status;
        const partId = part.workspaceId;
        return partId && useApp.getState().workspaces.some(w => w.id === partId)
          ? <button key={part.id} className="block rounded px-2 py-1 text-left hover:bg-hover" onClick={() => useApp.getState().select(partId)}>{text}</button>
          : <p key={part.id} className="px-2 py-1 text-dim">{text}</p>;
      })}
    </div>}
  </li>;
}

function Peek({ anchor, entry, details }: { anchor: HTMLElement; entry: Entry; details: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const b = anchor.getBoundingClientRect();
      const above = b.top - el.offsetHeight - 8;
      el.style.top = Math.max(8, above >= 8 ? above : Math.min(b.bottom + 8, innerHeight - el.offsetHeight - 8)) + "px";
      el.style.left = Math.max(8, Math.min(b.left, innerWidth - el.offsetWidth - 8)) + "px";
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, details]);
  return createPortal(<div ref={ref} aria-hidden className="pointer-events-none fixed z-50 w-80 max-w-[90vw] rounded-md border border-line bg-raised p-3 text-[12px] shadow-hard [overflow-wrap:anywhere]">
    <div className="line-clamp-2 font-semibold">{entry.name}</div>
    <div className="line-clamp-2">{entry.step}</div>
    <div className="mt-1 line-clamp-3 text-dim">{entry.message}</div>
    <div className="mt-1 line-clamp-3 text-dim">{details.slice(entry.message.length).replace(/^ · /,"")}</div>
  </div>, document.body);
}
