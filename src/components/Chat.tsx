import { usePrReview } from "../stores/prReview";
import { usePreview } from "../stores/preview";
import { asksQuestion, hasApproval } from "../lib/attention";
import { Popover, Button, WorkingMark, cn } from "./ui";
import { historyWindow, PAGE, type TranscriptRange } from "../lib/transcriptWindow";
import { useTranscriptNavigation } from "../stores/transcriptNavigation";
import { OrchestrationCard } from "./OrchestrationCard";
import { ChatResult, useWorkspaceRun } from "./toolbox/ChatCard";
import { ChatNotices, latestFailure } from "./ChatNotices";
import { ChatMenu } from "./ChatMenu";
import { LiveCard } from "./LiveCard";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { Check, ChevronRight, CircleAlert, FilePen, FileText, Image as ImageIcon, GitBranch, GitPullRequest, History, Globe, MoreHorizontal, Search, Square, SquareTerminal, Wrench, X, Zap } from "lucide-react";
import { Suspense, lazy, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const MarkdownText = lazy(() => import("./MarkdownText"));
import { ChatImage, FileRow, ImageRow } from "./ChatImage";
import { type PrStatus, type Related, type Workspace } from "../lib/ipc";
import { carriedOn as wentOn, describeTools, failureTail, fold, formatCost, formatDuration, formatTokens, toolSummary, type Block, type ToolCallView } from "../lib/transcript";
import { firstLine } from "../lib/chatText";
import { useCode } from "../stores/code";
import { parseReviewMessage } from "../stores/review";
import { diffTotals, useApp } from "../stores/app";
import { detailLevels, useDetail, type Detail } from "../stores/detail";
import { Composer } from "./prompt/Composer";
import { SetupRow } from "./WorktreeScripts";
import { ReadAloudButton } from "./voice/ReadAloudButton";
import { commentsSummary } from "../lib/comments";

/** `mail` is the Inbox's reading pane: its own buttons in the header, and quick replies over the box. */
export function Chat({ ws, mail }: { ws: Workspace; mail?: { back: React.ReactNode; actions: React.ReactNode; replies: React.ReactNode } }) {
  const keyLabel = useKeybindingLabels();
  const events = useApp((s) => s.transcripts[ws.id]);
  const live = useApp((s) => s.live[ws.id] ?? "");
  const level = useDetail((s) => s.level);
  const blocks = useMemo(() => fold(events ?? [], level === "all"), [events, level]);
  const running = ws.status === "running";
  const [overflow, setOverflow] = useState(false);
  const summary = useApp(s => s.summaries[ws.id]);
  const pendingApproval = useApp(s => hasApproval(s.approvals,ws.id));
  const blocked = useApp(s => s.goals[ws.id]?.status === "blocked");
  const totals = diffTotals(useApp(s => s.changes[ws.id]));
  const shipOpen = useApp(s => s.shipOpen);
  const focusMode = useApp((s) => s.focusMode);
  const needs = pendingApproval || blocked || (!running && !!summary && ws.dismissedSeq < summary.lastSeq && asksQuestion(summary.lastAssistantText));
  const review = () => {
    useApp.getState().setView("review");
    void usePrReview.getState().open({kind:"local",workspaceId:ws.id});
  };

  return (
    <div
      className="relative flex min-w-0 flex-1 flex-col bg-bg"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = [...e.dataTransfer.files];
        if (files.length === 0) return;
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("orbit-attach-files", { detail: { workspaceId: ws.id, files } }));
      }}
    >
      <header data-running={running || undefined} className="@container relative flex h-14 shrink-0 items-center gap-2 px-5" data-tauri-drag-region>
        {mail?.back}
        <h1 title={ws.name} className="min-w-12 truncate text-[15px] font-semibold">{ws.name}</h1>
        {needs ? <span data-state-pill="needs" className="flex h-7 shrink-0 items-center rounded-full bg-fg px-3 text-[13px] font-medium text-bg">Needs you</span>
          : running && <span data-state-pill="working" className="flex h-7 shrink-0 items-center gap-2 rounded-full bg-raised pl-2 pr-3 text-[13px] text-run"><WorkingMark size={15} />Working</span>}
        <span className="flex-1" data-tauri-drag-region />
        {mail ? <div className="flex shrink-0 items-center gap-1">{mail.actions}</div> : focusMode ? <Button onClick={() => useApp.getState().setFocusMode(false)}>Exit focus</Button> :
          <div className="flex shrink-0 items-center gap-1">
            {shipOpen && <Button className="@max-[560px]:hidden" onClick={() => useApp.getState().setShipOpen(false)}>Chat</Button>}
            <Button onClick={review} title={"Review changes" + (keyLabel("views.review") ? ` (${keyLabel("views.review")})` : "")}>
              Changes
              {(totals.additions > 0 || totals.deletions > 0) && <span className="tabular-nums text-mute @max-[520px]:hidden">+{totals.additions} −{totals.deletions}</span>}
            </Button>
            <ShipButton ws={ws} />
          </div>}
        {!mail && <div className="relative shrink-0">
          <Button aria-label="Workspace actions" title="Chat menu" aria-haspopup="menu" aria-expanded={overflow} onClick={() => setOverflow(!overflow)} className={cn("w-8 justify-center px-0", overflow && "bg-hover")}><MoreHorizontal className="size-4" /></Button>
          {overflow && <>
            <div className="fixed inset-0 z-20" onMouseDown={() => setOverflow(false)} />
            <ChatMenu ws={ws} running={running} onClose={() => setOverflow(false)} />
          </>}
        </div>}
      </header>
      <RelatedPopover ws={ws} />
      <DetailNote />

      <Transcript blocks={blocks} live={live} running={running} loading={!events} wsId={ws.id} />
      <div className="shrink-0 px-4"><ChatNotices ws={ws} blocks={blocks} running={running} /></div>
      {mail?.replies}
      <Composer ws={ws} running={running} />
    </div>
  );
}

