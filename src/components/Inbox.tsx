import { sendReply } from "../lib/reply";
import { approvalText, readable } from "../lib/chatText";
import { Library } from "./Library";
import { DigestInboxItem } from "./WeeklyDigest";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attemptsReady, attemptLetter } from "../lib/attempts";
import { activeProfile } from "../lib/ipc";
import { finished as finishedReasons } from "../lib/missionControl";
import { broke } from "../lib/sidebar";
import { useRemote } from "../lib/useRemote";
import { waitsOnYou, attentionReason, formatSnooze, hasApproval, isSnoozed, reasonMeta, reviewBugCount, ruleSuggestions, snoozeOptions, timeAgo, type Reason, type Suggestion } from "../lib/attention";
import { api, goalApi, orchestratorApi, type Approval, type Summary, type Workspace } from "../lib/ipc";
import { diffTotals, useApp } from "../stores/app";
import { ApprovalCard } from "./ApprovalCard";
import { useToolbox, waitingRun } from "../stores/toolbox";
import { Conflicts } from "./Conflicts";
import { conflictsSoon } from "../lib/forecast";
import { AgentIcon, Button, PageTitle, Popover, StatusDot, WorkingMark, agentLabel, cn } from "./ui";

type Tab = "needs" | "all" | "library";
/** Plain "it finished" needs no decision, so it is a quiet row under the cards. */
const isFinished = (reason: Reason | null) => !!reason && finishedReasons.has(reason);
const rank = (reason: Reason | null) => waitsOnYou(reason) ? 0 : isFinished(reason) ? 1 : 2;
interface Row {
  ws: Workspace;
  summary: Summary | undefined;
  reason: Reason | null;
}
interface Chips {
  items: Suggestion[];
  loading: boolean;
}

const MAX_CHIPS = 6;
/** AI suggestions by `${id}:${lastSeq}`; an empty array means the call failed. */
const aiCache = new Map<string, string[]>();
const aiInflight = new Set<string>();

