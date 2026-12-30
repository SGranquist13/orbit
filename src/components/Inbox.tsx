import { sendReply } from "../lib/reply";
import { approvalText } from "../lib/chatText";
import { Library } from "./Library";
import { DigestInboxItem } from "./WeeklyDigest";
import { ArrowLeft, Check, Clock } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attemptsReady, attemptLetter } from "../lib/attempts";
import { activeProfile } from "../lib/ipc";
import { finished as finishedReasons } from "../lib/missionControl";
import { broke } from "../lib/sidebar";
import { useRemote } from "../lib/useRemote";
import { isUnread, waitsOnYou, attentionReason, formatSnooze, hasApproval, isSnoozed, reasonMeta, reviewBugCount, ruleSuggestions, snoozeOptions, timeAgo, type Reason, type Suggestion } from "../lib/attention";
import { api, goalApi, orchestratorApi, type Approval, type Summary, type Workspace } from "../lib/ipc";
import { diffTotals, useApp } from "../stores/app";
import { Chat } from "./Chat";
import { useToolbox, waitingRun } from "../stores/toolbox";
import { Conflicts } from "./Conflicts";
import { conflictsSoon } from "../lib/forecast";
import { AgentIcon, Button, IconButton, PageHeader, PageTitle, Popover, StatusDot, Tabs, WorkingMark, cn } from "./ui";

type Tab = "needs" | "all" | "library";
/** Plain "it finished" needs no decision, so it is a quiet row under the cards. */
const isFinished = (reason: Reason | null) => !!reason && finishedReasons.has(reason);
const rank = (reason: Reason | null) => waitsOnYou(reason) ? 0 : isFinished(reason) ? 1 : 2;
interface Row {
  ws: Workspace;
  /** Still waits on the user, not just kept after reading. */
  live: boolean;
  summary: Summary | undefined;
  reason: Reason | null;
}
interface Chips {
  items: Suggestion[];
  loading: boolean;
}

const MAX_CHIPS = 6;
/** The card in the thread already has the likely action as a button. */
const noticeActs = new Set<Reason | null>(["error", "checks", "checksFailed"]);
/** Why a chat was here when it was opened. Reading it clears "finished" and "asked", but like mail it stays
 *  until it is dismissed, snoozed or something new happens. */