/** Says which level is now on, for a moment after it changes. */
function DetailNote() {
  const level = useDetail((s) => s.level);
  const changed = useDetail((s) => s.changed);
  const [seen, setSeen] = useState(changed);
  const keyLabel = useKeybindingLabels();
  useEffect(() => {
    if (changed === seen) return;
    const id = window.setTimeout(() => setSeen(changed), 1800);
    return () => clearTimeout(id);
  }, [changed, seen]);
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-16 z-30 flex justify-center">
      {changed !== seen && (
        <div data-detail-note={level} className="w-[300px] rounded-[14px] bg-raised p-2 text-[13px] shadow-pop">
          <div className="flex justify-between px-3 pb-1.5 pt-1 text-[12px] text-mute"><span>How much to show</span><span>{keyLabel("chat.detail") && `${keyLabel("chat.detail")} to switch`}</span></div>
          {detailLevels.map((l) => (
            <div key={l.id} className={cn("flex items-center rounded-[10px] px-3 py-1.5", l.id === level && "bg-hover")}>
              <div className="flex-1"><div className="font-medium">{l.label}</div><div className="text-[12px] text-mute">{l.hint}</div></div>
              {l.id === level && <Check className="size-4" />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Native folder picker, then attaches the folder to the workspace. */
export function pickAttachFolder(workspaceId: string) {
  return useApp.getState().pickAttachFolder(workspaceId);
}

const relationLabel: Record<Related["relation"], string> = { dependent: "uses this", dependency: "used by this" };

/** Suggestions from discovery plus "always attach" toggles for what is attached. */
function RelatedPopover({ ws }: { ws: Workspace }) {
  const open = useApp((s) => s.relatedOpen);
  const suggestions = useApp((s) => s.related[ws.id]) ?? [];
  const attachments = useApp((s) => s.attachments[ws.id]) ?? [];
  const defaults = useApp((s) => s.relatedDefaults[ws.repoId]) ?? [];
  const repoName = useApp((s) => s.repos.find((r) => r.id === ws.repoId)?.name ?? "this repo");
  const close = () => useApp.getState().setRelatedOpen(false);

  useEffect(() => {
    if (!open) return;
    void useApp.getState().refreshRelated(ws.id);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, ws.id]);

  if (!open) return null;
  const store = useApp.getState();
  return (
    <>
      <div className="fixed inset-0 z-20" onMouseDown={close} />
      <Popover onDismiss={() => close()} className="absolute right-5 top-[52px] z-30 w-[420px] max-w-[calc(100%-2.5rem)] rounded-[14px] bg-raised p-2 shadow-pop">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <span className="flex-1 text-[13px] text-mute">Related projects</span>
          {suggestions.length > 1 && (
            <Button
              onClick={() => {
                for (const r of suggestions) void store.attachFolder(ws.id, r.path);
              }}
              className="h-6"
            >
              Attach all
            </Button>
          )}
        </div>
        {suggestions.length === 0 && <p className="px-2 pb-2 text-[12px] text-mute">No unattached related projects found.</p>}
        <ul>
          {suggestions.map((r) => (
            <li key={r.path} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-hover">
              <div className="min-w-0 flex-1" title={r.path}>
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-[12.5px] font-medium text-fg">{r.name}</span>
                  <span className="shrink-0 text-[11px] text-dim">{relationLabel[r.relation]}</span>
                </div>
                <div className="truncate text-[11px] text-mute">{r.evidence}</div>
              </div>
              <Button onClick={() => void store.attachFolder(ws.id, r.path)} className="h-6 shrink-0">
                Attach
              </Button>
            </li>
          ))}
        </ul>
        {attachments.length > 0 && (
          <>
            <div className="my-1.5 border-t border-line" />
            <div className="px-2 py-1 text-[13px] text-mute">Always attach for {repoName}</div>
            <ul>
              {attachments.map((a) => {
                const on = defaults.includes(a.path);
                return (
                  <li key={a.id}>
                    <button
                      onClick={() => void store.setRelatedDefault(ws.repoId, a.path, !on)}
                      title={a.path}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                    >
                      <span className={cn("grid size-3.5 shrink-0 place-items-center rounded-md border-[1.5px] border-line-strong", on && "bg-accent text-accent-fg")}>
                        {on && <Check className="size-2.5" strokeWidth={3.5} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-dim">{a.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Popover>
    </>
  );
}

/** Header toggle for the Ship panel, with the PR and its checks once there is one. */
function ShipButton({ ws }: { ws: Workspace }) {
  const keyLabel = useKeybindingLabels();
  const open = useApp((s) => s.shipOpen);
  const pr = useApp((s) => s.prs[ws.id]);
  return (
    <Button
      aria-pressed={open}
      onClick={() => {usePreview.getState().setTab(ws.id,false);useApp.getState().setShipOpen(!open);}}
      title={"Toggle Ship panel" + (keyLabel("workbench.toggleShip") ? ` (${keyLabel("workbench.toggleShip")})` : "")}
      className={cn("shrink-0 bg-hover text-fg hover:bg-line", open && "bg-line")}
    >
      <GitPullRequest className="size-4" /> Ship
      {pr && <PrHint pr={pr} />}
    </Button>
  );
}

function PrHint({ pr }: { pr: PrStatus }) {
  const { passed, failed, pending } = pr.checks;
  const merged = pr.state === "MERGED";
  const dot = failed > 0 ? "bg-bad" : pending > 0 ? "bg-run" : passed > 0 ? "bg-ok" : null;
  return (
    <span className="flex items-center gap-1.5 @max-[560px]:hidden">
      <span className="tabular-nums text-mute">#{pr.number}</span>
      {dot && !merged && <span className={cn("size-1.5 rounded-full", dot)} />}
    </span>
  );
}

/** Folded tool groups anchor to their first event; use the nearest preceding block. */
export function scrollToSeq(container: HTMLElement, seq: number): boolean {
  const rows = [...container.querySelectorAll<HTMLElement>("[data-event-seq]")];
  const row = rows.find(el => Number(el.dataset.eventSeq) === seq) ?? rows.filter(el => Number(el.dataset.eventSeq) < seq).sort((a, b) => Number(b.dataset.eventSeq) - Number(a.dataset.eventSeq))[0] ?? rows[0];
  if (!row) return false;
  row.querySelector<HTMLButtonElement>('[data-tool-group-toggle][aria-expanded="false"]')?.click();
  row.scrollIntoView({ block: "center" });
  row.animate([{ backgroundColor: "var(--color-hover)" }, { backgroundColor: "transparent" }], { duration: 1600 });
  return true;
}

/** What you sent, as you sent it; review comments show the line they are about as code. */
function UserText({ text }: { text: string }) {
  const comments = useMemo(() => parseReviewMessage(text), [text]);
  if (!comments) return text;
  return (
    <div data-review-comments className="space-y-3 whitespace-normal">
      <p>Review comments on your changes:</p>
      {comments.map((c, i) => (
        <div key={i} className="space-y-1.5">
          <p className="font-mono text-[12px] text-mute">{c.place}</p>
          <pre className="overflow-x-auto rounded-lg bg-bg px-3 py-2 font-mono text-[12px] text-dim">{c.excerpt}</pre>
          <p className="whitespace-pre-wrap">{c.text}</p>
        </div>
      ))}
    </div>
  );
}

/** Asks the open chat's composer to show its image picker (palette entry). */
export function requestAttachImage() {
  window.dispatchEvent(new CustomEvent("orbit-attach-image"));
}

function Transcript({ blocks, live, running, loading, wsId }: { blocks: Block[]; live: string; running: boolean; loading: boolean; wsId: string }) {
  const loadError = useApp((s) => s.transcriptErrors[wsId]);
  // A held "start after" task says what it is waiting for above; "nothing runs until you send" would contradict it.
  const waiting = useApp((s) => !!s.workspaces.find((w) => w.id === wsId)?.queuedPrompt);
  const asking = useApp((s) => hasApproval(s.approvals, wsId));
  const rewound = useApp((s) => s.rewound[wsId]);
  const toolboxRun = useWorkspaceRun(wsId);
  const level = useDetail((s) => s.level);
  const split = useApp((s) => Object.values(s.orchestrations).some((o) => o.leadWorkspaceId === wsId));
  // In "Just the answers" a search hit still has to be visible.
  const [revealed, setRevealed] = useState<string | null>(null);
  const failure = running ? null : latestFailure(blocks);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const target = useTranscriptNavigation(s => s.target);
  const [reading, setReading] = useState<TranscriptRange | null>(null);
  const comeBack = useTranscriptNavigation(s => s.reading);
  const wanted = target?.workspaceId === wsId ? target : comeBack?.workspaceId === wsId ? comeBack : null;
  const jump = useMemo(() => wanted && !loading ? historyWindow(blocks, wanted.seq) : null, [blocks, loading, wanted]);
  const range = jump ?? (reading && reading.start < blocks.length ? reading : historyWindow(blocks));
  const start = range.start;
  const end = Math.min(range.end ?? blocks.length, blocks.length);
  const atLatest = end === blocks.length;
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (anchor.current && ref.current) {
      const { row, top } = anchor.current;
      if (row.isConnected) ref.current.scrollTop += row.getBoundingClientRect().top - top;
      anchor.current = null;
    }
    if (jump && target && ref.current && scrollToSeq(ref.current, target.seq)) {
      setRevealed(jump ? blocks.slice(0, jump.end ?? blocks.length).findLast((b) => Number(b.key) <= target.seq)?.key ?? null : null);
      stick.current = false;
      setReading(jump);
      useTranscriptNavigation.setState({ target: null });
    }
    if (jump && comeBack && comeBack === wanted && ref.current) {
      const row = ref.current.querySelector(`[data-event-seq="${comeBack.seq}"]`);
      if (row) {
        stick.current = false;
        ref.current.scrollTop += row.getBoundingClientRect().top - ref.current.getBoundingClientRect().top - comeBack.top;
        setReading(jump);
      }
      useTranscriptNavigation.setState({ reading: null });
    }
  }, [jump, target, start, comeBack, wanted]);

  const earlier = () => {
    const row = ref.current?.querySelector<HTMLElement>("[data-event-seq]");
    if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
    stick.current = false;
    setReading({ start: Math.max(0, start - PAGE), end: range.end });
  };

  // Follow the stream only while the user is already at the bottom.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && atLatest && stick.current && !wanted) el.scrollTop = el.scrollHeight;
  }, [blocks, live, running, atLatest, reading, toolboxRun?.state, level, split]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    stick.current = atLatest && el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    // Freeze the start when scrolling back, so incoming messages cannot push
    // the row being read out of the mounted window.
    if (!stick.current && !reading && !jump) setReading(range);
  };

  return (
    <div ref={ref} data-transcript onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-[max(0px,calc(1rem-var(--scrollbar,0px)))] [scrollbar-gutter:stable_both-edges]">
      {/* The same edges as the message box: the scrollbar's room is kept on both sides and taken off the padding. */}
      <div className="mx-auto max-w-[760px] space-y-5 py-6">
        <SetupRow wsId={wsId} />
        {loading && loadError && (
          <div className="flex items-start gap-3 rounded-2xl bg-panel p-4">
            <p className="selectable flex-1 whitespace-pre-wrap text-[13px] text-bad">Couldn't load this conversation: {loadError}</p>
            <Button onClick={() => void useApp.getState().loadTranscript(wsId)}>Retry</Button>
          </div>
        )}
        {!loading && !waiting && !toolboxRun && blocks.length === 0 && (
          <div className="space-y-1 pt-24 text-center">
            <p className="text-[24px] font-semibold tracking-tight">What should we do?</p>
            <p className="text-[14px] text-mute">Nothing runs until you send.</p>
          </div>
        )}
        {start > 0 && <Button onClick={earlier}>Show earlier messages</Button>}
        {blocks.slice(start, end).map((b, i) => (
          <div key={b.key} data-event-seq={b.key} className="empty:hidden">
            <BlockView block={b} wsId={wsId} carriedOn={b.kind === "tools" && wentOn(blocks, start + i)} level={revealed === b.key && level === "answers" ? "steps" : level} latestFailure={failure?.key === b.key} running={running && b.kind === "tools"} />
            {rewound && b.key === String(rewound.seq) && (
              <div data-rewind-divider className="flex items-center gap-3 text-[11px] font-medium text-mute">
                <span className="h-px flex-1 bg-line" />
                <span>Rewound to turn {rewound.turn}</span>
                <span className="h-px flex-1 bg-line" />
              </div>
            )}
          </div>
        ))}
        {!atLatest && <div className="flex gap-2">
          <Button onClick={() => setReading({ start, end: end + PAGE >= blocks.length ? null : end + PAGE })}>Show newer messages</Button>
          <Button variant="outline" onClick={() => { stick.current = true; setReading(null); }}>Jump to latest</Button>
        </div>}
        {atLatest && live && (
          <div className="prose-chat streaming-caret selectable whitespace-pre-wrap text-fg">{live}</div>
        )}
        {atLatest && <OrchestrationCard wsId={wsId} />}
        {atLatest && <PlanCard wsId={wsId} running={running} />}
        {atLatest && running && !asking && <LiveCard wsId={wsId} />}
        {atLatest && !running && <ChatResult wsId={wsId} />}
      </div>
    </div>
  );
}

async function openPairNote(wsId: string, path: string, line: number) {
  const ws = useApp.getState().workspaces.find(w => w.id === wsId);
  if (!ws) return;
  await useCode.getState().openRoot(ws.path, { workspaceId: ws.id });
  await useCode.getState().openFileAt(path, { line, start: 0, end: 0 }, ws.path);
  useApp.getState().setView("code");
}

const BlockView = memo(function BlockView({ block, wsId, carriedOn, level, latestFailure, running }: { block: Block; wsId: string; carriedOn: boolean; level: Detail; latestFailure: boolean; running: boolean }) {
  const quietLine = "text-[13px] text-mute";
  // Its notice sits above the prompt box.
  if (latestFailure) return null;
  switch (block.kind) {
    case "thinking":
      return <p data-thinking className="selectable whitespace-pre-wrap border-l border-line pl-4 text-[13px] leading-relaxed text-mute">Thinking: {block.text}</p>;
    case "pairNotes":
      return <details data-pair-notes className="group text-[13px] text-mute"><summary className="flex cursor-pointer list-none items-center gap-2 hover:text-fg"><ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />Pair: {block.notes.length} {block.notes.length === 1 ? "note" : "notes"}</summary><ul className="mt-2 space-y-1 pl-5">{block.notes.map((n, i) => <li key={i}><button className="text-left hover:text-fg" onClick={() => void openPairNote(wsId, n.path, n.line)}><span className="font-mono text-[12px]">{n.path}:{n.line}</span> {n.text}</button></li>)}</ul></details>;
    case "preview":
      return <figure data-preview-image className="my-2 space-y-1"><ChatImage workspaceId={wsId} image={block.image} /><figcaption className="text-[11px] text-mute">{block.url} ({block.width}px)</figcaption></figure>;
    case "info":
      return <p className="whitespace-pre-wrap text-[12px] text-mute">{block.message}</p>;
    case "commentsAddressed":
      return <p data-comments-addressed className="text-[12px] text-mute">{commentsSummary(block.total, block.resolved, block.repliedOnly)} on #{block.prNumber}</p>;
    case "user":
      return (
        <div className="group/user flex items-start justify-end gap-1.5">
          {block.rewindSeq !== undefined && <RewindActions wsId={wsId} seq={block.rewindSeq} />}
          <div data-user-message className="selectable max-w-[80%] whitespace-pre-wrap rounded-[18px] bg-hover px-4 py-2.5 text-[14px] leading-relaxed text-fg [overflow-wrap:anywhere]">
            {block.origin === "slack" && <span data-message-origin="slack" className="mr-1.5 text-[12px] font-medium text-dim">Sent by Slack</span>}
            {block.origin === "mcp" && <span data-message-origin="mcp" className="mr-1.5 text-[11.5px] font-medium text-mute">Sent by MCP</span>}
            {block.origin === "linear" && <span data-message-origin="linear" className="mr-1.5 text-[12px] font-medium text-dim">Sent from Linear</span>}
            {block.skill && (
              <span className="mr-1.5 inline-flex items-center gap-1 rounded-[10px] border border-line-strong/60 bg-raised px-1.5 py-px align-[1px] text-[11.5px] font-medium text-dim">
                <Zap className="size-3" />{(block.skill === "orbit:checks" || block.skill === "orbit:goal" || block.skill === "orbit:orchestrator" || block.skill === "orbit:address-comments") ? "Sent by Orbit" : `/${block.skill}`}
              </span>
            )}
            {block.images && block.images.length > 0 && <ImageRow workspaceId={wsId} images={block.images} className={cn("justify-end", (block.text || block.files?.length) && "mb-2")} />}
            {block.files && block.files.length > 0 && <FileRow files={block.files} className={cn("justify-end", block.text && "mb-2")} />}
            <UserText text={block.text} />
          </div>
        </div>
      );
    case "assistant":
      return (
        <div className="group/reply relative">
          <div className="prose-chat text-fg">
            <Suspense fallback={<span className="whitespace-pre-wrap">{block.text}</span>}>
              <MarkdownText text={block.text} workspaceId={wsId} />
            </Suspense>
          </div>
          <ReadAloudButton id={`${wsId}:${block.key}`} text={block.text} className="absolute -bottom-5 left-0" />
        </div>
      );
    case "tools":
      // "Just the answers" keeps only a failure it stopped on.
      if (level === "answers" && (carriedOn || !block.calls.some((c) => c.isError))) return null;
      // At Steps the live card already says what is happening now.
      if (level !== "all" && running && block.calls.every((c) => c.output === undefined)) return null;
      return <ToolGroup key={level} calls={block.calls} wsId={wsId} carriedOn={carriedOn} everything={level === "all"} />;
    case "turnEnd":
      if (block.interrupted) return <div data-turn-end className={cn(quietLine, "flex items-center gap-1.5")}><Square className="size-2.5 fill-current" /> {block.note ?? "Interrupted"}</div>;
      if (block.error) return (
        <details data-turn-end className={quietLine}>
          <summary className="cursor-pointer truncate">Stopped: {firstLine(block.error)}</summary>
          <p className="selectable mt-1 whitespace-pre-wrap">{block.error}</p>
        </details>
      );
      // Time, tokens and cost are there when asked for: on hover, on focus, or in Everything.
      return (
        <div data-turn-end className={cn("-mb-2 !mt-1 text-[12px] tabular-nums text-mute", level !== "all" && "opacity-0 focus-within:opacity-100 hover:opacity-100 has-[[open]]:opacity-100")}>
          <details><summary className="w-fit cursor-pointer">Turn details</summary><div className="mt-1 flex gap-3">
            {block.durationMs !== null && <span>{formatDuration(block.durationMs)}</span>}
            {block.tokens !== null && <span>{formatTokens(block.tokens)} tokens</span>}
            {block.costUsd !== null && <span>{formatCost(block.costUsd)}</span>}
          </div></details>
        </div>
      );
    case "orchestration":
      if (level === "answers") return null;
      return <div data-orchestration={block.event.status} className={quietLine}>Orbit: {block.event.title ? `${block.event.title}, ` : ""}{block.event.status}{block.event.detail && `: ${block.event.detail}`}</div>;
    case "goal":
      return <div data-goal={block.event.status} className={quietLine}>Goal {block.event.status === "running" && block.event.turn === 0 ? "started" : block.event.status === "done" ? `met after ${block.event.turn} turn${block.event.turn === 1 ? "" : "s"}` : block.event.status}{block.event.reason && `: ${block.event.reason}`}</div>;
    case "checks": {
      const ev = block.event;
      const label = {
        running: "Checks running",
        passed: "Checks passed",
        failed: "Checks failed",
        timedOut: "Checks timed out",
        installFailed: "Check dependencies failed to install",
      }[ev.status];
      const line = (
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("size-1.5 rounded-full", ev.status === "passed" ? "bg-ok" : ev.status === "running" ? "bg-run" : "bg-bad")} />
          {label}{" \u00b7 "}<code className="font-mono">{ev.command}</code>
          {ev.durationMs !== null && ` \u00b7 ${formatDuration(ev.durationMs)}`}
        </span>
      );
      return (
        <div data-checks={ev.status} className={quietLine}>
          {ev.tail ? (
            <details>
              <summary className="cursor-pointer">{line}</summary>
              <pre className="selectable mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono text-dim">{ev.tail}</pre>
            </details>
          ) : line}
          {block.sentFix && <div className="mt-1">Sent to the agent (attempt {ev.attempt} of {ev.max})</div>}
        </div>
      );
    }
    case "plan":
      return (
        level !== "all" ? null : <div className={cn(quietLine, "tabular-nums")}>
          Updated plan ({block.done}/{block.total})
        </div>
      );
    case "handoffBrief":
      return (
        <details className="selectable text-[13px] text-dim">
          <summary className="cursor-pointer text-mute">Hand-off brief{block.fallback ? " (generation failed; original task and files only)" : ""}</summary>
          <Suspense fallback={<div>{block.text}</div>}><MarkdownText text={block.text} workspaceId={wsId} /></Suspense>
        </details>
      );
    case "sessionReset":
      return <div className={quietLine}>New session, context cleared</div>;
    case "error":
      return (
        <div className="selectable flex items-start gap-2 whitespace-pre-wrap text-[13px] text-dim">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-bad" />
          {block.message}
        </div>
      );
  }
});

/** The agent's own plan, pinned above the transcript while the turn or session has one. */
function PlanCard({ wsId, running }: { wsId: string; running: boolean }) {
  const plan = useApp((s) => s.plans[wsId]);
  const key = `orbit.planCollapsed.${wsId}`;
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(key) !== "0"; } catch { return true; }
  });
  useEffect(() => {
    useApp.getState().ensurePlan(wsId);
  }, [wsId, running]);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem(key) !== "0"); } catch { setCollapsed(true); }
  }, [wsId, key]);
  if (!plan || plan.items.length === 0) return null;
  const done = plan.items.filter((i) => i.status === "done").length;
  const toggle = () => {
    setCollapsed(!collapsed);
    try { localStorage.setItem(key, collapsed ? "0" : "1"); } catch { useApp.getState().setError("Couldn’t remember the plan layout. Check local storage before closing Orbit."); }
  };
  return (
    <div data-testid="plan-card">
      <button onClick={toggle} aria-expanded={!collapsed} className="flex items-center gap-1.5 text-[13px] tabular-nums text-mute hover:text-fg">
        <ChevronRight className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")} />
        <span>Plan · {done}/{plan.items.length}</span>
      </button>
      {!collapsed && (
        <ul className="mt-2 flex max-h-48 flex-col gap-1 overflow-y-auto pl-5">
          {plan.items.map((item, i) => (
            <li key={i} className="flex items-start gap-2 text-[13px] leading-5">
              <span className="mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
                {item.status === "done" ? <Check className="size-3.5 text-ok" />
                  : item.status === "inProgress" && running ? <WorkingMark />
                  : <span className="size-2 rounded-full border-[1.5px] border-line-strong" />}
              </span>
              <span className={cn("min-w-0", item.status === "done" ? "text-mute line-through" : item.status === "inProgress" ? "text-fg" : "text-dim")}>{item.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Hover actions on one of your messages: restore code and conversation to just before it, or branch from there. */
function RewindActions({ wsId, seq }: { wsId: string; seq: number }) {
  const busy = useApp((s) => s.workspaces.find((w) => w.id === wsId)?.status === "running");
  const btn = "grid size-6 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40";
  return (
    <div className="mt-2 flex gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/user:opacity-100">
      <button type="button" data-rewind-here title={busy ? "Stop the agent to rewind" : "Rewind to here"} aria-label="Rewind to here" disabled={busy} className={btn} onClick={() => void useApp.getState().rewindTo(wsId, seq)}>
        <History className="size-3.5" />
      </button>
      <button type="button" data-branch-here title="Branch from here" aria-label="Branch from here" className={btn} onClick={() => void useApp.getState().branchFromTurn(wsId, seq)}>
        <GitBranch className="size-3.5" />
      </button>
    </div>
  );
}

/** A failure the agent worked past stays one quiet word; one that stopped it shows its last lines. */
function ToolGroup({ calls, wsId, carriedOn, everything }: { calls: ToolCallView[]; wsId: string; carriedOn: boolean; everything: boolean }) {
  const [open, setOpen] = useState(everything);
  const failed = calls.filter((c) => c.isError).length;
  const images = calls.flatMap((c) => c.images ?? []);
  return (
    <div className="text-[13px]">
      <button data-tool-group-toggle aria-expanded={open} onClick={() => setOpen((o) => !o)} className="group flex max-w-full items-center gap-2 text-mute hover:text-fg">
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="min-w-0 truncate">
          {calls.every((c) => c.output === undefined) ? "In progress" : describeTools(calls)}
        </span>
        {failed > 0 && <span className={cn("shrink-0", !carriedOn && "text-bad")}>· {failed} failed</span>}
      </button>
      {!open && !carriedOn && calls.filter((c) => c.isError).map((c) => (
        <div key={c.id} data-tool-failure className="selectable mt-1.5 line-clamp-4 whitespace-pre-wrap border-l border-line pl-4 font-mono text-[12px] text-dim [overflow-wrap:anywhere]">
          {c.name} failed{"\n"}{failureTail(c.output || toolSummary(c.name, c.input))}
        </div>
      ))}
      {!open && images.length > 0 && <ImageRow workspaceId={wsId} images={images} className="mt-2 pl-5" />}
      {open && (
        <ul className="mt-2 space-y-px border-l border-line pl-3">
          {calls.map((c) => (
            <ToolRow key={c.id} call={c} wsId={wsId} everything={everything} />
          ))}
        </ul>
      )}
    </div>
  );
}

function toolIcon(name: string) {
  if (name === "Bash") return SquareTerminal;
  if (name === "Read") return FileText;
  if (name === "ViewImage") return ImageIcon;
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) return FilePen;
  if (name === "Grep" || name === "Glob") return Search;
  if (name.startsWith("Web")) return Globe;
  return Wrench;
}

function ToolRow({ call, wsId, everything }: { call: ToolCallView; wsId: string; everything: boolean }) {
  const [open, setOpen] = useState(everything);
  const Icon = toolIcon(call.name);
  const summary = toolSummary(call.name, call.input);
  const pending = call.output === undefined;
  return (
    <li>
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-hover"
      >
        <Icon className="size-3.5 shrink-0 text-mute" />
        <span className="shrink-0 font-medium text-dim">{call.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-mute">{summary}</span>
        {pending ? (
          <WorkingMark />
        ) : call.isError ? (
          <X className="size-3 shrink-0 text-bad" />
        ) : (
          <Check className="size-3 shrink-0 text-ok/70" />
        )}
      </button>
      {open && call.images && call.images.length > 0 && <ImageRow workspaceId={wsId} images={call.images} className="mb-1.5 ml-6 mt-1" />}
      {open && (call.output || !call.images?.length) && (
        <pre className="selectable mb-1.5 ml-6 mt-1 max-h-72 overflow-auto rounded-lg bg-panel p-2.5 font-mono text-[12px] leading-relaxed text-dim">
          {call.output || JSON.stringify(call.input, null, 2)}
        </pre>
      )}
    </li>
  );
}
