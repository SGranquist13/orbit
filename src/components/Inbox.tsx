import { appendDraft } from "../lib/drafts";
import { NOT_SENT } from "../lib/toolbox/takeover";
import { Library } from "./Library";
import { DigestInboxItem } from "./WeeklyDigest";
import { Clock } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attemptsReady, attemptLetter } from "../lib/attempts";
import { activeProfile } from "../lib/ipc";
import { attentionReason, formatSnooze, hasApproval, isSnoozed, reasonMeta, reviewBugCount, ruleSuggestions, snoozeOptions, timeAgo, type Reason, type Suggestion } from "../lib/attention";
import { api, goalApi, orchestratorApi, type Summary, type Workspace } from "../lib/ipc";
import { diffTotals, useApp } from "../stores/app";
import { ApprovalCard } from "./ApprovalCard";
import { useToolbox, waitingRun } from "../stores/toolbox";
import { Conflicts } from "./Conflicts";
import { conflictsSoon } from "../lib/forecast";
import { AgentIcon, Button, Popover, StatusDot, Tabs, agentLabel, cn } from "./ui";

type Tab = "needs" | "all" | "library";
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
        .filter((ws) => !(ws.attemptGroup && attemptGroups[ws.attemptGroup]?.status === "running"))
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
  const rows = tab === "needs" ? needs : tab === "all" ? all : [];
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
        if (typeof chip === "string") { await api.sendMessage(id, chip); const goal = useApp.getState().goals[id]; if (goal?.status === "blocked") await goalApi.resume(goal.id); }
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
        // The reply box is already empty: keep what was typed in the workspace's composer.
        if (typeof chip === "string" && String(e).includes(NOT_SENT)) appendDraft(id, chip);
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

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex shrink-0 items-center gap-4 border-b border-line px-6 py-3" data-tauri-drag-region>
        <h1 className="mr-auto text-[15px] font-semibold">Inbox</h1>
        <Tabs value={tab === "needs" ? "Needs you" : tab === "all" ? "All" : "Library"}
          options={["Needs you", "Library", "All"] as const}
          counts={{ "Needs you": needs.length + readyGroups.length }}
          onChange={label => setTab(label === "All" ? "all" : label === "Library" ? "library" : "needs")} />
      </header>
      {tab === "library" ? <Library /> : <div className="min-h-0 flex-1 overflow-y-auto">
        <DigestInboxItem />
        {tab === "all" && <Conflicts />}
        {rows.length === 0 && readyGroups.length === 0 ? (
          <div className="grid h-full place-items-center">
            <div className="text-center">
              <p className="text-[13px] font-medium text-fg">{tab === "all" ? "No workspaces yet" : "Nothing needs you"}</p>
              <p className="mt-1.5 text-[13px] text-mute">Agents that finish, fail, or ask something show up here.</p>
            </div>
          </div>
        ) : (
          <>
          {readyGroups.length > 0 && (
            <ul className="mx-auto max-w-[808px] space-y-1 px-6 pt-4" data-inbox-attempts>
              {readyGroups.map((g) => (
                <li key={g.id}>
                  <button
                    onClick={() => useApp.getState().openAttempts(g.id)}
                    className="block w-full rounded-[5px] border-[1.5px] border-transparent px-4 py-3 text-left transition-colors hover:border-line-strong hover:bg-panel"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="truncate text-[13px] font-medium">{g.prompt.split("\n")[0]}</span>
                      <span className="truncate text-[12px] text-mute">Best of {g.workspaceIds.length}</span>
                      <span className="ml-auto shrink-0 text-[12px] font-medium text-ok">Attempts ready to compare</span>
                    </div>
                    <p className="mt-1 truncate text-[13px] text-dim">{g.attempts.map((a, i) => `${attemptLetter(i)} ${a.summary?.checks === "pass" ? "passed" : a.summary?.checks === "none" ? "no checks" : "failed"}`).join(" · ")}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {rows.length > 0 && (
          <ul className="mx-auto max-w-[808px] space-y-1 px-6 py-4">
            {rows.map((r) => (
              <InboxRow
                key={r.ws.id}
                row={r}
                repo={repos.find((x) => x.id === r.ws.repoId)?.name}
                focused={r.ws.id === focused?.ws.id}
                chips={r.ws.id === focused?.ws.id ? chips : null}
                onFocus={() => setFocusedId(r.ws.id)}
                onSend={(c) => void send(r, c)}
                onDismiss={() => dismiss(r)}
                onSnooze={(until) => snooze(r, until)}
              />
            ))}
          </ul>
          )}
          </>
        )}
      </div>}
    </div>
  );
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
  focused,
  chips,
  onFocus,
  onSend,
  onDismiss,
  onSnooze,
}: {
  row: Row;
  repo: string | undefined;
  focused: boolean;
  chips: Chips | null;
  onFocus: () => void;
  onSend: (chip: Suggestion | string) => void;
  onDismiss: () => void;
  onSnooze: (until: number) => void;
}) {
  const { ws, summary, reason } = row;
  const bugs = reviewBugCount(useApp((st) => st.reviews[ws.id]?.review));
  const routineName = useApp((s) => s.routines.find((r) => r.id === ws.routineId)?.name) ?? summary?.routineName;
  const snoozed = isSnoozed(ws);
  const running = ws.status === "running";
  const days = Math.floor((Date.now() - ws.createdAt) / 86_400_000);
  const approval = useApp((st) => (reason === "approval" ? st.approvals.find((a) => a.workspaceId === ws.id) : undefined));
  const snippet =
    reason === "approval"
      ? undefined // the approval card below shows the action itself
      : reason === "checksFailed"
      ? `${ws.checksCommand ?? "Checks"} failed: ${(ws.checksOutput ?? "").trim().split("\n").pop() ?? ""}`
      : reason === "needsSync"
        ? `Conflicts with base in ${ws.syncConflicts.join(", ")}`
        : reason === "stackRebase"
        ? "A lower PR merged and the rest of the stack conflicts with the new base"
        : reason === "comments"
          ? `${ws.commentsNew} unresolved thread${ws.commentsNew === 1 ? "" : "s"} from reviewers`
          : reason === "commentsDone"
            ? ws.commentsNote
            : reason === "stale"
              ? `${ws.behind} commit${ws.behind === 1 ? "" : "s"} behind base, open ${days} day${days === 1 ? "" : "s"}`
              : reason === "error"
                ? (summary?.lastTurnError ?? summary?.lastAssistantText)
                : summary?.lastAssistantText;

  return (
    <li
      data-inbox-workspace={ws.id}
      data-focused={focused}
      onMouseEnter={onFocus}
      onFocus={onFocus}
      className={cn(
        "relative rounded-[5px] border-[1.5px] px-4 py-3 transition-colors",
        focused ? "border-line-strong bg-panel" : "border-transparent",
      )}
    >
      <div className="flex items-center gap-2.5">
        <StatusDot status={ws.status} />
        <button className="min-w-0 break-words text-left text-[13px] font-medium hover:underline" onClick={() => useApp.getState().select(ws.id)}>{ws.name}</button>
        {repo && <span title={repo} className="truncate text-[12px] text-mute">{repo}</span>}
        {(ws.routineId || summary?.routineName) && (
          <span className="flex shrink-0 items-center gap-1 text-[12px] text-mute">
            <Clock className="size-3" /> {routineName ?? "Routine"}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-3">
          {reason ? (
            <span className={cn("text-[12px] font-medium", reasonMeta(reason).tone)}>{reasonMeta(reason, bugs).label}</span>
          ) : snoozed ? (
            <span className="flex items-center gap-1 text-[12px] font-medium text-mute">
              <Clock className="size-3" />
              Snoozed until {formatSnooze(ws.snoozedUntil)}
            </span>
          ) : (
            <span className={cn("text-[12px] font-medium", running ? "text-run" : "text-mute")}>
              {running ? "Working…" : "Idle"}
            </span>
          )}
          {summary && <span className="text-[12px] tabular-nums text-mute">{timeAgo(summary.lastActivityTs)}</span>}
          <AgentIcon agent={ws.agent} className="size-3 opacity-70" />
        </span>
      </div>
      {snippet && (
        <p title={snippet} className={cn("mt-1 truncate pl-[18px] text-[13px]", reason === "error" || reason === "checksFailed" ? "text-bad" : "text-dim")}>
          {snippet.replace(/\s+/g, " ")}
        </p>
      )}
      {approval && <ApprovalCard approval={approval} className="mt-3 ml-[18px]" />}
      {reason === "toolbox" && <Button variant="outline" className="ml-[18px] mt-2" onClick={() => {
        const run = waitingRun(useToolbox.getState().runs, ws.id);
        if (run) useToolbox.getState().openRun(run.id);
      }}>Open run</Button>}
      {!approval && reason !== "toolbox" && focused && chips && <Expanded row={row} chips={chips} onSend={onSend} onDismiss={onDismiss} onSnooze={onSnooze} />}
    </li>
  );
}

function Expanded({
  row,
  chips,
  onSend,
  onDismiss,
  onSnooze,
}: {
  row: Row;
  chips: Chips;
  onSend: (chip: Suggestion | string) => void;
  onDismiss: () => void;
  onSnooze: (until: number) => void;
}) {
  const { ws } = row;
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-3 space-y-3 pl-[18px]">
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.items.map((c, i) => (
          <button
            key={c.label}
            title={c.label + " (" + (i + 1) + ")"}
            onClick={() => onSend(c)}
            className="min-h-7 rounded bg-hover px-2.5 text-[13px] text-fg hover:bg-fg hover:text-bg"
          >
            {c.label}
          </button>
        ))}
        {chips.loading && (
          <span className="flex items-center gap-2 pl-1 text-[12px] text-mute">
            <span className="dither-march h-2 w-10 bg-run" />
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
          className="h-8 min-w-0 flex-1 rounded-[4px] border-[1.5px] border-line bg-bg px-2.5 text-[13px] placeholder:text-mute focus:border-line-strong focus:outline-none"
        />
        <Button title="Open (Enter)" onClick={() => useApp.getState().select(ws.id)}>
          Open
        </Button>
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
                className="absolute bottom-full right-0 z-20 mb-1 w-[176px] rounded-[4px] border-[1.5px] border-line-strong bg-raised p-1 shadow-hard-sm"
                onKeyDown={(e) => e.key === "Escape" && setMenu(false)}
              >
                {snoozeOptions().map((o) => (
                  <button
                    key={o.label}
                    onClick={() => {
                      setMenu(false);
                      onSnooze(o.until);
                    }}
                    className="flex h-7 w-full items-center rounded-[3px] px-2 text-left text-[12px] font-medium text-dim hover:bg-hover hover:text-fg"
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