export function Inbox() {
  const workspaces = useApp((s) => s.workspaces);
  const goals = useApp((s) => s.goals);
  const repos = useApp((s) => s.repos);
  const summaries = useApp((s) => s.summaries);
  const prs = useApp((s) => s.prs);
  const reviews = useApp((s) => s.reviews);
  const usage = useApp((s) => s.usage);
  const changes = useApp((s) => s.changes);
  const settings = useApp((s) => s.settings);
  const staleLimits = useMemo(
    () => (settings ? { days: settings.staleDays, behind: settings.staleBehind } : undefined),
    [settings?.staleDays, settings?.staleBehind], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const orchestrations = useApp(s => s.orchestrations);
  const attemptGroups = useApp((s) => s.attemptGroups);
  const forecast = useApp((s) => s.forecast);
  const approvals = useApp((s) => s.approvals);
  const [tab, setTab] = useState<Tab>(() => {
    let wanted: string | null = null;
    try {
      wanted = sessionStorage.getItem("inbox:tab");
      sessionStorage.removeItem("inbox:tab");
    } catch { /* storage unavailable */ }
    return wanted === "all" || wanted === "library" ? wanted : "needs";
  });
  useEffect(() => {
    const onTab = (e: Event) => {
      setTab((e as CustomEvent<Tab>).detail);
      try { sessionStorage.removeItem("inbox:tab"); } catch { /* unavailable */ }
    };
    window.addEventListener("orbit-inbox-tab", onTab);
    return () => window.removeEventListener("orbit-inbox-tab", onTab);
  }, []);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // Only More opens a row: nothing moves because the pointer passed over it.
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [, bump] = useState(0);

  // PR state drives two of the reasons, so keep it fresh while the inbox is open.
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

  const toolboxRuns = useToolbox((s) => s.runs);
  const all: Row[] = useMemo(
    () =>
      workspaces
        .filter((ws) => !(ws.attemptGroup && attemptGroups[ws.attemptGroup]?.status === "running") || hasApproval(approvals, ws.id))
        .map((ws) => ({ ws, summary: summaries[ws.id], reason: attentionReason(ws, summaries[ws.id], prs[ws.id], staleLimits, reviews[ws.id]?.review, { contextTokens: usage[ws.id]?.contextTokens ?? null, contextWindow: usage[ws.id]?.contextWindow ?? null, suggestAt: settings?.handoffSuggestAt ?? 80 }, goals[ws.id], Object.values(orchestrations).find(o => o.leadWorkspaceId === ws.id), conflictsSoon(ws, forecast, prs), hasApproval(approvals, ws.id), waitingRun(toolboxRuns, ws.id)?.updatedAt) }))
        .sort((a, b) => (b.summary?.lastActivityTs ?? 0) - (a.summary?.lastActivityTs ?? 0)),
    [workspaces, summaries, prs, staleLimits, reviews, attemptGroups, usage, goals, orchestrations, settings?.handoffSuggestAt, forecast, approvals, toolboxRuns],
  );
  // Best of N groups whose attempts all finished and have their check results: ready to compare.
  const readyGroups = useMemo(
    () => Object.values(attemptGroups).filter((g) => g.status === "running" && attemptsReady(g.attempts)).sort((a, b) => b.createdAt - a.createdAt),
    [attemptGroups],
  );
  const needs = useMemo(() => all.filter((r) => r.reason), [all]);
  // In the order shown: what needs a decision, then what finished, then the rest.
  const rows = useMemo(() => (tab === "needs" ? [...needs] : tab === "all" ? [...all] : []).sort((a, b) => rank(a.reason) - rank(b.reason)), [tab, needs, all]);
  const waitingOnYou = needs.filter((r) => waitsOnYou(r.reason)).length + readyGroups.length;
  const working = workspaces.filter((w) => w.status === "running").length;
  // When the focused row leaves the list (dismissed, snoozed, sent), focus the row that now sits
  // at the same index (the next one, or the previous if it was last) instead of jumping to the top.
  const lastIndex = useRef(0);
  const found = rows.findIndex((r) => r.ws.id === focusedId);
  const focused = rows[found >= 0 ? found : Math.min(lastIndex.current, rows.length - 1)] ?? null;
  useEffect(() => {
    const i = rows.findIndex((r) => r.ws.id === focused?.ws.id);
    if (i >= 0) lastIndex.current = i;
  }, [rows, focused]);
  const fid = focused?.ws.id ?? "";

  const baseBranch = repos.find((r) => r.id === focused?.ws.repoId)?.baseBranch;
  const totals = diffTotals(changes[fid]);
  const chips = useChips(focused, changes[fid]?.length ?? 0, totals.additions + totals.deletions, !!prs[fid], baseBranch, () => bump((n) => n + 1));

  const move = useCallback(
    (delta: number) => {
      if (!rows.length) return;
      const i = Math.max(0, rows.findIndex((r) => r.ws.id === focused?.ws.id));
      const id = rows[Math.min(rows.length - 1, Math.max(0, i + delta))].ws.id;
      setFocusedId(id);
      requestAnimationFrame(() => {
        const row = document.querySelector('[data-inbox-workspace="' + CSS.escape(id) + '"]');
        row?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: "nearest" });
      });
    },
    [rows, focused],
  );

  // Dismissing or snoozing drops the row from "Needs you" once the call lands; focus then falls
  // through to the same index via `lastIndex` above.
  const dismiss = useCallback((row: Row) => void useApp.getState().dismiss(row.ws.id), []);
  const snooze = useCallback((row: Row, until: number) => void useApp.getState().snooze(row.ws.id, until), []);

  const send = useCallback(
    async (row: Row, chip: Suggestion | string) => {
      const id = row.ws.id;
      // Hand focus to the next row first: this one leaves "Needs you" once the agent starts.
      const i = rows.findIndex((r) => r.ws.id === id);
      setFocusedId((rows[i + 1] ?? rows[i - 1])?.ws.id ?? null);
      try {
        if (typeof chip === "string") { await sendReply(id, chip); const goal = useApp.getState().goals[id]; if (goal?.status === "blocked") await goalApi.resume(goal.id); }
        else if (chip.kind === "orchRetry" || chip.kind === "orchOpen") {
          const o = Object.values(useApp.getState().orchestrations).find(x => x.leadWorkspaceId === id);
          const part = o?.parts.find(p => p.status === "failed");
          if (o && part && chip.kind === "orchRetry") useApp.getState().upsertOrchestration(await orchestratorApi.retryPart(o.id, part.idx));
          else if (part?.workspaceId) useApp.getState().select(part.workspaceId);
        }
        else if (chip.kind === "goalStop") { const goal = useApp.getState().goals[id]; if (goal) await goalApi.stop(goal.id); }
        else if (chip.kind === "goalAddTurns") { const goal = useApp.getState().goals[id]; if (goal) await goalApi.resume(goal.id, 5); }
        else if (chip.kind === "compactContinue") { await api.compactSession(id); const goal = useApp.getState().goals[id]; if (goal) await goalApi.resume(goal.id); }
        else if (chip.kind === "skill") await api.runSkill(id, chip.skillId, "");
        else if (chip.kind === "addressComments") await api.addressComments(id);
        else if (chip.kind === "stackResolve") await api.stackResolve(id);
        else if (chip.kind === "ship") await useApp.getState().ship(id, chip.anyway);
        else if (chip.kind === "freshSession") await useApp.getState().newSession(id, true);
        else if (chip.kind === "sync") await useApp.getState().syncNow(id);
        else if (chip.kind === "simplify") {
          const s = useApp.getState();
          s.select(id);
          s.setSimplifyOpen(true);
          await s.simplifyFind(id);
        }
        else if (chip.kind === "handoff") {
          if (await useApp.getState().setProfile(id, chip.profileId)) await api.sendMessage(id, chip.text);
        }
        else await api.sendMessage(id, chip.text);
      } catch (e) {
        useApp.getState().setError(String(e));
      }
    },
    [rows],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (tab === "library" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("select, [role=dialog], .orbit-popover") || (t?.closest("button") && e.key === "Enter")) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = useApp.getState();
      if (s.paletteOpen || s.newWorkspaceOpen || s.ticketOpen) return;
      if (e.key === "j" || e.key === "ArrowDown") move(1);
      else if (e.key === "k" || e.key === "ArrowUp") move(-1);
      else if (/^[1-6]$/.test(e.key) && focused) {
        const chip = chips.items[Number(e.key) - 1];
        if (!chip) return;
        void send(focused, chip);
      } else if (e.key === "Enter" && focused) s.select(focused.ws.id);
      // A run leaves the list when it is finished or dismissed in Agent Toolbox, not from here.
      else if (e.key.toLowerCase() === "e" && focused && focused.reason !== "toolbox") dismiss(focused);
      else if (e.key.toLowerCase() === "s" && focused) snooze(focused, snoozeOptions()[0].until);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, send, dismiss, snooze, focused, chips, tab]);

  const item = (r: Row) => (
    <InboxRow
      key={r.ws.id}
      row={r}
      repo={repos.find((x) => x.id === r.ws.repoId)?.name}
      hasPr={!!prs[r.ws.id]}
      baseBranch={repos.find((x) => x.id === r.ws.repoId)?.baseBranch}
      focused={r.ws.id === focused?.ws.id}
      marked={r.ws.id === focusedId}
      opened={r.ws.id === openedId}
      onToggle={() => { setFocusedId(r.ws.id); setOpenedId(openedId === r.ws.id ? null : r.ws.id); }}
      chips={r.ws.id === focused?.ws.id ? chips : null}
      onFocus={() => setFocusedId(r.ws.id)}
      onSend={(c) => void send(r, c)}
      onDismiss={() => dismiss(r)}
      onSnooze={(until) => snooze(r, until)}
    />
  );
  const cards = rows.filter((r) => rank(r.reason) === 0);
  const finished = rows.filter((r) => rank(r.reason) === 1);
  const rest = rows.filter((r) => rank(r.reason) === 2);
  const headerButton = (label: string, name: string, to: Tab) => (
    <Button aria-label={name} onClick={() => setTab(to)}>{label}</Button>
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-14 shrink-0 items-center gap-1 px-5" data-tauri-drag-region>
        <h1 className="mr-auto text-[15px] font-semibold">Inbox</h1>
        {tab !== "needs" && headerButton("Needs you", "Needs you", "needs")}
        {tab !== "all" && headerButton("All chats", "All chats", "all")}
        {tab !== "library" && headerButton("Show finished work", "Library", "library")}
      </header>
      {tab === "library" ? <Library /> : <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[808px] px-6 pb-8 pt-6">
          <PageTitle sub={working ? `${working === 1 ? "1 agent is" : `${working} agents are`} still working.` : "Agents that finish, fail or ask something show up here."}>
            {waitingOnYou === 0 ? "Nothing needs you" : waitingOnYou === 1 ? "1 thing needs you" : `${waitingOnYou} things need you`}
          </PageTitle>
          {tab === "all" && <Conflicts />}
          {rows.length === 0 && readyGroups.length === 0 && (
            <Button variant="outline" className="mt-6" onClick={() => useApp.getState().setNewWorkspaceOpen(true)}>New chat</Button>
          )}
          {readyGroups.length > 0 && (
            <ul className="mt-6 space-y-2" data-inbox-attempts>
              {readyGroups.map((g) => (
                <li key={g.id} className="flex items-center gap-4 rounded-2xl bg-panel p-4">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium">{g.prompt.split("\n")[0]}</div>
                    <p className="mt-0.5 truncate text-[14px] text-dim">{g.workspaceIds.length} attempts ready to compare. {g.attempts.map((a, i) => `${attemptLetter(i)} ${a.summary?.checks === "pass" ? "passed" : a.summary?.checks === "none" ? "has no checks" : "failed"}`).join(", ")}.</p>
                  </div>
                  <Button variant="primary" onClick={() => useApp.getState().openAttempts(g.id)}>Compare</Button>
                </li>
              ))}
            </ul>
          )}
          {cards.length > 0 && <ul className="mt-6 space-y-2">{cards.map(item)}</ul>}
          {finished.length > 0 && <section className="mt-8">
            <h2 className="mb-1 px-4 text-[13px] text-mute">Finished</h2>
            <ul>{finished.map(item)}</ul>
          </section>}
          {rest.length > 0 && <section className="mt-8">
            <h2 className="mb-1 px-4 text-[13px] text-mute">Everything else</h2>
            <ul>{rest.map(item)}</ul>
          </section>}
          <DigestInboxItem />
        </div>
      </div>}
    </div>
  );
}