const readReasons = new Map<string, { reason: Reason; seq: number }>();
function stays(ws: Workspace, summary: Summary | undefined): Reason | null {
  const read = readReasons.get(ws.id);
  return read && summary && read.seq === summary.lastSeq && ws.dismissedSeq < summary.lastSeq && ws.status !== "running" && !isSnoozed(ws) ? read.reason : null;
}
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
  const threadId = useApp((s) => s.inboxThread);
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
        .map((ws) => {
          const summary = summaries[ws.id];
          const reason = attentionReason(ws, summaries[ws.id], prs[ws.id], staleLimits, reviews[ws.id]?.review, { contextTokens: usage[ws.id]?.contextTokens ?? null, contextWindow: usage[ws.id]?.contextWindow ?? null, suggestAt: settings?.handoffSuggestAt ?? 80 }, goals[ws.id], Object.values(orchestrations).find(o => o.leadWorkspaceId === ws.id), conflictsSoon(ws, forecast, prs), hasApproval(approvals, ws.id), waitingRun(toolboxRuns, ws.id)?.updatedAt);
          return { ws, summary, reason: reason ?? stays(ws, summary), live: !!reason };
        })
        .sort((a, b) => (b.summary?.lastActivityTs ?? 0) - (a.summary?.lastActivityTs ?? 0)),
    [workspaces, summaries, prs, staleLimits, reviews, attemptGroups, usage, goals, orchestrations, settings?.handoffSuggestAt, forecast, approvals, toolboxRuns],
  );
  // Best of N groups whose attempts all finished and have their check results: ready to compare.
  const readyGroups = useMemo(
    () => Object.values(attemptGroups).filter((g) => g.status === "running" && attemptsReady(g.attempts)).sort((a, b) => b.createdAt - a.createdAt),
    [attemptGroups],
  );
  const needs = useMemo(() => all.filter((r) => r.reason || r.ws.id === threadId), [all, threadId]);
  // In the order shown: what needs a decision, then what finished, then the rest.
  const rows = useMemo(() => (tab === "needs" ? [...needs] : tab === "all" ? [...all] : []).sort((a, b) => rank(a.reason) - rank(b.reason)), [tab, needs, all]);
  const waitingOnYou = needs.filter((r) => r.live && waitsOnYou(r.reason)).length + readyGroups.length;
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
  const thread = all.find((r) => r.ws.id === threadId) ?? null;
  const fid = thread?.ws.id ?? "";

  const baseBranch = repos.find((r) => r.id === thread?.ws.repoId)?.baseBranch;
  const totals = diffTotals(changes[fid]);
  const chips = useChips(thread, changes[fid]?.length ?? 0, totals.additions + totals.deletions, !!prs[fid], baseBranch, () => bump((n) => n + 1));

  const openThread = useCallback((row: Row) => {
    if (row.reason && row.summary) readReasons.set(row.ws.id, { reason: row.reason, seq: row.summary.lastSeq });
    setFocusedId(row.ws.id);
    useApp.getState().openInboxThread(row.ws.id);
  }, []);
  const move = useCallback(
    (delta: number) => {
      if (!rows.length) return;
      const i = Math.max(0, rows.findIndex((r) => r.ws.id === (useApp.getState().inboxThread ?? focused?.ws.id)));
      const id = rows[Math.min(rows.length - 1, Math.max(0, i + delta))].ws.id;
      setFocusedId(id);
      if (useApp.getState().inboxThread) openThread(rows.find((r) => r.ws.id === id)!);
      requestAnimationFrame(() => {
        const row = document.querySelector('[data-inbox-workspace="' + CSS.escape(id) + '"]');
        row?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: "nearest" });
      });
    },
    [rows, focused, openThread],
  );

  // Putting away the open thread opens the next one, so a full inbox is one pass from top to bottom.
  const next = useCallback((row: Row) => {
    readReasons.delete(row.ws.id);
    if (useApp.getState().inboxThread !== row.ws.id) return;
    const i = rows.findIndex((r) => r.ws.id === row.ws.id);
    const after = rows[i + 1] ?? rows[i - 1];
    if (after) openThread(after);
    else useApp.getState().openInboxThread(null);
  }, [rows, openThread]);
  // Dismissing or snoozing drops the row from "Needs you" once the call lands; focus then falls
  // through to the same index via `lastIndex` above.
  const dismiss = useCallback((row: Row) => { next(row); void useApp.getState().dismiss(row.ws.id); }, [next]);
  const snooze = useCallback((row: Row, until: number) => { next(row); void useApp.getState().snooze(row.ws.id, until); }, [next]);

  const send = useCallback(
    async (row: Row, chip: Suggestion | string) => {
      const id = row.ws.id;
      // Hand focus to the next row first: this one leaves "Needs you" once the agent starts.
      const i = rows.findIndex((r) => r.ws.id === id);
      if (useApp.getState().inboxThread !== id) setFocusedId((rows[i + 1] ?? rows[i - 1])?.ws.id ?? null);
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
      // With a thread open the keys are about it, wherever the pointer rests.
      const target = thread ?? focused;
      if (e.key === "j" || e.key === "ArrowDown") move(1);
      else if (e.key === "k" || e.key === "ArrowUp") move(-1);
      else if (/^[1-6]$/.test(e.key) && thread) {
        const chip = chips.items[Number(e.key) - 1];
        if (!chip) return;
        void send(thread, chip);
      } else if (e.key === "Enter" && target) { if (thread) s.select(thread.ws.id); else openThread(target); }
      else if (e.key.toLowerCase() === "r" && thread) document.querySelector<HTMLTextAreaElement>("[data-composer-input]")?.focus();
      else if (e.key === "Escape" && thread) s.openInboxThread(null);
      // A run leaves the list when it is finished or dismissed in Agent Toolbox, not from here.
      else if (e.key.toLowerCase() === "e" && target && target.reason !== "toolbox") dismiss(target);
      else if (e.key.toLowerCase() === "s" && target) snooze(target, snoozeOptions()[0].until);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, send, dismiss, snooze, openThread, thread, focused, chips, tab]);

  const item = (r: Row) => (
    <InboxRow
      key={r.ws.id}
      row={r}
      repo={repos.find((x) => x.id === r.ws.repoId)?.name}
      hasPr={!!prs[r.ws.id]}
      baseBranch={repos.find((x) => x.id === r.ws.repoId)?.baseBranch}
      focused={r.ws.id === focused?.ws.id}
      marked={r.ws.id === focusedId}
      slim={!!thread}
      open={r.ws.id === threadId}
      onOpen={() => openThread(r)}
      onFocus={() => setFocusedId(r.ws.id)}
      onSend={(c) => void send(r, c)}
      onDismiss={() => dismiss(r)}
      onSnooze={(until) => snooze(r, until)}
    />
  );
  const waiting = rows.filter((r) => rank(r.reason) === 0);
  const finished = rows.filter((r) => rank(r.reason) === 1);
  const rest = rows.filter((r) => rank(r.reason) === 2);
  const groups: [string, Row[]][] = [["Needs you", waiting], ["Finished", finished], [tab === "all" ? "Everything else" : "Open now", rest]];
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-bg">
      <PageHeader title="Inbox" tabs={<Tabs value={tab === "needs" ? "Needs you" : tab === "all" ? "All chats" : "Library"}
        options={["Needs you", "All chats", "Library"] as const} labels={{ Library: "Finished" }}
        onChange={next => { useApp.getState().openInboxThread(null); setTab(next === "Needs you" ? "needs" : next === "All chats" ? "all" : "library"); }} />} />
      {tab === "library" ? <Library /> : <div className="@container flex min-h-0 flex-1">
        <div data-inbox-list className={cn("min-h-0 overflow-y-auto", thread ? "w-[340px] shrink-0 border-r border-line px-2 pb-6 @max-[820px]:hidden" : "min-w-0 flex-1 [scrollbar-gutter:stable_both-edges]")}>
          <div className={cn(!thread && "mx-auto w-full max-w-[1080px] px-4 pb-10 pt-6")}>
            {!thread && <div className="px-3"><PageTitle sub={working ? `${working === 1 ? "1 agent is" : `${working} agents are`} still working.` : "Agents that finish, fail or ask something show up here."}>
              {waitingOnYou === 0 ? "Nothing needs you" : waitingOnYou === 1 ? "1 thing needs you" : `${waitingOnYou} things need you`}
            </PageTitle></div>}
            {!thread && tab === "all" && <Conflicts />}
            {rows.length === 0 && readyGroups.length === 0 && (
              <Button variant="outline" className="ml-3 mt-6" onClick={() => useApp.getState().setNewWorkspaceOpen(true)}>New chat</Button>
            )}
            {!thread && readyGroups.length > 0 && (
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
            {groups.map(([name, list]) => list.length > 0 && <section key={name} className={thread ? "mt-3" : "mt-7"}>
              <h2 className="mb-1 px-3 text-[13px] text-mute">{name}</h2>
              <ul>{list.map(item)}</ul>
            </section>)}
            {!thread && <DigestInboxItem />}
          </div>
        </div>
        {thread && <Chat key={thread.ws.id} ws={thread.ws} mail={{
          back: <IconButton label="Back to the list (Esc)" className="-ml-2" onClick={() => useApp.getState().openInboxThread(null)}><ArrowLeft className="size-4" /></IconButton>,
          actions: <>
            {thread.reason && thread.reason !== "toolbox" && thread.reason !== "approval" && <>
              <IconButton label="Dismiss (E)" onClick={() => dismiss(thread)}><Check className="size-4" /></IconButton>
              <Snooze name={thread.ws.name} onSnooze={(until) => snooze(thread, until)} />
            </>}
            <Button variant="outline" title="Open the full chat, with changes and Ship (Enter)" onClick={() => useApp.getState().select(thread.ws.id)}>Open chat</Button>
          </>,
          replies: thread.ws.status !== "running" && thread.reason !== "approval" && <Replies chips={chips} skip={noticeActs.has(thread.reason) ? 1 : 0} onSend={(c) => void send(thread, c)} />,
        }} />}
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

/** A line in the list, like mail: who, what, when. The whole line opens the thread. */
function InboxRow({
  row,
  repo,
  hasPr,
  baseBranch,
  focused,
  marked,
  slim,
  open,
  onOpen,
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
  /** Beside an open thread: two short lines and no buttons. */
  slim: boolean;
  open: boolean;
  onOpen: () => void;
  onFocus: () => void;
  onSend: (chip: Suggestion) => void;
  onDismiss: () => void;
  onSnooze: (until: number) => void;
}) {
  const { ws, summary, reason } = row;
  const bugs = reviewBugCount(useApp((st) => st.reviews[ws.id]?.review));
  const routineName = useApp((s) => s.routines.find((r) => r.id === ws.routineId)?.name) ?? summary?.routineName;
  const approval = useApp((st) => (reason === "approval" ? st.approvals.find((a) => a.workspaceId === ws.id) : undefined));
  const changes = useApp((st) => st.changes[ws.id]);
  const profiles = useApp((st) => st.profiles);
  const waits = rank(reason) === 0;
  const remote = useRemote(ws.id, approval?.rule === "gitForce");
  const text = sentence(row, approval, bugs, !!remote?.startsWith("github.com/"));
  const planner = activeProfile(profiles, ws);
  const totals = diffTotals(changes);
  // The likely action, from the rules alone. Allowing a command is only offered where the command is shown.
  const primary = waits && reason && !approval && reason !== "toolbox"
    ? ruleSuggestions(reason, { hasPr, changedFiles: changes?.length ?? 0, changedLines: totals.additions + totals.deletions, planner: !!planner?.readonly && planner.id.endsWith(":planner"), ws, baseBranch })[0]
    : undefined;
  const when = summary ? timeAgo(summary.lastActivityTs) : "";
  const tags = [repo, (ws.routineId || summary?.routineName) && (routineName ?? "Routine")].filter(Boolean).join(" · ");
  const bold = (row.live && waits) || isUnread(ws, summary);
  const dot = <StatusDot status={waits && broke(ws, reason) ? "error" : ws.status} needsYou={waits && !broke(ws, reason)} />;
  // Covers the row, so a click anywhere but on a button opens the thread.
  const name = <button data-inbox-open aria-current={open} title={ws.name} onClick={onOpen}
    className={cn("block w-full truncate text-left text-[14px] after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent", bold ? "font-semibold text-fg" : "text-dim")}>{ws.name}</button>;
  const shared = {
    "data-inbox-workspace": ws.id,
    "data-focused": focused,
    "data-unread": bold,
    onMouseEnter: onFocus,
    onFocus,
  };

  if (slim) return (
    <li {...shared} className={cn("relative flex gap-3 rounded-xl px-3 py-2.5", open ? "bg-hover" : "hover:bg-panel")}>
      <span className="flex h-5 items-center">{dot}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2"><span className="min-w-0 flex-1">{name}</span><span className="shrink-0 text-[12px] tabular-nums text-mute">{when}</span></div>
        <p title={text} className="mt-0.5 line-clamp-2 text-[13px] text-mute [overflow-wrap:anywhere]">{text}</p>
      </div>
    </li>
  );
  return (
    <li {...shared} className={cn("group relative flex min-h-12 items-center gap-3 rounded-xl px-3 hover:bg-panel", focused && marked && "bg-panel")}>
      {dot}
      <span className="w-[210px] shrink-0 @max-[760px]:w-[160px]">{name}</span>
      <p title={text} className={cn("min-w-0 flex-1 truncate text-[14px]", bold ? "text-dim" : "text-mute")}>{text}</p>
      {approval ? <Button variant="primary" className="relative shrink-0" onClick={onOpen}>Answer</Button>
        : reason === "toolbox" ? <Button variant="primary" className="relative shrink-0" onClick={() => {
          const run = waitingRun(useToolbox.getState().runs, ws.id);
          if (run) useToolbox.getState().openRun(run.id);
        }}>Open run</Button>
        : primary && <Button variant="primary" className="relative shrink-0" onClick={() => onSend(primary)}>{primary.label}</Button>}
      <div className="relative flex w-[150px] shrink-0 @max-[760px]:w-[112px] items-center justify-end">
        <span className="pointer-events-none flex min-w-0 items-center gap-2 text-[12px] text-mute group-focus-within:opacity-0 group-hover:opacity-0">
          <AgentIcon agent={ws.agent} className="size-3 shrink-0" />
          {tags && <span title={tags} className="truncate">{tags}</span>}
          <span className="w-8 shrink-0 text-right tabular-nums">{when}</span>
        </span>
        {reason && reason !== "toolbox" && !approval
          ? <span className="absolute right-0 flex items-center gap-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
            <IconButton label="Dismiss (E)" onClick={onDismiss}><Check className="size-4" /></IconButton>
            <Snooze name={ws.name} onSnooze={onSnooze} />
          </span>
          : <span className="absolute right-0 text-[12px] tabular-nums text-mute opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">{when}</span>}
      </div>
    </li>
  );
}

/** Quick replies over the thread's message box: one click sends. */
function Replies({ chips, skip, onSend }: { chips: Chips; skip: number; onSend: (chip: Suggestion) => void }) {
  if (!chips.items.length && !chips.loading) return null;
  return (
    <div data-inbox-replies className="shrink-0 px-4"><div className="mx-auto mb-3 flex w-full max-w-[760px] flex-wrap items-center gap-1.5 pl-4">
      {chips.items.slice(0, 4).map((c, i) => i >= skip && (
        <button key={c.label} title={`${c.label} (${i + 1})`} onClick={() => onSend(c)} className="min-h-8 max-w-full truncate rounded-full border border-line-strong px-3 text-[13px] text-dim hover:bg-hover hover:text-fg">{c.label}</button>
      ))}
      {chips.loading && <span className="flex items-center gap-2 pl-1 text-[12px] text-mute"><WorkingMark />Thinking of replies</span>}
    </div></div>
  );
}

function Snooze({ name, onSnooze }: { name: string; onSnooze: (until: number) => void }) {
  const [menu, setMenu] = useState(false);
  return (
    <div className="relative">
      <IconButton label="Snooze" aria-label={`Snooze ${name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Clock className="size-4" /></IconButton>
      {menu && <>
        <div className="fixed inset-0 z-10" onMouseDown={() => setMenu(false)} />
        <Popover onDismiss={() => setMenu(false)} className="absolute right-0 top-full z-20 mt-1 w-[200px] rounded-[14px] bg-raised p-1.5 shadow-pop">
          {snoozeOptions().map((o) => (
            <button key={o.label} onClick={() => { setMenu(false); onSnooze(o.until); }} className="flex h-8 w-full items-center rounded-lg px-2.5 text-left text-[13px] text-dim hover:bg-hover hover:text-fg">{o.label}</button>
          ))}
        </Popover>
      </>}
    </div>
  );
}
