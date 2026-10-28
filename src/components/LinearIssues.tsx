import { CircleDot, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { timeAgo } from "../lib/attention";
import { api, type LinearIssue, type LinearTeam } from "../lib/ipc";
import { defaultAgentModel } from "../lib/settings";
import { useApp } from "../stores/app";
import { Button, Kbd, cn } from "./ui";

const PLANNER = "shipkit:planner";

export type IssueSource = "github" | "linear";

/** GitHub / Linear switch for the Issues header; only shown once a Linear key is set. */
export function SourceSwitch({ source, onChange }: { source: IssueSource; onChange: (s: IssueSource) => void }) {
  return (
    <div role="radiogroup" aria-label="Issue source" data-issue-source={source} className="flex rounded-[4px] border-[1.5px] border-line-strong p-0.5">
      {(["github", "linear"] as const).map((s) => (
        <button
          key={s}
          role="radio"
          aria-checked={source === s}
          data-source={s}
          onClick={() => source !== s && onChange(s)}
          className={cn("h-6 rounded-[2px] px-2.5 text-[12px] font-medium transition-colors", source === s ? "bg-fg text-bg" : "text-mute hover:text-dim")}
        >
          {s === "github" ? "GitHub" : "Linear"}
        </button>
      ))}
    </div>
  );
}

interface Loaded {
  issues: LinearIssue[];
  error: string | null;
}

export function LinearIssues({ switcher }: { switcher: React.ReactNode }) {
  const repos = useApp((s) => s.repos);
  const workspaces = useApp((s) => s.workspaces);
  const settings = useApp((s) => s.settings);
  const [fallbackRepo, setFallbackRepo] = useState(() => {
    const saved = localStorage.getItem("lastRepo");
    return repos.find((r) => r.id === saved)?.id ?? repos[0]?.id ?? "";
  });
  const [teams, setTeams] = useState<LinearTeam[]>([]);
  const [team, setTeam] = useState(() => settings?.linearDefaultTeam ?? "");
  const [mine, setMine] = useState(true);
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [loading, setLoading] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    api.linearTeams().then(setTeams, () => {});
  }, []);

  const load = useCallback(async () => {
    const mySeq = ++seq.current;
    setLoading(true);
    let result: Loaded;
    try {
      result = { issues: await api.linearListIssues({ mine, team, query: query.trim() }), error: null };
    } catch (e) {
      result = { issues: [], error: String(e).replace(/^Error:\s*/, "") };
    }
    // A slower, older request must not overwrite a newer answer.
    if (seq.current === mySeq) {
      setLoaded(result);
      setLoading(false);
    }
  }, [mine, team, query]);

  // Filters reload at once; typing waits for a pause.
  const first = useRef(true);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), first.current ? 0 : 300);
    first.current = false;
    return () => window.clearTimeout(t);
  }, [load]);

  const visible = useMemo(() => loaded?.issues ?? [], [loaded]);
  const focusedIndex = Math.max(0, visible.findIndex((i) => i.id === focusedId));
  const focused = visible[focusedIndex] as LinearIssue | undefined;
  const workspaceFor = useCallback((identifier: string) => workspaces.find((w) => w.linearIssue === identifier), [workspaces]);
  const repoFor = (i: LinearIssue) => i.repoId ?? fallbackRepo;

  const start = useCallback(
    async (issue: LinearIssue, profile: string) => {
      const repoId = issue.repoId ?? fallbackRepo;
      if (starting !== null || !repoId) return;
      setStarting(issue.id);
      try {
        const ws = await api.startLinearIssue({ repoId, identifier: issue.identifier, profile, agent: defaultAgentModel().agent, model: defaultAgentModel().model || null });
        useApp.getState().upsertWorkspace(ws);
        useApp.getState().select(ws.id);
      } catch (e) {
        useApp.getState().setError(String(e));
      } finally {
        setStarting(null);
      }
    },
    [fallbackRepo, starting],
  );

  const act = useCallback(
    (issue: LinearIssue, profile: string) => {
      const existing = workspaceFor(issue.identifier);
      if (existing) useApp.getState().select(existing.id);
      else void start(issue, profile);
    },
    [workspaceFor, start],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = useApp.getState();
      if (s.paletteOpen || s.newWorkspaceOpen || s.packsOpen || s.ticketOpen) return;
      const move = (delta: number) => {
        if (!visible.length) return;
        setFocusedId(visible[Math.min(visible.length - 1, Math.max(0, focusedIndex + delta))].id);
      };
      if (e.key === "j" || e.key === "ArrowDown") move(1);
      else if (e.key === "k" || e.key === "ArrowUp") move(-1);
      else if (e.key === "/") searchRef.current?.focus();
      else if (e.key === "Enter" && focused) act(focused, settings?.defaultProfile ?? "");
      else if (e.key.toLowerCase() === "p" && focused && !workspaceFor(focused.identifier)) void start(focused, PLANNER);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, focusedIndex, focused, act, start, workspaceFor, settings?.defaultProfile]);

  const select = "h-7 rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium text-fg focus:outline-none";
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-bg" data-linear-issues>
      <header className="relative flex h-12 shrink-0 items-center gap-4 px-6" data-tauri-drag-region>
        <h1 className="text-[15px] font-semibold tracking-[-0.02em]">Issues</h1>
        {switcher}
        <select aria-label="Linear team" value={team} onChange={(e) => setTeam(e.target.value)} className={select}>
          <option value="">All teams</option>
          {teams.map((t) => (
            <option key={t.id} value={t.key}>
              {t.name}
            </option>
          ))}
          {team && !teams.some((t) => t.key === team) && <option value={team}>{team}</option>}
        </select>
        <div role="radiogroup" aria-label="Assignee" className="flex rounded-[4px] border-[1.5px] border-line-strong p-0.5">
          {([true, false] as const).map((m) => (
            <button
              key={String(m)}
              role="radio"
              aria-checked={mine === m}
              onClick={() => setMine(m)}
              className={cn("h-6 rounded-[2px] px-2.5 text-[12px] font-medium transition-colors", mine === m ? "bg-fg text-bg" : "text-mute hover:text-dim")}
            >
              {m ? "Assigned to me" : "Everyone"}
            </button>
          ))}
        </div>
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (setQuery(""), searchRef.current?.blur())}
          placeholder="Search title or ENG-123…"
          className="h-7 w-[220px] min-w-0 rounded-[4px] border-[1.5px] border-line bg-bg px-2.5 text-[12.5px] placeholder:text-mute focus:border-line-strong focus:outline-none"
        />
        <span className="flex-1" />
        {repos.length > 1 && (
          <select aria-label="Repository for unmapped issues" title="Repository used when no mapping covers the issue" value={fallbackRepo} onChange={(e) => setFallbackRepo(e.target.value)} className={select}>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        <button
          onClick={() => void load()}
          disabled={loading}
          title="Refresh"
          className="grid size-7 place-items-center rounded-[4px] text-mute hover:bg-hover hover:text-fg disabled:opacity-40"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </button>
      </header>
      <div className="border-t-[1.5px] border-line" />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loaded === undefined ? (
          <Message title="Loading issues…" body="" />
        ) : loaded.error ? (
          <div className="grid h-full place-items-center px-6">
            <p className="selectable max-w-[520px] whitespace-pre-wrap text-center text-[12.5px] font-medium text-bad">{loaded.error}</p>
          </div>
        ) : visible.length === 0 ? (
          <Message title={query ? "No matching issues" : "No open issues"} body={query ? "Try a different search." : mine ? "Nothing open is assigned to you. Try Everyone." : "Open issues of the team show up here."} />
        ) : (
          <ul className="mx-auto max-w-[880px] space-y-1 px-6 py-4">
            {visible.map((issue) => (
              <LinearRow
                key={issue.id}
                issue={issue}
                focused={issue.id === focused?.id}
                workspaceId={workspaceFor(issue.identifier)?.id}
                starting={starting === issue.id}
                disabled={starting !== null || !repoFor(issue)}
                onFocus={() => setFocusedId(issue.id)}
                onStart={() => act(issue, settings?.defaultProfile ?? "")}
                onPlan={() => act(issue, PLANNER)}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="grid h-full place-items-center">
      <div className="text-center">
        <p className="label text-mute">{title}</p>
        {body && <p className="mt-1.5 text-[12.5px] text-mute">{body}</p>}
      </div>
    </div>
  );
}

function LinearRow({
  issue,
  focused,
  workspaceId,
  starting,
  disabled,
  onFocus,
  onStart,
  onPlan,
}: {
  issue: LinearIssue;
  focused: boolean;
  workspaceId: string | undefined;
  starting: boolean;
  disabled: boolean;
  onFocus: () => void;
  onStart: () => void;
  onPlan: () => void;
}) {
  const updated = Date.parse(issue.updatedAt);
  const repoName = useApp((s) => s.repos.find((r) => r.id === issue.repoId)?.name);
  return (
    <li
      data-linear-issue={issue.identifier}
      onMouseEnter={onFocus}
      className={cn("relative rounded-[5px] border-[1.5px] px-4 py-3 transition-colors", focused ? "border-line-strong bg-panel" : "border-transparent")}
    >
      <div className="flex items-center gap-2.5">
        <CircleDot className="size-3.5 shrink-0 text-mute" />
        <span className="text-[12px] tabular-nums text-mute">{issue.identifier}</span>
        <span className="truncate text-[13px] font-medium">{issue.title}</span>
        <span className="ml-auto flex shrink-0 items-center gap-3">
          {issue.priority > 0 && <span className="text-[11.5px] text-mute">{issue.priorityLabel}</span>}
          <span className="text-[11.5px] text-mute">{issue.state}</span>
          {repoName && <span className="text-[11.5px] text-mute">{repoName}</span>}
          {!Number.isNaN(updated) && <span className="text-[11.5px] tabular-nums text-mute">{timeAgo(updated)}</span>}
        </span>
      </div>
      {issue.labels.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1 pl-[24px]">
          {issue.labels.map((l) => (
            <span key={l} className="rounded-[3px] border border-line px-1.5 py-px text-[10.5px] font-medium text-mute">
              {l}
            </span>
          ))}
        </div>
      )}
      {(focused || starting) && (
        <div className="mt-3 flex items-center gap-2 pl-[24px]">
          {workspaceId ? (
            <Button variant="outline" onClick={() => useApp.getState().select(workspaceId)}>
              Open workspace <Kbd>Enter</Kbd>
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={disabled} onClick={onStart}>
                {starting && <LoaderCircle className="size-3.5 animate-spin" />}
                Start <Kbd>Enter</Kbd>
              </Button>
              <Button variant="ghost" disabled={disabled} onClick={onPlan}>
                Plan <Kbd>P</Kbd>
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}