/** One plain sentence for what happened or what is asked. */
function sentence(row: Row, approval: Approval | undefined, bugs: number | undefined, github: boolean): string {
  const { ws, summary, reason } = row;
  if (approval) return approvalText(approval, github).title;
  const said = (summary?.lastAssistantText ?? "").replace(/\s+/g, " ").trim();
  const then = (start: string, more: string) => more ? `${start} ${more}` : start;
  switch (reason) {
    case "checksFailed": return `${ws.checksCommand ?? "Checks"} failed: ${(ws.checksOutput ?? "").trim().split("\n").pop() ?? ""}`;
    case "needsSync": return `Conflicts with base in ${ws.syncConflicts.join(", ")}.`;
    case "stackRebase": return "A lower pull request merged and the rest of the stack conflicts with the new base.";
    case "comments": return `${ws.commentsNew} unresolved thread${ws.commentsNew === 1 ? "" : "s"} from reviewers.`;
    case "commentsDone": return then("Finished.", ws.commentsNote || "The review comments are answered.");
    case "stale": {
      const days = Math.floor((Date.now() - ws.createdAt) / 86_400_000);
      return `${ws.behind} commit${ws.behind === 1 ? "" : "s"} behind base, open ${days} day${days === 1 ? "" : "s"}.`;
    }
    case "error": return then("Stopped with an error.", (summary?.lastTurnError ?? said).replace(/\s+/g, " "));
    case "question":
    case "goalBlocked": return said || "Asked you a question.";
    case "toolbox": return "A Toolbox run is waiting for you.";
    case "checks": return "Checks failing on the pull request.";
    case "done": return then("Finished.", said);
    case null: return ws.status === "running" ? "Working." : isSnoozed(ws) ? `Snoozed until ${formatSnooze(ws.snoozedUntil)}.` : said || "Idle.";
    default: return then(`${reasonMeta(reason, bugs).label}.`, said);
  }
}

