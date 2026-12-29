import { pickRepo } from "./Sidebar";
import { Dialog, PageTitle } from "./ui";
import { CircleDot, LoaderCircle, MessageSquare, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { timeAgo } from "../lib/attention";
import { api, type AgentKind, type Issue } from "../lib/ipc";
import { defaultAgentModel } from "../lib/settings";
import { useApp } from "../stores/app";
import { Button, IconButton, agentLabel, AgentIcon, cn } from "./ui";
import { LinearIssues, SourceSwitch, type IssueSource } from "./LinearIssues";

const PLANNER = "shipkit:planner";
const TICKET_WRITER = "shipkit:ticket-writer";

/** The default agent from Settings (replaces the old remembered-last-agent behaviour). */
/** The role from Settings; empty = none. */
function defaultRole(): string {
  return useApp.getState().settings?.defaultProfile ?? "";
}

function lastAgent(): AgentKind {
  return defaultAgentModel().agent;
}

interface Loaded {
  issues: Issue[];
  error: string | null;
}
/** Last result per repo so reopening the view is instant; every open still refetches. */
const cache = new Map<string, Loaded>();

/** GitHub issues by default; a Linear key in Settings > Integrations adds the Linear list behind a switch. */
export function Issues() {
  const [linearOn, setLinearOn] = useState(false);
  const [source, setSource] = useState<IssueSource>(() => (localStorage.getItem("issuesSource") === "linear" ? "linear" : "github"));
  useEffect(() => {
    api.integrationsStatus().then((s) => setLinearOn(s.linear.set), e => useApp.getState().setError("Could not check Linear access. Reopen Issues to retry. " + String(e)));
  }, []);
  const choose = (next: IssueSource) => {
    setSource(next);
    try {
      localStorage.setItem("issuesSource", next);
    } catch {
      useApp.getState().setError("Couldn’t remember your issue source. Check local storage before closing Orbit.");
    }
  };
  const switcher = linearOn ? <SourceSwitch source={source} onChange={choose} /> : null;
  return linearOn && source === "linear" ? <LinearIssues switcher={switcher} /> : <GitHubIssues switcher={switcher} />;
}

function GitHubIssues({ switcher }: { switcher: React.ReactNode }) {
  const repos = useApp((s) => s.repos);
  const workspaces = useApp((s) => s.workspaces);
  const [repoId, setRepoId] = useState(() => {
    const saved = localStorage.getItem("lastRepo");
    return repos.find((r) => r.id === saved)?.id ?? repos[0]?.id ?? "";
  });
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState<Loaded | undefined>(() => cache.get(repoId));
  const [loading, setLoading] = useState(false);
  const [focusedNumber, setFocusedNumber] = useState<number | null>(null);
  const [starting, setStarting] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const repoRef = useRef(repoId);

  const load = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    let result: Loaded;
    try {
      result = { issues: await api.listIssues(id), error: null };
    } catch (e) {
      result = { issues: [], error: String(e).replace(/^Error:\s*/, "") };
    }
    cache.set(id, result);
    // Ignore a slow response for a repo the user has since left.
    setLoaded((prev) => (repoRef.current === id ? result : prev));
    setLoading(false);
  }, []);

  useEffect(() => {
    repoRef.current = repoId;
    setLoaded(cache.get(repoId));
    setFocusedNumber(null);
    void load(repoId);
  }, [repoId, load]);

  const issues = loaded?.issues;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, "");
    if (!q || !issues) return issues ?? [];
    return issues.filter(
      (i) => String(i.number).includes(q) || i.title.toLowerCase().includes(q) || i.labels.some((l) => l.toLowerCase().includes(q)),
    );
  }, [issues, query]);

  const focusedIndex = Math.max(0, visible.findIndex((i) => i.number === focusedNumber));
  const focused = visible[focusedIndex] as Issue | undefined;
  const workspaceFor = useCallback(
    (n: number) => workspaces.find((w) => w.repoId === repoId && w.issueNumber === n),
    [workspaces, repoId],
  );

  const start = useCallback(
    async (issue: Issue, profile: string) => {
      if (starting !== null) return;
      setStarting(issue.number);
      try {
        const ws = await api.startIssue({ repoId, number: issue.number, title: issue.title, profile, agent: lastAgent(), model: defaultAgentModel().model || null });
        useApp.getState().upsertWorkspace(ws);
        useApp.getState().select(ws.id);
      } catch (e) {
        useApp.getState().setError(String(e));
      } finally {
        setStarting(null);
      }
    },
    [repoId, starting],
  );

  const act = useCallback(
    (issue: Issue, profile: string) => {
      const existing = workspaceFor(issue.number);
      if (existing) useApp.getState().select(existing.id);
      else void start(issue, profile);
    },
    [workspaceFor, start],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.defaultPrevented || (e.key === "Enter" && t?.closest("button"))) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = useApp.getState();
      if (s.paletteOpen || s.newWorkspaceOpen || s.ticketOpen) return;
      const move = (delta: number) => {
        if (!visible.length) return;
        const next = Math.min(visible.length - 1, Math.max(0, focusedIndex + delta));
        const item = document.querySelectorAll<HTMLElement>("[data-issue-row]")[next];
        item?.focus({ preventScroll: true });
        item?.scrollIntoView({ block: "nearest" });
        setFocusedNumber(visible[next].number);
      };
      if (e.key === "j" || e.key === "ArrowDown") move(1);
      else if (e.key === "k" || e.key === "ArrowUp") move(-1);
      else if (e.key === "/") searchRef.current?.focus();
      else if (e.key === "Enter" && focused) act(focused, defaultRole());
      else if (e.key.toLowerCase() === "p" && focused && !workspaceFor(focused.number)) void start(focused, PLANNER);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, focusedIndex, focused, act, start, workspaceFor]);

  const noRemote = loaded?.error?.startsWith("No GitHub remote");

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 px-6 py-2.5" data-tauri-drag-region>
        <h1 className="text-[15px] font-semibold tracking-[-0.02em]">Issues</h1>
        {switcher}
        {repos.length > 1 && (
          <select aria-label="Issues project"
            value={repoId}
            onChange={(e) => setRepoId(e.target.value)}
            className="h-8 min-w-0 max-w-40 rounded bg-panel px-2 text-[13px] text-fg"
          >
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        <input
          ref={searchRef}
          aria-label="Search issues"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (setQuery(""), searchRef.current?.blur())}
          placeholder="Search title, #number, label…"
          className="h-8 min-w-40 flex-1 rounded-lg bg-panel px-3 text-[13px] placeholder:text-mute"
        />
        <IconButton
          onClick={() => void load(repoId)}
          disabled={!repoId || loading}
          label="Refresh" title="Refresh"
          className="grid size-7 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg disabled:opacity-40"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </IconButton>
        <Button variant="primary" disabled={!repoId} onClick={() => useApp.getState().setTicketOpen(true, repoId)}>
          <Plus className="size-3.5" /> New ticket
        </Button>
      </header>


      <div className="min-h-0 flex-1 overflow-y-auto">
        {!repoId ? (
          <Message title="Add a project to see its issues" body="Issues come from the project’s GitHub repository."
            action={<Button variant="primary" onClick={() => void pickRepo()}>Add project</Button>} />
        ) : loaded === undefined ? (
          <Message title="Loading issues…" body="" />
        ) : noRemote ? (
          <Message title="This project isn’t on GitHub" body="Add a remote with git remote add origin <url> and its issues show here."
            action={<Button variant="outline" onClick={() => void load(repoId)}>Check again</Button>} />
        ) : loaded.error ? (
          <Message title="Couldn’t load the issues" body={<span className="selectable whitespace-pre-wrap text-bad">{loaded.error}</span>}
            action={<Button variant="outline" onClick={() => void load(repoId)}>Try again</Button>} />
        ) : visible.length === 0 ? (
          <Message
            title={query ? "No matching issues" : "No open issues"}
            body={query ? "Try a different search." : "Issues you open on GitHub show up here."}
            action={query ? <Button variant="outline" onClick={() => setQuery("")}>Clear search</Button>
              : <Button variant="outline" onClick={() => useApp.getState().setTicketOpen(true, repoId)}>Write a ticket</Button>}
          />
        ) : (
          <div className="mx-auto max-w-[808px] px-6 pb-6 pt-4">
            <div className="mb-5 px-4">
              <PageTitle sub="Start one and an agent works on it in its own copy of your code.">
                {visible.length === 1 ? "1 open issue" : `${visible.length} open issues`}
              </PageTitle>
            </div>
            <ul className="space-y-1">
            {visible.map((issue) => (
              <IssueRow
                key={issue.number}
                issue={issue}
                focused={issue.number === focused?.number}
                workspaceId={workspaceFor(issue.number)?.id}
                starting={starting === issue.number}
                disabled={starting !== null}
                onFocus={() => setFocusedNumber(issue.number)}
                onStart={() => act(issue, defaultRole())}
                onPlan={() => act(issue, PLANNER)}
              />
            ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

function Message({ title, body, action }: { title: string; body: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-[808px] px-10 pt-8 [overflow-wrap:anywhere]">
      <PageTitle sub={body || undefined}>{title}</PageTitle>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

function IssueRow({
  issue,
  focused,
  workspaceId,
  starting,
  disabled,
  onFocus,
  onStart,
  onPlan,
}: {
  issue: Issue;
  focused: boolean;
  workspaceId: string | undefined;
  starting: boolean;
  disabled: boolean;
  onFocus: () => void;
  onStart: () => void;
  onPlan: () => void;
}) {
  const updated = Date.parse(issue.updatedAt);
  return (
    <li
      data-issue-row tabIndex={0} onFocus={onFocus}
      onMouseEnter={onFocus}
      className={cn(
        "relative rounded-2xl px-4 py-3 transition-colors",
        focused ? "bg-panel" : "",
      )}
    >
      <div className="flex items-center gap-2.5">
        <CircleDot className="size-3.5 shrink-0 text-mute" />
        <span className="text-[12px] tabular-nums text-mute">#{issue.number}</span>
        <span className="min-w-0 break-words text-[14px] font-medium">{issue.title}</span>
        <span className="ml-auto flex max-w-[45%] shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
          {issue.comments > 0 && (
            <span className="flex items-center gap-1 text-[12px] tabular-nums text-mute">
              <MessageSquare className="size-3" />
              {issue.comments}
            </span>
          )}
          <span className="text-[12px] text-mute">{issue.author}</span>
          {!Number.isNaN(updated) && <span className="text-[12px] tabular-nums text-mute">{timeAgo(updated)}</span>}
        </span>
      </div>
      {issue.labels.length > 0 && <p className="mt-1 pl-[24px] text-[12px] text-mute [overflow-wrap:anywhere]">{issue.labels.join(" · ")}</p>}
      {(focused || starting) && (
        <div className="mt-3 flex items-center gap-2 pl-[24px]">
          {workspaceId ? (
            <Button title="Open workspace (Enter)" onClick={() => useApp.getState().select(workspaceId)}>
              Open workspace
            </Button>
          ) : (
            <>
              <Button title="Start (Enter)" variant="primary" disabled={disabled} onClick={onStart}>
                {starting && <LoaderCircle className="size-3.5 animate-spin" />}
                Start
              </Button>
              <Button title="Plan (P)" variant="outline" disabled={disabled} onClick={onPlan}>
                Plan
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** First line of the notes, trimmed to a sidebar-friendly title. */
function titleFrom(notes: string) {
  const line = notes.trim().split("\n")[0].replace(/\s+/g, " ");
  return `Ticket: ${line.length > 40 ? `${line.slice(0, 39)}…` : line}`;
}

/** Rough notes in, a well-formed GitHub issue out: runs `shipkit:write-ticket` under the Ticket writer profile. */
export function NewTicket() {
  const repos = useApp((s) => s.repos);
  const [repoId, setRepoId] = useState(() => {
    const saved = useApp.getState().ticketRepoId ?? localStorage.getItem("lastRepo");
    return repos.find((r) => r.id === saved)?.id ?? repos[0]?.id ?? "";
  });
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const close = () => useApp.getState().setTicketOpen(false);
  const submit = async () => {
    const text = notes.trim();
    if (!repoId || !text || busy) return;
    setBusy(true);
    const agent = lastAgent();
    try {
      const ws = await api.createWorkspace({ repoId, name: titleFrom(text), agent, model: defaultAgentModel().model || null, profile: TICKET_WRITER });
      useApp.getState().upsertWorkspace(ws);
      await api.runSkill(ws.id, "shipkit:write-ticket", text);
      useApp.getState().select(ws.id);
      close();
    } catch (e) {
      useApp.getState().setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog aria-label="New ticket" className="fixed inset-0 z-50 grid place-items-center bg-overlay " onDismiss={close}>
      <div
        className="w-[560px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl bg-raised shadow-pop"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
        }}
      >
        <div className="px-4 pt-4">
          <span className="block text-[15px] font-semibold">New ticket</span>
          <span className="text-[12px] text-mute">A read-only agent checks the code and files the issue.</span>
        </div>
        <textarea
          ref={ref} aria-label="Ticket notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={6}
          placeholder="Describe the bug or feature roughly…"
          className="block w-full resize-none bg-transparent px-4 py-3 text-[14px] leading-relaxed placeholder:text-mute focus:outline-none"
        />
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
          {repos.length > 1 && (
            <select aria-label="Ticket project"
              value={repoId}
              onChange={(e) => setRepoId(e.target.value)}
              className="h-8 min-w-0 max-w-40 rounded bg-panel px-2 text-[13px] text-fg"
            >
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
          <span className="flex items-center gap-1.5 text-[12px] text-mute">
            <AgentIcon agent={lastAgent()} className="size-3" />
            {agentLabel[lastAgent()]}
          </span>
          <span className="flex-1" />
          <Button onClick={close} disabled={busy}>Cancel</Button>
          <Button variant="primary" title="Write ticket (Ctrl+Enter)" onClick={() => void submit()} disabled={!repoId || !notes.trim() || busy}>
            {busy && <LoaderCircle className="size-3.5 animate-spin" />}
            Write ticket
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