/** Rule suggestions first, then (lazily fetched, cached) AI ones, de-duplicated and capped. */
function useChips(row: Row | null, changedFiles: number, changedLines: number, hasPr: boolean, baseBranch: string | undefined, refresh: () => void): Chips {
  const id = row?.ws.id;
  const reason = row?.reason ?? null;
  const key = `${id}:${row?.summary?.lastSeq ?? 0}`;
  const cached = aiCache.get(key);
  // Settings load async; until they do (null), suggestions are not fetched either.
  const aiEnabled = useApp((s) => s.settings?.aiSuggestions === true);
  const profiles = useApp((s) => s.profiles);
  const profile = row ? activeProfile(profiles, row.ws) : undefined;
  const planner = !!profile?.readonly && profile.id.endsWith(":planner");

  useEffect(() => {
    if (!id || !aiEnabled || aiCache.has(key) || aiInflight.has(key)) return;
    aiInflight.add(key);
    // Tell the model what the rule chips already offer so it suggests something new.
    const offered = (reason ? ruleSuggestions(reason, { hasPr, changedFiles, changedLines, planner, ws: row?.ws, baseBranch }) : []).map((c) => c.label);
    api
      .suggestPrompts(id, reason ?? "idle", offered)
      .then((r) => aiCache.set(key, r))
      .catch(() => aiCache.set(key, []))
      .finally(() => {
        aiInflight.delete(key);
        refresh();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, aiEnabled]);

  return useMemo(() => {
    if (!id) return { items: [], loading: false };
    const rules = reason ? ruleSuggestions(reason, { hasPr, changedFiles, changedLines, planner, ws: row?.ws, baseBranch }) : [];
    const ai = (cached ?? []).map((text): Suggestion => ({ label: text, kind: "text", text }));
    const seen = new Set<string>();
    const items = [...rules, ...ai]
      .filter((c) => {
        const k = c.label.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, MAX_CHIPS);
    return { items, loading: aiEnabled && !cached };
  }, [id, reason, hasPr, changedFiles, changedLines, planner, cached, aiEnabled, row?.ws, baseBranch]);
}

function InboxRow({
  row,
  repo,
  hasPr,
  baseBranch,
  focused,
  marked,
  opened,
  onToggle,
  chips,
  onFocus,
  onSend,
  onDismiss,
  onSnooze,
}: {
  row: Row;
  repo: string | undefined;
  hasPr: boolean;
  baseBranch: string | undefined;
  focused: boolean;
  /** Pointed at or moved to, not just first in the list. */
  marked: boolean;
  opened: boolean;
  onToggle: () => void;
  chips: Chips | null;
  onFocus: () => void;
  onSend: (chip: Suggestion | string) => void;
  onDismiss: () => void;
  onSnooze: (until: number) => void;
}) {
  const { ws, summary, reason } = row;
  const bugs = reviewBugCount(useApp((st) => st.reviews[ws.id]?.review));
  const routineName = useApp((s) => s.routines.find((r) => r.id === ws.routineId)?.name) ?? summary?.routineName;
  const approval = useApp((st) => (reason === "approval" ? st.approvals.find((a) => a.workspaceId === ws.id) : undefined));
  const changes = useApp((st) => st.changes[ws.id]);
  const profiles = useApp((st) => st.profiles);
  const [detail, setDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const card = rank(reason) === 0;
  const remote = useRemote(ws.id, approval?.rule === "gitForce");
  const text = sentence(row, approval, bugs, !!remote?.startsWith("github.com/"));
  const planner = activeProfile(profiles, ws);
  const totals = diffTotals(changes);
  // The likely action, from the rules alone, so every card has it before it is pointed at.
  const primary = card && reason && !approval && reason !== "toolbox"
    ? ruleSuggestions(reason, { hasPr, changedFiles: changes?.length ?? 0, changedLines: totals.additions + totals.deletions, planner: !!planner?.readonly && planner.id.endsWith(":planner"), ws, baseBranch })[0]
    : undefined;
  const decide = async (decision: "allow" | "deny") => {
    setBusy(true);
    await useApp.getState().decideApproval(approval!.id, decision);
    setBusy(false);
  };
  const open = () => useApp.getState().select(ws.id);
  const when = summary ? timeAgo(summary.lastActivityTs) : "";
  const tags = [repo, (ws.routineId || summary?.routineName) && (routineName ?? "Routine")].filter(Boolean).join(" · ");
  const title = <button className="min-w-0 truncate text-left font-medium hover:underline" onClick={open}>{ws.name}</button>;
  const canOpen = !approval && reason !== "toolbox";
  const more = <Button data-inbox-more aria-expanded={opened} aria-label={`${opened ? "Less" : "More"} for ${ws.name}`} onClick={onToggle}>{opened ? "Less" : "More"}</Button>;
  const expanded = opened && canOpen && chips &&
    <Expanded row={row} chips={chips} skip={primary?.label} onSend={onSend} onDismiss={onDismiss} onSnooze={onSnooze} />;

  return (
    <li
      data-inbox-workspace={ws.id}
      data-focused={focused}
      onMouseEnter={onFocus}
      onFocus={onFocus}
      className={cn("relative", card ? "rounded-2xl bg-panel p-4" : "rounded-xl px-4 py-2.5 hover:bg-panel", focused && marked && (card ? "ring-1 ring-line-strong" : "bg-panel"))}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <StatusDot status={card && broke(ws, reason) ? "error" : ws.status} needsYou={card && !broke(ws, reason)} />
        {card ? (
          <div className="min-w-[220px] flex-1">
            <div className="flex items-baseline gap-2">
              <span className="flex min-w-0 text-[15px]">{title}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-mute">{when}</span>
              {tags && <span title={tags} className="truncate text-[12px] text-mute">{tags}</span>}
              <AgentIcon agent={ws.agent} className="size-3 self-center" />
            </div>
            <p title={text} className="mt-0.5 line-clamp-2 text-[14px] text-dim [overflow-wrap:anywhere]">{text}</p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-baseline gap-3 text-[14px]">
            {title}
            <p title={text} className="min-w-0 flex-1 truncate text-mute">{text}</p>
            <span className="shrink-0 text-[12px] tabular-nums text-mute">{when}</span>
            {canOpen && reason && <span className={cn("-my-1.5 self-center", !opened && !(focused && marked) && "opacity-0 focus-within:opacity-100")}>{more}</span>}
          </div>
        )}
        {card && <div className="ml-auto flex shrink-0 items-center gap-2">
          {approval ? <>
            <Button variant="primary" disabled={busy} onClick={() => void decide("allow")}>Allow</Button>
            <Button variant="outline" disabled={busy} onClick={() => void decide("deny")}>Don’t allow</Button>
            <Button aria-expanded={detail} onClick={() => setDetail(!detail)}>{detail ? "Less" : "More"}</Button>
          </> : reason === "toolbox" ? (
            <Button variant="primary" onClick={() => {
              const run = waitingRun(useToolbox.getState().runs, ws.id);
              if (run) useToolbox.getState().openRun(run.id);
            }}>Open run</Button>
          ) : <>
            {primary && <Button variant="primary" title={`${primary.label} (1)`} onClick={() => onSend(primary)}>{primary.label}</Button>}
            <Button variant="outline" title="Open (Enter)" onClick={open}>Open</Button>
            {more}
          </>}
        </div>}
      </div>
      {approval && (detail
        ? <ApprovalCard key={approval.id} approval={approval} className="ml-[26px] mt-3" />
        : <div className="ml-[26px] mt-2 text-[12px] text-mute">
          <pre data-approval={approval.id} className="selectable max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono">{readable(approval.summary)}</pre>
          {approval.detail.why && <p className="mt-1">{approval.detail.why}</p>}
        </div>)}
      {expanded}
    </li>
  );
}

function Expanded({
  row,
  chips,
  skip,
  onSend,
  onDismiss,
  onSnooze,
}: {
  row: Row;
  chips: Chips;
  /** Already the card's main button. */
  skip?: string;
  onSend: (chip: Suggestion | string) => void;
  onDismiss: () => void;
  onSnooze: (until: number) => void;
}) {
  const { ws } = row;
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-3 space-y-3 pl-[26px]">
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.items.map((c, i) => c.label !== skip && (
          <button
            key={c.label}
            title={c.label + " (" + (i + 1) + ")"}
            onClick={() => onSend(c)}
            className="min-h-8 rounded-lg bg-hover px-3 text-[13px] text-fg hover:bg-line"
          >
            {c.label}
          </button>
        ))}
        {chips.loading && (
          <span className="flex items-center gap-2 pl-1 text-[12px] text-mute">
            <WorkingMark />
            Thinking of suggestions
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") inputRef.current?.blur();
            else if (e.key === "Enter" && text.trim()) {
              onSend(text.trim());
              setText("");
            }
          }}
          placeholder={`Reply to ${agentLabel[ws.agent]}…`}
          className="h-8 min-w-0 flex-1 rounded-lg bg-bg px-3 text-[13px] placeholder:text-mute"
        />
        {rank(row.reason) !== 0 && <Button title="Open (Enter)" onClick={() => useApp.getState().select(ws.id)}>
          Open
        </Button>}
        <Button title="Dismiss (E)" onClick={onDismiss}>
          Dismiss
        </Button>
        <div className="relative">
          <Button title="Snooze (S)" onClick={() => setMenu((m) => !m)}>
            Snooze
          </Button>
          {menu && (
            <>
              <div className="fixed inset-0 z-10" onMouseDown={() => setMenu(false)} />
              <Popover onDismiss={() => setMenu(false)}
                className="absolute bottom-full right-0 z-20 mb-1 w-[176px] rounded-[14px] bg-raised p-1 shadow-pop"
                onKeyDown={(e) => e.key === "Escape" && setMenu(false)}
              >
                {snoozeOptions().map((o) => (
                  <button
                    key={o.label}
                    onClick={() => {
                      setMenu(false);
                      onSnooze(o.until);
                    }}
                    className="flex h-7 w-full items-center rounded-md px-2 text-left text-[12px] font-medium text-dim hover:bg-hover hover:text-fg"
                  >
                    {o.label}
                  </button>
                ))}
              </Popover>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
