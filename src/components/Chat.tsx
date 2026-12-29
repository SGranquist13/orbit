import { actionFailure, afterSuccess, errorDetail, recoveryHint } from "../lib/actionErrors";
import { isAuthFailure } from "../lib/signin";
import { SignInNotice } from "./SignIn";
import { usePrReview } from "../stores/prReview";
import { usePreview } from "../stores/preview";
import { useStacks } from "../stores/stacks";
import { archiveWithWorktree } from "../lib/archive";
import { confirmAction } from "../lib/confirm";
import { asksQuestion, fixChecksPrompt, hasApproval } from "../lib/attention";
import { modelsFor, modelLabelFor } from "../lib/settings";
import { Menu, Popover } from "./ui";
import { shareRun } from "./ShareRun";
import { historyWindow, PAGE, type TranscriptRange } from "../lib/transcriptWindow";
import { useTranscriptNavigation } from "../stores/transcriptNavigation";
import { OrchestrationCard } from "./OrchestrationCard";
import { ChatResult, RunBar, useWorkspaceRun } from "./toolbox/ChatCard";
import { isToolboxCommand } from "../lib/toolbox/slash";
import { runToolboxCommand, type Handled } from "../lib/toolbox/actions";
import { confirmTakeover } from "../stores/toolbox";
import { PendingApprovals } from "./ApprovalCard";
import { GoalCard, GoalFields, goalChecks } from "./Goal";
import { goalApi } from "../lib/ipc";
import { fill as fillTemplate, rankTemplates } from "../lib/templates";
import { useMemory } from "../stores/memory";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { openLink } from "../lib/openExternal";
import {
  ArrowUp,
  Eye,
  Code2,
  CalendarClock,
  Clock,
  Check,
  ChevronRight,
  CircleAlert,
  CircleDot,
  FilePen,
  FileText,
  ImagePlus,
  Image as ImageIcon,
  Folder,
  GitBranch,
  History,
  Globe,
  LoaderCircle,
  Lock,
  PenLine,
  MoreHorizontal,
  Plus,
  Rocket,
  Search,
  Shrink,
  Sparkles,
  Square,
  SquareArrowOutUpRight,
  ChevronDown,
  SquareTerminal,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { Suspense, lazy, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const MarkdownText = lazy(() => import("./MarkdownText"));
import { defaultSchedule, describeShort, textToAction } from "../lib/routines";
import { MAX_FILE_BYTES, formatSize, isImageFile, prepareImage, toDataUrl } from "../lib/images";
import { ChatImage, FileChip, FileRow, ImageRow } from "./ChatImage";
import { activeProfile, api, workspacePackItems, type Attachment, type EditorInfo, type FileRef, type ImageRef, type Schedule, type PrStatus, type Related, type Skill, type Workspace } from "../lib/ipc";
import { describeTools, fold, formatCost, formatDuration, formatTokens, toolSummary, type Block, type ToolCallView } from "../lib/transcript";
import { editorLabel } from "../lib/openEditor";
import { useCode } from "../stores/code";
import { REMOTE_NOTE, TargetBadge } from "./TargetBadge";
import { useApp } from "../stores/app";
import { ContextMeter } from "./ContextMeter";
import { LimitsBadge } from "./LimitsBadge";
import { discardReview, sendReview, useReviewComments } from "../stores/review";
import { SchedulePreview, WhenControl } from "./ScheduleControls";
import { RunButton, SetupRow } from "./WorktreeScripts";
import { HandsFreeBar } from "./voice/HandsFreeBar";
import { HandsFreeButton, MicButton, VoiceNotice } from "./voice/MicButton";
import { ReadAloudButton } from "./voice/ReadAloudButton";
import { insertAtCursor } from "../lib/voice";
import { clearSentDraft, readDraft, writeDraft } from "../lib/drafts";
import { commentsSummary } from "../lib/comments";
import { waitingLabel } from "../lib/forecast";
import { cancelWaiting } from "../lib/waiting";
import { useVoice, type VoiceTextDetail } from "../stores/voice";
import { AgentIcon, Button, agentLabel, cn } from "./ui";

export function Chat({ ws }: { ws: Workspace }) {
  const keyLabel = useKeybindingLabels();
  const proposals = useMemory((s) => s.proposals);
  const [overflow, setOverflow] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const pending = proposals.filter((p) => p.workspaceId === ws.id);
  const showMemory = pending.some((p) => !dismissed.includes(p.id));
  const events = useApp((s) => s.transcripts[ws.id]);
  const live = useApp((s) => s.live[ws.id] ?? "");
  const blocks = useMemo(() => fold(events ?? []), [events]);
  const running = ws.status === "running";
  const repoName = useApp(s => s.repos.find(r => r.id === ws.repoId)?.name);
  const summary = useApp(s => s.summaries[ws.id]);
  const pendingApproval = useApp(s => hasApproval(s.approvals,ws.id));
  const failed = useApp(s => s.prs[ws.id]?.checks.failed ?? 0);
  const shipOpen = useApp(s => s.shipOpen);
  const question = !running && asksQuestion(summary?.lastAssistantText ?? null);
  const status = pendingApproval ? "Needs approval" : running ? "Working" : failed ? failed + (failed === 1 ? " check failing" : " checks failing") :
    ws.checksFailed ? "Checks failed" : ws.status === "error" ? "Failed" : question ? "Needs you" : ws.status === "done" ? "Finished" : "Idle";
  const review = () => {
    useApp.getState().setView("review");
    void usePrReview.getState().open({kind:"local",workspaceId:ws.id});
  };
  const hasStack = useStacks(s => !!s.stacks[ws.id]);
  const focusMode = useApp((s) => s.focusMode);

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
      <header data-running={running || undefined} className="@container relative flex h-12 shrink-0 items-center gap-2 px-4" data-tauri-drag-region>
        <h1 title={ws.name} className="min-w-12 truncate text-[15px] font-semibold @max-[460px]:text-[13px]">{ws.name}</h1>
        <span className={cn("mr-auto shrink-0 text-[12px] @max-[520px]:hidden",running ? "text-run" : failed || ws.checksFailed || ws.status === "error" ? "text-bad" : "text-dim")}>{status}</span>
        {focusMode ? <Button onClick={() => useApp.getState().setFocusMode(false)}>Exit focus</Button> :
          <div className="flex shrink-0 items-center gap-1">
            {shipOpen && <Button className="@max-[500px]:hidden" onClick={() => useApp.getState().setShipOpen(false)}>Chat</Button>}
            <Button onClick={review} title="Review changes"><span className="@max-[650px]:hidden">Review</span> Changes</Button>
            <Button title={ws.targetId ? REMOTE_NOTE : "Open in Code "+keyLabel("views.code")} disabled={!!ws.targetId}
              onClick={() => void useCode.getState().openRoot(ws.path,{workspaceId:ws.id}).then(()=>useApp.getState().setView("code")).catch(e=>useApp.getState().setError(String(e)))}>
              <Code2 className="size-3.5 @max-[460px]:hidden" />Code
            </Button>
            <ShipButton ws={ws} />
          </div>}
        <div className="relative shrink-0">
          <Button aria-label="Workspace actions" title="Workspace actions" aria-expanded={overflow} onClick={() => setOverflow(!overflow)} className="px-1.5"><MoreHorizontal className="size-4" /></Button>
          {overflow && <>
            <div className="fixed inset-0 z-20" onMouseDown={() => setOverflow(false)} />
            <Popover onDismiss={() => setOverflow(false)} className="absolute right-0 top-full z-30 mt-1 grid w-64 gap-1 p-2">
              <div className="truncate px-2 text-[12px] text-dim" title={`${repoName} / ${ws.branch}`}>{repoName} / {ws.branch}</div>
        <TargetBadge targetId={ws.targetId} />
        {ws.issueNumber != null && (
          <button
            onClick={() =>
              api
                .issueUrl(ws.id)
                .then(openLink)
                .catch((e) => useApp.getState().setError(String(e)))
            }
            title="Open the linked issue on GitHub"
            className="relative flex shrink-0 items-center gap-1 rounded-[3px] border border-line px-1.5 py-px text-[10.5px] font-medium tabular-nums text-mute hover:text-fg"
          >
            <CircleDot className="size-3" strokeWidth={2.5} />#{ws.issueNumber}
          </button>
        )}
        {ws.linearIssue && (
          <button
            data-linear-chip={ws.linearIssue}
            onClick={() =>
              api
                .linearIssueUrl(ws.id)
                .then(openLink)
                .catch((e) => useApp.getState().setError(String(e)))
            }
            title="Open the linked issue in Linear"
            className="relative flex shrink-0 items-center gap-1 rounded-[3px] border border-line px-1.5 py-px text-[10.5px] font-medium tabular-nums text-mute hover:text-fg"
          >
            <CircleDot className="size-3" strokeWidth={2.5} />
            {ws.linearIssue}
          </button>
        )}
              <AttachmentBar ws={ws} />
              {!ws.targetId && <EditorButton ws={ws} />}
              {!ws.targetId && <RunButton ws={ws} />}
              <Button disabled={!!ws.targetId} onClick={() => {setOverflow(false); usePreview.getState().setTab(ws.id,true);useApp.getState().setShipOpen(true);}}>Preview</Button>
              <span onClick={() => setOverflow(false)}><SimplifyButton ws={ws} /></span>
              <Button onClick={() => {setOverflow(false);useApp.getState().setShipOpen(true);if(!hasStack) void useStacks.getState().plan(ws.id);}}>{hasStack ? "Open stack" : "Split into stack"}</Button>
              <Button onClick={() => {setOverflow(false);shareRun(ws.id);}}>Share run as HTML…</Button>
              <Button className="text-bad" disabled={running} onClick={async () => {
                setOverflow(false);
                try {
                  if (await confirmAction(`Archive "${ws.name}" and remove its worktree? The branch is kept.`,"Archive") &&
                    await archiveWithWorktree(ws.id,ws.name)) useApp.getState().removeWorkspace(ws.id);
                } catch(e) { useApp.getState().setError(String(e)); }
              }}>Archive…</Button>
            </Popover>
          </>}
        </div>
      </header>
      <div className="border-t-[1.5px] border-line" />
      <RelatedPopover ws={ws} />
      <WaitingBanner ws={ws} />

      <OrchestrationCard wsId={ws.id} />
      <GoalCard wsId={ws.id} />
      <RunBar wsId={ws.id} />
      <PlanCard wsId={ws.id} running={running} />
      <Transcript blocks={blocks} live={live} running={running} loading={!events} wsId={ws.id} />
      {showMemory && <div className="flex items-center gap-2 border-t-[1.5px] border-line px-6 py-2 text-[12px] text-mute">
        <span>{pending.length} memory {pending.length === 1 ? "suggestion" : "suggestions"}</span>
        <button className="text-dim underline hover:text-fg" onClick={() => { useMemory.getState().selectScope(ws.repoId); useApp.getState().setView("memory"); }}>Review</button>
        <button className="ml-auto hover:text-fg" aria-label="Dismiss memory suggestions" onClick={() => setDismissed(pending.map((p) => p.id))}>Dismiss</button>
      </div>}
      {question && <div className="mx-auto flex w-full max-w-[760px] items-center justify-between px-4 py-2 text-[13px]"><span>Waiting for your answer</span><Button variant="outline" onClick={() => document.querySelector<HTMLTextAreaElement>("[data-composer-input]")?.focus()}>Reply</Button></div>}
      {!running && !question && !pendingApproval && (failed > 0 || !!ws.checksFailed) && blocks.some(b => b.kind === "turnEnd") && (
        <div className="mx-auto flex w-full max-w-[760px] flex-wrap gap-2 px-4 py-1">
            <Button variant="outline" onClick={() => {
              const field = document.querySelector<HTMLTextAreaElement>("[data-composer-input]");
              if (!field) return;
              const prompt = ws.checksFailed ? fixChecksPrompt(ws) : "Investigate the failing PR checks and fix them.";
              const text = field.value ? field.value + "\n\n" + prompt : prompt;
              window.dispatchEvent(new CustomEvent("orbit-set-draft", { detail: { workspaceId: ws.id, text } }));
              field.focus();
            }}>Fix checks</Button>
        </div>
      )}
      <PendingApprovals workspaceId={ws.id} />
      <Composer ws={ws} running={running} />
    </div>
  );
}

/** Native folder picker, then attaches the folder to the workspace. */
export function pickAttachFolder(workspaceId: string) {
  return useApp.getState().pickAttachFolder(workspaceId);
}

const chipBase = "flex h-5 shrink-0 items-center gap-1 rounded-[3px] border border-line px-1.5 text-[10.5px] font-medium text-mute";

/** Attached folders as quiet chips after the branch pill; overflow scrolls sideways instead of wrapping the header. */
/** "Waiting for X to merge": the task is queued until the dependency is met. */
function WaitingBanner({ ws }: { ws: Workspace }) {
  const target = useApp((s) => s.workspaces.find((w) => w.id === ws.afterWorkspaceId));
  const label = waitingLabel(ws, () => target?.name);
  if (!label) return null;
  return (
    <div data-testid="waiting-banner" className="flex items-center gap-3 border-b border-line bg-panel px-6 py-2 text-[12px] text-dim">
      <Clock className="size-3.5 shrink-0 text-mute" />
      <span className="shrink-0 font-medium">{label}</span>
      <span className="min-w-0 flex-1 truncate text-mute" title={ws.queuedPrompt ?? ""}>{ws.queuedPrompt}</span>
      <Button onClick={() => void cancelWaiting(ws.id).catch((e) => useApp.getState().setError(String(e)))}>Cancel and edit</Button>
    </div>
  );
}

function AttachmentBar({ ws }: { ws: Workspace }) {
  const attachments = useApp((s) => s.attachments[ws.id]) ?? [];
  const suggestions = useApp((s) => s.related[ws.id]) ?? [];
  return (
    <div className="relative flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
      {attachments.map((a) => (
        <AttachmentChip key={a.id} ws={ws} a={a} />
      ))}
      <button
        onClick={() => void pickAttachFolder(ws.id)}
        title="Attach another project folder so the agent can read it"
        className="flex h-5 shrink-0 items-center gap-1 rounded-[3px] px-1.5 text-[10.5px] font-medium text-mute hover:bg-hover hover:text-fg"
      >
        <Plus className="size-3" strokeWidth={2.5} /> Attach
      </button>
      {suggestions.length > 0 && (
        <button
          onClick={() => useApp.getState().setRelatedOpen(!useApp.getState().relatedOpen)}
          title="Projects that use, or are used by, this repository"
          className="flex h-5 shrink-0 items-center gap-1 rounded-[3px] px-1.5 text-[10.5px] font-medium text-mute hover:bg-hover hover:text-fg"
        >
          <Sparkles className="size-3" /> {suggestions.length} related
        </button>
      )}
    </div>
  );
}

function AttachmentChip({ ws, a }: { ws: Workspace; a: Attachment }) {
  const tip = a.editable && a.worktreePath ? `${a.path}\nEditable worktree: ${a.worktreePath}\nBranch: ${a.branch}` : `${a.path}\nRead-only`;
  const Icon = a.editable ? PenLine : Lock;
  return (
    <span className={chipBase} title={tip}>
      <button onClick={() => useApp.getState().setRelatedOpen(true)} className="flex items-center gap-1 hover:text-fg">
        <Folder className="size-3" strokeWidth={2.5} />
        {a.name}
      </button>
      <button
        onClick={() => void useApp.getState().setAttachmentEditable(ws.id, a.id, !a.editable)}
        title={a.editable ? "Editable: click to make read-only (keeps its worktree)" : "Read-only: click to let the agent edit it in a separate worktree"}
        className={cn("grid size-4 place-items-center rounded-[3px] hover:bg-hover", a.editable ? "text-fg" : "text-mute")}
      >
        <Icon className="size-3" />
      </button>
      <button
        onClick={() => void useApp.getState().detachFolder(ws.id, a.id)}
        title="Detach folder"
        className="grid size-4 place-items-center rounded-[3px] hover:bg-hover hover:text-fg"
      >
        <X className="size-3" />
      </button>
    </span>
  );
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
      <Popover onDismiss={() => close()} className="absolute left-6 top-[52px] z-30 w-[420px] max-w-[calc(100%-3rem)] rounded-[6px] border-[1.5px] border-line-strong bg-raised p-1.5 shadow-hard">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <span className="label flex-1 text-mute">Related projects</span>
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
            <li key={r.path} className="flex items-center gap-3 rounded-[3px] px-2 py-1.5 hover:bg-hover">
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
            <div className="dither-rule my-1.5 bg-line-strong" />
            <div className="label px-2 py-1 text-mute">Always attach for {repoName}</div>
            <ul>
              {attachments.map((a) => {
                const on = defaults.includes(a.path);
                return (
                  <li key={a.id}>
                    <button
                      onClick={() => void store.setRelatedDefault(ws.repoId, a.path, !on)}
                      title={a.path}
                      className="flex w-full items-center gap-2 rounded-[3px] px-2 py-1.5 text-left hover:bg-hover"
                    >
                      <span className={cn("grid size-3.5 shrink-0 place-items-center rounded-[3px] border-[1.5px] border-line-strong", on && "bg-accent text-accent-fg")}>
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

/** Header toggle for the Simplify panel; a quiet dither sweep while the pass is working. */
function SimplifyButton({ ws }: { ws: Workspace }) {
  const open = useApp((s) => s.simplifyOpen);
  const phase = useApp((s) => s.simplify[ws.id]?.phase);
  const working = phase === "finding" || phase === "applying";
  return (
    <Button
      onClick={() => useApp.getState().setSimplifyOpen(!open)}
      title="Find and apply simplifications in this workspace's changes"
      className={cn("relative shrink-0 overflow-hidden", open && "bg-raised text-fg")}
    >
      {working && <span className="dither-sweep bg-run opacity-[0.14]" />}
      <Shrink className="size-3.5" /> <span>Simplify</span>
    </Button>
  );
}

/** Header toggle for the Ship panel, with a quiet hint of what is in it (PR + checks, or changed files). */
function ShipButton({ ws }: { ws: Workspace }) {
  const keyLabel = useKeybindingLabels();
  const open = useApp((s) => s.shipOpen);
  const pr = useApp((s) => s.prs[ws.id]);
  const fileCount = useApp((s) => s.changes[ws.id]?.length ?? 0);
  return (
    <Button
      variant={fileCount || pr ? "outline" : "ghost"}
      onClick={() => {usePreview.getState().setTab(ws.id,false);useApp.getState().setShipOpen(!open);}}
      title={"Toggle Ship panel" + (keyLabel("workbench.toggleShip") ? ` (${keyLabel("workbench.toggleShip")})` : "")}
      className={cn("relative shrink-0",open && "ring-1 ring-dim")}
    >
      <Rocket className="size-3.5" /> Ship
      {pr ? (
        <PrHint pr={pr} />
      ) : (
        fileCount > 0 && (
          <span className="tabular-nums @max-[700px]:hidden">
            {fileCount} {fileCount === 1 ? "file" : "files"}
          </span>
        )
      )}
    </Button>
  );
}

function PrHint({ pr }: { pr: PrStatus }) {
  const { passed, failed, pending } = pr.checks;
  const merged = pr.state === "MERGED";
  const dot = failed > 0 ? "bg-bad" : pending > 0 ? "bg-run" : passed > 0 ? "bg-ok" : null;
  return (
    <span className="flex items-center gap-1.5 @max-[660px]:hidden">
      <span className="tabular-nums">#{pr.number}</span>
      {dot && !merged && <span className={cn("size-1.5", dot)} />}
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

/** Asks the open chat's composer to show its image picker (palette entry). */
export function requestAttachImage() {
  window.dispatchEvent(new CustomEvent("orbit-attach-image"));
}

function Transcript({ blocks, live, running, loading, wsId }: { blocks: Block[]; live: string; running: boolean; loading: boolean; wsId: string }) {
  const loadError = useApp((s) => s.transcriptErrors[wsId]);
  // A held "start after" task says what it is waiting for above; "nothing runs until you send" would contradict it.
  const waiting = useApp((s) => !!s.workspaces.find((w) => w.id === wsId)?.queuedPrompt);
  const rewound = useApp((s) => s.rewound[wsId]);
  const toolboxRun = useWorkspaceRun(wsId);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const target = useTranscriptNavigation(s => s.target);
  const [reading, setReading] = useState<TranscriptRange | null>(null);
  const jump = useMemo(() => target?.workspaceId === wsId && !loading
    ? historyWindow(blocks, target.seq) : null, [blocks, loading, target, wsId]);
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
      stick.current = false;
      setReading(jump);
      useTranscriptNavigation.setState({ target: null });
    }
  }, [jump, target, start]);

  const earlier = () => {
    const row = ref.current?.querySelector<HTMLElement>("[data-event-seq]");
    if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
    stick.current = false;
    setReading({ start: Math.max(0, start - PAGE), end: range.end });
  };

  // Follow the stream only while the user is already at the bottom.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && atLatest && stick.current && target?.workspaceId !== wsId) el.scrollTop = el.scrollHeight;
  }, [blocks, live, running, atLatest, reading, toolboxRun?.state]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    stick.current = atLatest && el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    // Freeze the start when scrolling back, so incoming messages cannot push
    // the row being read out of the mounted window.
    if (!stick.current && !reading && !jump) setReading(range);
  };

  const started = useApp(s => s.transcripts[wsId]?.findLast(e => e.event.type === "userMessage")?.ts);
  const latest = blocks.at(-1);

  return (
    <div ref={ref} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[792px] space-y-5 px-4 py-8">
        <SetupRow wsId={wsId} />
        {loading && loadError && (
          <div className="flex items-start gap-3 rounded-[4px] border-[1.5px] border-bad px-3.5 py-2.5">
            <p className="selectable flex-1 whitespace-pre-wrap text-[12px] font-medium text-bad">Couldn't load this conversation: {loadError}</p>
            <Button onClick={() => void useApp.getState().loadTranscript(wsId)}>Retry</Button>
          </div>
        )}
        {!loading && !waiting && !toolboxRun && blocks.length === 0 && (
          <div className="space-y-1 pt-24 text-center">
            <p className="label text-mute">Give the agent a task to get started</p>
            <p className="text-[12px] text-mute">Attach folders or switch profile first if you need to; nothing runs until you send.</p>
          </div>
        )}
        {start > 0 && <Button onClick={earlier}>Show earlier messages</Button>}
        {blocks.slice(start, end).map((b) => (
          <div key={b.key} data-event-seq={b.key}>
            <BlockView block={b} wsId={wsId} />
            {b === latest && <ChatSignIn block={b} wsId={wsId} />}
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
        {atLatest && !running && <ChatResult wsId={wsId} />}
        {atLatest && running && <Activity started={started} step={live ? "Writing a reply" : latest?.kind === "tools" ? latest.calls.at(-1)?.name ?? "Working" : "Thinking"} />}
      </div>
    </div>
  );
}

function Activity({started,step}:{started?:number;step:string}) {
  const [now,setNow] = useState(Date.now);
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()),1000);return () => clearInterval(id); },[]);
  return <div className="flex items-center gap-2 text-[12px] text-dim">
    <span className="dither-march h-2 w-8 bg-run"/>{step}
    {started && <span className="tabular-nums">{formatDuration(Math.max(0,now-started))}</span>}
  </div>;
}

async function openPairNote(wsId: string, path: string, line: number) {
  const ws = useApp.getState().workspaces.find(w => w.id === wsId);
  if (!ws) return;
  await useCode.getState().openRoot(ws.path, { workspaceId: ws.id });
  await useCode.getState().openFileAt(path, { line, start: 0, end: 0 }, ws.path);
  useApp.getState().setView("code");
}

function PairChip({ ws }: { ws: Workspace }) {
  const settings = useApp(s => s.settings);
  const on = settings?.pairWorkspaces[ws.id] ?? settings?.pairDefault ?? false;
  return <button data-pair-toggle aria-pressed={on} title="Toggle pair mode" onClick={() => void api.setPair(ws.id, !on).then(settings => useApp.setState({ settings })).catch(e => useApp.getState().setError(String(e)))} className={`inline-flex items-center gap-1.5 rounded-[4px] px-1.5 py-1 text-[12px] hover:bg-hover ${on ? "text-fg" : "text-mute"}`}><Eye className="size-3.5" />Pair{on && <span className="size-1.5 rounded-full bg-info" />}</button>;
}

/** Under the latest turn when it failed for want of a sign-in. A remote target signs in on its own. */
function ChatSignIn({ block, wsId }: { block: Block; wsId: string }) {
  const ws = useApp((s) => s.workspaces.find((w) => w.id === wsId));
  const failed = block.kind === "turnEnd" && !!block.error && isAuthFailure(block.error);
  if (!failed || !ws || ws.targetId || ws.model?.startsWith("local:")) return null;
  return <div className="mt-2"><SignInNotice agent={ws.agent} /></div>;
}

const BlockView = memo(function BlockView({ block, wsId }: { block: Block; wsId: string }) {
  switch (block.kind) {
    case "pairNotes":
      return <details data-pair-notes className="my-1 text-[12px] text-mute"><summary className="cursor-pointer">Pair: {block.notes.length} notes</summary><ul className="mt-1 space-y-1">{block.notes.map((n, i) => <li key={i}><button className="text-left hover:text-fg" onClick={() => void openPairNote(wsId, n.path, n.line)}><span className="font-mono">{n.path}:{n.line}</span> {n.text}</button></li>)}</ul></details>;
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
          <div data-user-message className="selectable max-w-[80%] whitespace-pre-wrap rounded-[16px] rounded-br-[5px] border border-line bg-hover px-4 py-2.5 text-[14px] leading-relaxed text-fg">
            {block.origin === "slack" && <span data-message-origin="slack" className="mr-1.5 text-[12px] font-medium text-dim">Sent by Slack</span>}
            {block.origin === "mcp" && <span data-message-origin="mcp" className="mr-1.5 text-[11.5px] font-medium text-mute">Sent by MCP</span>}
            {block.skill && (
              <span className="mr-1.5 inline-flex items-center gap-1 rounded-[6px] border border-line-strong/60 bg-raised px-1.5 py-px align-[1px] text-[11.5px] font-medium text-dim">
                <Zap className="size-3" />{(block.skill === "orbit:checks" || block.skill === "orbit:goal" || block.skill === "orbit:orchestrator" || block.skill === "orbit:address-comments") ? "Sent by Orbit" : `/${block.skill}`}
              </span>
            )}
            {block.images && block.images.length > 0 && <ImageRow workspaceId={wsId} images={block.images} className={cn("justify-end", (block.text || block.files?.length) && "mb-2")} />}
            {block.files && block.files.length > 0 && <FileRow files={block.files} className={cn("justify-end", block.text && "mb-2")} />}
            {block.text}
          </div>
        </div>
      );
    case "assistant":
      return (
        <div className={cn("group/reply relative", asksQuestion(block.text) && "rounded-md border-l-2 border-warn bg-panel p-3")}>
          <div className="prose-chat text-fg">
            <Suspense fallback={<span className="whitespace-pre-wrap">{block.text}</span>}>
              <MarkdownText text={block.text} workspaceId={wsId} />
            </Suspense>
          </div>
          <ReadAloudButton id={`${wsId}:${block.key}`} text={block.text} className="absolute -bottom-5 left-0" />
        </div>
      );
    case "tools":
      return <ToolGroup calls={block.calls} wsId={wsId} />;
    case "turnEnd":
      return (
        <div data-turn-end className="flex items-center gap-3 text-[11px] font-medium tabular-nums text-mute">
          {block.interrupted ? (
            <span className="flex items-center gap-1.5 text-mute">
              <Square className="size-2.5 fill-current" /> {block.note ?? "Interrupted"}
            </span>
          ) : block.error ? (
            <span role="alert" className="selectable flex flex-1 items-start gap-2 rounded-md border-l-2 border-bad bg-panel p-3 text-[13px] text-bad">
              <CircleAlert className="mt-px size-3.5 shrink-0" />
              <span className="whitespace-pre-wrap">{block.error}</span>
            </span>
          ) : (
            <>
              <details><summary className="cursor-pointer text-[12px]">Turn details</summary><div className="flex gap-3">
              {block.durationMs !== null && <span>{formatDuration(block.durationMs)}</span>}
              {block.tokens !== null && <span>{formatTokens(block.tokens)} tok</span>}
              {block.costUsd !== null && <span>{formatCost(block.costUsd)}</span>}
              </div></details>
            </>
          )}
          <span className="h-px flex-1 bg-line" />
        </div>
      );
    case "orchestration":
      return <div data-orchestration={block.event.status} className="flex items-center gap-2 text-[11px] text-mute"><span className="h-px flex-1 bg-line" />Orbit: {block.event.title ? `${block.event.title} - ` : ""}{block.event.status}{block.event.detail && `: ${block.event.detail}`}<span className="h-px flex-1 bg-line" /></div>;
    case "goal":
      return <div data-goal={block.event.status} className="flex items-center gap-2 text-[11px] text-mute"><span className="h-px flex-1 bg-line" />Goal {block.event.status === "running" && block.event.turn === 0 ? "started" : block.event.status === "done" ? `met after ${block.event.turn} turn${block.event.turn === 1 ? "" : "s"}` : block.event.status}{block.event.reason && `: ${block.event.reason}`}<span className="h-px flex-1 bg-line" /></div>;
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
        <div data-checks={ev.status} className={ev.status === "passed" || ev.status === "running" ? "text-[12px] text-dim" : "rounded-md border-l-2 border-bad bg-panel p-3 text-[13px] text-bad"}>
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
        <div className="text-[11px] font-medium tabular-nums text-mute">
          Updated plan ({block.done}/{block.total})
        </div>
      );
    case "handoffBrief":
      return (
        <details className="selectable rounded-[4px] border-[1.5px] border-line px-3 py-2 text-[12px] text-dim">
          <summary className="cursor-pointer text-mute">Hand-off brief{block.fallback ? " (generation failed; original task and files only)" : ""}</summary>
          <Suspense fallback={<div>{block.text}</div>}><MarkdownText text={block.text} workspaceId={wsId} /></Suspense>
        </details>
      );
    case "sessionReset":
      return (
        <div className="flex items-center gap-3 text-[11px] font-medium text-mute">
          <span className="h-px flex-1 bg-line" />
          <span>New session, context cleared</span>
          <span className="h-px flex-1 bg-line" />
        </div>
      );
    case "error":
      return (
        <div className="selectable flex items-start gap-2 whitespace-pre-wrap rounded-[4px] border-[1.5px] border-bad bg-bad/10 px-3 py-2 text-[11.5px] font-medium text-bad">
          <CircleAlert className="mt-px size-3.5 shrink-0" />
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
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
  });
  useEffect(() => {
    useApp.getState().ensurePlan(wsId);
  }, [wsId, running]);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem(key) === "1"); } catch { setCollapsed(false); }
  }, [wsId, key]);
  if (!plan || plan.items.length === 0) return null;
  const done = plan.items.filter((i) => i.status === "done").length;
  const toggle = () => {
    setCollapsed(!collapsed);
    try { localStorage.setItem(key, collapsed ? "0" : "1"); } catch { useApp.getState().setError("Couldn’t remember the plan layout. Check local storage before closing Orbit."); }
  };
  return (
    <div data-testid="plan-card" className="shrink-0 border-b-[1.5px] border-line bg-panel px-6 py-2">
      <button onClick={toggle} aria-expanded={!collapsed} className="flex w-full items-center gap-1.5 text-[11px] font-medium tabular-nums text-mute hover:text-fg">
        <ChevronRight className={cn("size-3 transition-transform", !collapsed && "rotate-90")} strokeWidth={2.5} />
        <span>Plan · {done}/{plan.items.length}</span>
      </button>
      {!collapsed && (
        <ul className="mt-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto">
          {plan.items.map((item, i) => (
            <li key={i} className="relative flex items-start gap-2 overflow-hidden text-[12px] leading-5">
              {item.status === "inProgress" && running && <span className="dither-sweep bg-run opacity-20" />}
              <span className="relative mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
                {item.status === "done" ? (
                  <Check className="size-3.5 text-ok" strokeWidth={2.5} />
                ) : item.status === "inProgress" ? (
                  <span className="size-2 bg-run" />
                ) : (
                  <span className="size-2 rounded-full border-[1.5px] border-line-strong" />
                )}
              </span>
              <span className={cn("relative min-w-0", item.status === "done" ? "text-mute line-through" : item.status === "inProgress" ? "text-fg" : "text-dim")}>
                {item.text}
              </span>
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
  const btn = "grid size-6 place-items-center rounded-[4px] text-mute hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40";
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

function ToolGroup({ calls, wsId }: { calls: ToolCallView[]; wsId: string }) {
  const [open, setOpen] = useState(false);
  const failed = calls.filter((c) => c.isError).length;
  const images = calls.flatMap((c) => c.images ?? []);
  return (
    <div className="text-[12.5px]">
      <button data-tool-group-toggle aria-expanded={open} onClick={() => setOpen((o) => !o)} className="group flex max-w-full items-center gap-2 text-mute hover:text-fg">
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} strokeWidth={2.75} />
        <span className="min-w-0 truncate text-[13px]">
          {describeTools(calls)}
        </span>
        {failed > 0 && <span className="label shrink-0 text-bad">· {failed} failed</span>}
      </button>
      {!open && calls.filter(call => call.isError).map(call => <div key={call.id} className="selectable my-1 line-clamp-3 break-words rounded bg-panel p-2 text-bad">{call.name} failed · {call.output || toolSummary(call.name,call.input)}</div>)}
      {!open && images.length > 0 && <ImageRow workspaceId={wsId} images={images} className="mt-2 pl-5" />}
      {open && (
        <ul className="relative mt-2 space-y-px pl-3.5">
          <span className="dither-50 absolute inset-y-0 left-0 w-0.5 bg-line-strong" />
          {calls.map((c) => (
            <ToolRow key={c.id} call={c} wsId={wsId} />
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

function ToolRow({ call, wsId }: { call: ToolCallView; wsId: string }) {
  const [open, setOpen] = useState(false);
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
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-mute">{summary}</span>
        {pending ? (
          <LoaderCircle className="size-3 shrink-0 animate-spin text-mute" />
        ) : call.isError ? (
          <X className="size-3 shrink-0 text-bad" />
        ) : (
          <Check className="size-3 shrink-0 text-ok/70" />
        )}
      </button>
      {open && call.images && call.images.length > 0 && <ImageRow workspaceId={wsId} images={call.images} className="mb-1.5 ml-6 mt-1" />}
      {open && (call.output || !call.images?.length) && (
        <pre className="selectable mb-1.5 ml-6 mt-1 max-h-72 overflow-auto rounded-md border border-line bg-panel p-2.5 font-mono text-[11px] leading-relaxed text-dim">
          {call.output || JSON.stringify(call.input, null, 2)}
        </pre>
      )}
    </li>
  );
}

/** Ranks skills for `/` autocomplete: id prefix, name prefix, id substring, description substring. */
function rankSkills(skills: Skill[], q: string) {
  const query = q.toLowerCase();
  const score = (s: Skill) => {
    const id = s.id.toLowerCase();
    if (id.startsWith(query)) return 0;
    if (s.name.toLowerCase().startsWith(query)) return 1;
    if (id.includes(query)) return 2;
    if (s.description.toLowerCase().includes(query)) return 3;
    return -1;
  };
  return skills
    .map((s) => [score(s), s] as const)
    .filter(([n]) => n >= 0)
    .sort((a, b) => a[0] - b[0] || a[1].id.localeCompare(b[1].id))
    .map(([, s]) => s);
}

/** `/shipkit:ship` or, when unambiguous, `/ship`. */
function resolveSkill(skills: Skill[], token: string) {
  const exact = skills.find((s) => s.id === token);
  if (exact) return exact;
  const byName = skills.filter((s) => s.name === token);
  return byName.length === 1 ? byName[0] : undefined;
}

function SkillChips({ ws, text, onRun }: { ws: Workspace; text: string; onRun: () => void }) {
  const skills = useApp((s) => s.skills);
  const pins = useApp((s) => s.pins);
  const profiles = useApp((s) => s.profiles);
  const [preview, setPreview] = useState<Skill | null>(null);
  // A profile with its own skills replaces the global pins.
  const own = activeProfile(profiles, ws)?.skills ?? [];
  const pinned = workspacePackItems((own.length > 0 ? own : pins).map((id) => skills.find((s) => s.id === id)).filter((s): s is Skill => !!s), ws);
  const args = text.trim();
  const [starting, setStarting] = useState(false);
  const run = async (s: Skill) => {
    setStarting(true);
    if (await useApp.getState().runSkill(ws.id, s.id, text)) {
      setPreview(null);
      onRun();
    }
    setStarting(false);
  };
  return (
    <div className="relative mx-auto mb-2.5 max-w-[880px]" onKeyDown={(e) => e.key === "Escape" && setPreview(null)}>
      {preview && (
        <>

          <Popover onDismiss={() => setPreview(null)} className="relative z-20 mb-2 w-full space-y-2.5 rounded-[6px] border-[1.5px] border-line-strong bg-raised p-3.5 shadow-hard" data-skill-preview={preview.id}>
            <div className="flex items-center gap-2">
              <Zap className="size-3.5 text-accent" strokeWidth={2.75} />
              <span className="text-[13px] font-semibold">{preview.name}</span>
              <span className="text-[11px] uppercase text-mute/70">{preview.kind}</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-dim">{preview.description || "No description."}</p>
            <div>
              <div className="label mb-1 text-mute">Will send to {agentLabel[ws.agent]}</div>
              <code className="selectable block whitespace-pre-wrap break-words rounded-[4px] border border-line bg-bg px-2.5 py-2 text-[12px] leading-relaxed">
                /{preview.id}
                {args ? ` ${args}` : ""}
              </code>
              {!args && preview.argumentHint && <p className="mt-1 text-[11.5px] text-mute">Optional input: {preview.argumentHint}. Type it in the box below first to include it.</p>}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="primary" disabled={starting} onClick={() => void run(preview)}>
                <Zap className="size-3.5" /> Run in this workspace
              </Button>
              <Button variant="ghost" onClick={() => setPreview(null)}>
                Cancel
              </Button>
            </div>
          </Popover>
        </>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="label mr-0.5 text-mute">Skills</span>
        {pinned.map((s) => (
          <button
            key={s.id}
            title={`${s.description}

Click to preview what it will do before it runs.`}
            onClick={() => setPreview(preview?.id === s.id ? null : s)}
            aria-expanded={preview?.id === s.id}
            className={cn(
              "group flex h-6 items-center gap-1.5 rounded-[3px] border-[1.5px] px-2 text-[11px] font-semibold uppercase tracking-wide transition-colors hover:border-accent hover:bg-accent hover:text-accent-fg",
              preview?.id === s.id ? "border-accent bg-accent text-accent-fg" : "border-line-strong text-dim",
            )}
          >
            <Zap className={cn("size-3 group-hover:text-accent-fg", preview?.id === s.id ? "text-accent-fg" : "text-accent")} strokeWidth={2.75} />
            {s.name}
          </button>
        ))}
        <button
          onClick={() => useApp.getState().openPlugins()}
          title="Add or manage skill shortcuts"
          aria-label="Add or manage skill shortcuts"
          className="grid size-6 place-items-center rounded-[3px] text-mute hover:bg-hover hover:text-fg"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/** Footer label for the workspace's role; click to switch it. */
function ProfileMenu({ ws, running }: { ws: Workspace; running: boolean }) {
  const profiles = useApp((s) => s.profiles);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const current = activeProfile(profiles, ws);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const settings = useApp(s => s.settings);
  return (
    <span ref={ref} className="relative flex items-center gap-1.5">
      <button
        data-profile-trigger
        onClick={() => setOpen((o) => !o)}
        title={`${current?.description ?? "No role set"}\n\nSwitch profile`}
        className="flex items-center gap-1 rounded-[3px] px-1 text-dim hover:bg-hover hover:text-fg"
      >
        {current?.readonly && <Lock className="size-3" />}
        {current?.name ?? "Agent"} ▾
      </button>
      {open && (
        <Popover onDismiss={() => setOpen(false)} className="absolute bottom-full left-0 z-20 mb-2 w-[320px] overflow-hidden rounded-[6px] border-[1.5px] border-line-strong bg-raised p-1 shadow-hard">
          <Button className="w-full justify-between" onClick={() => {setOpen(false);useApp.getState().openSettingsAt("agents");}}>
            Access settings <span className="text-[12px] text-mute">{current?.readonly ? "Read-only" : settings?.approvalsMode === "rules" ? "Ask before risky actions" : "Agents"}</span>
          </Button>
          {current && (
            <li>
              <button
                data-profile=""
                disabled={running}
                onClick={() => {
                  setOpen(false);
                  void useApp.getState().setProfile(ws.id, null);
                }}
                className="flex w-full flex-col rounded-[3px] px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-40"
              >
                <span className="text-[12px] font-medium text-fg">No role</span>
                <span className="truncate text-[11px] font-normal text-mute">Remove the role instructions</span>
              </button>
            </li>
          )}
          {workspacePackItems(profiles, ws).map((p) => (
            <li key={p.id}>
              <button
                data-profile={p.id}
                disabled={running}
                title={running ? "Wait for the current turn to finish" : `${p.name}\n${p.description}`}
                onClick={() => {
                  setOpen(false);
                  if (p.id !== current?.id) void useApp.getState().setProfile(ws.id, p.id);
                }}
                className={cn(
                  "flex w-full flex-col rounded-[3px] px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-40",
                  p.id === current?.id && "bg-hover",
                )}
              >
                <span className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                  {p.name}
                  {p.readonly && <Lock className="size-3 text-mute" />}
                </span>
                <span className="truncate text-[11px] font-normal text-mute">{p.description}</span>
              </button>
            </li>
          ))}
        </Popover>
      )}
    </span>
  );
}

/** Clock button + popover: turns the composer text into a routine bound to this workspace. */
function ScheduleButton({ ws, text, onScheduled }: { ws: Workspace; text: string; onScheduled: (when: string) => void }) {
  const open = useApp((s) => s.scheduleOpen);
  const skills = useApp((s) => s.skills);
  const [schedule, setSchedule] = useState<Schedule>(() => defaultSchedule("once"));
  const [busy, setBusy] = useState(false);
  const close = () => useApp.getState().setScheduleOpen(false);

  const confirm = async () => {
    if (!text.trim() || busy || isToolboxCommand(text)) return;
    setBusy(true);
    try {
      await api.saveRoutine({
        repoId: ws.repoId,
        name: "",
        schedule,
        action: textToAction(text, skills),
        agent: ws.agent,
        model: ws.model,
        profile: ws.profile,
        mode: "standing",
        standingWorkspaceId: ws.id,
        enabled: true,
      });
      void useApp.getState().refreshRoutines();
      close();
      onScheduled(describeShort(schedule));
    } catch (e) {
      useApp.getState().setError(String(e).replace(/^Error:\s*/, ""));
    }
    setBusy(false);
  };

  return (
    <div className="relative">
      <button
        onClick={() => useApp.getState().setScheduleOpen(!open)}
        title="Schedule this message"
        aria-label="Schedule this message"
        aria-expanded={open}
        className={cn(
          "grid size-8 place-items-center rounded-[4px] border-[1.5px] text-dim transition-colors hover:bg-hover hover:text-fg",
          open ? "border-fg text-fg" : "border-line-strong",
        )}
      >
        <CalendarClock className="size-4" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onMouseDown={close} />
          <Popover onDismiss={() => close()}
            className="absolute bottom-full left-0 z-20 mb-2 w-[420px] space-y-3 rounded-[6px] border-[1.5px] border-line-strong bg-raised p-3.5 shadow-hard"
            onKeyDown={(e) => e.key === "Escape" && close()}
          >
            <div className="text-[12.5px] font-medium">Send this message later</div>
            <WhenControl schedule={schedule} onChange={setSchedule} />
            <SchedulePreview schedule={schedule} />
            <p className="text-[11.5px] leading-relaxed text-mute">
              {isToolboxCommand(text) ? "Toolbox commands can’t be scheduled. Send it now instead." : text.trim() ? "It will run in this workspace." : "Write the message in the box first."}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="primary" disabled={!text.trim() || busy || isToolboxCommand(text)} onClick={() => void confirm()}>
                {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <CalendarClock className="size-3.5" />} Schedule
              </Button>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
            </div>
          </Popover>
        </>
      )}
    </div>
  );
}

interface Pending {
  id: number;
  name: string;
  size: number;
  preview?: string; // object URL for images
  image?: ImageRef;
  file?: FileRef;
  error?: string;
}
let pendingId = 0;

/** Thumbnail strip above the input: images as thumbs, other files as chips. */
function PendingStrip({ items, onRemove }: { items: Pending[]; onRemove: (id: number) => void }) {
  return (
    <div className="flex flex-wrap gap-2 px-3 pt-3" data-pending-strip>
      {items.map((p) =>
        p.preview ? (
          <span key={p.id} className="group relative inline-flex" data-pending-image>
            <img
              src={p.preview}
              alt={p.name}
              title={p.name}
              className={cn("size-14 rounded-[4px] border-[1.5px] border-line object-cover", !p.image && !p.error && "opacity-50", p.error && "border-bad")}
            />
            {!p.image && !p.error && <LoaderCircle className="absolute inset-0 m-auto size-4 animate-spin text-fg" />}
            <RemoveX label={p.name} onClick={() => onRemove(p.id)} />
          </span>
        ) : (
          <FileChip key={p.id} file={p} uploading={!p.file && !p.error} error={p.error?.slice(0, 60)} onRemove={() => onRemove(p.id)} />
        ),
      )}
    </div>
  );
}

function RemoveX({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Remove ${label}`}
      className="absolute -right-1.5 -top-1.5 hidden size-4 place-items-center rounded-full border border-line-strong bg-raised text-dim hover:text-fg group-hover:grid"
    >
      <X className="size-2.5" strokeWidth={3} />
    </button>
  );
}

/** Drafted diff comments waiting to be sent, shown next to the context meter. */
function ReviewChip({ wsId }: { wsId: string }) {
  const drafts = useReviewComments(wsId);
  if (!drafts.length) return null;
  return (
    <span data-review-chip className="flex items-center gap-1.5 text-[11px] text-mute">
      <span className="font-medium text-dim">Review ({drafts.length})</span>
      <button type="button" onClick={() => void sendReview(wsId)} className="rounded-[3px] border border-line px-1.5 py-0.5 text-fg hover:bg-hover">
        Send
      </button>
      <button type="button" onClick={() => void discardReview(wsId)} className="rounded-[3px] border border-line px-1.5 py-0.5 hover:bg-hover hover:text-fg">
        Discard
      </button>
    </span>
  );
}

function Composer({ ws, running }: { ws: Workspace; running: boolean }) {
  const [text, setText] = useState(() => readDraft(ws.id));
  const [draftOf, setDraftOf] = useState(ws.id);
  // Swapped during render, so the save below never writes one workspace's text under another.
  if (draftOf !== ws.id) { setDraftOf(ws.id); setText(readDraft(ws.id)); }
  const [more, setMore] = useState(false);
  const pins = useApp(s => s.pins);
  const profile = useApp(s => activeProfile(s.profiles,ws));
  const modelLists = useApp(s => s.agentModels);
  const project = useApp(s => s.repos.find(r => r.id === ws.repoId)?.name);
  const scheduleOpen = useApp(s => s.scheduleOpen);
  const order = profile?.skills.length ? profile.skills : pins;
  const [goalMode, setGoalMode] = useState(false);
  const [testFirst, setTestFirst] = useState(false);
  const [checks, setChecks] = useState("");
  const settings = useApp(s => s.settings);
  const [turns, setTurns] = useState(() => useApp.getState().settings?.goalDefaultTurns ?? 20);
  const [minutes, setMinutes] = useState(() => useApp.getState().settings?.goalDefaultMinutes ?? 120);
  useEffect(() => { const start = () => { setGoalMode(true); ref.current?.focus(); }; window.addEventListener("orbit-start-goal", start); return () => window.removeEventListener("orbit-start-goal", start); }, []);
  const [pending, setPending] = useState<Pending[]>([]);
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const addFiles = (files: File[]) => {
    for (const f of files) {
      const id = ++pendingId;
      const isImg = isImageFile(f);
      const item: Pending = { id, name: f.name || "image", size: f.size, preview: isImg ? URL.createObjectURL(f) : undefined };
      if (!isImg && f.size > MAX_FILE_BYTES) {
        setPending((p) => [...p, { ...item, error: `Over ${formatSize(MAX_FILE_BYTES)}` }]);
        continue;
      }
      setPending((p) => [...p, item]);
      void (async () => {
        try {
          if (isImg) {
            const { data, mediaType } = await prepareImage(f);
            const image = await api.saveImage(ws.id, data, mediaType);
            setPending((p) => p.map((x) => (x.id === id ? { ...x, image } : x)));
          } else {
            const data = (await toDataUrl(f)).replace(/^data:[^,]*,/, "");
            const file = await api.saveFile(ws.id, f.name, data, f.type || "application/octet-stream");
            setPending((p) => p.map((x) => (x.id === id ? { ...x, file } : x)));
          }
        } catch (e) {
          setPending((p) => p.map((x) => (x.id === id ? { ...x, error: errorDetail(e) } : x)));
        }
      })();
    }
  };
  const removePending = (id: number) =>
    setPending((p) => {
      const gone = p.find((x) => x.id === id);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return p.filter((x) => x.id !== id);
    });
  const addRef = useRef(addFiles);
  addRef.current = addFiles;

  // Drops on the chat, and the palette's "Attach file…".
  useEffect(() => {
    const onFiles = (e: Event) => {
      const d = (e as CustomEvent<{ workspaceId: string; files: File[] }>).detail;
      if (d.workspaceId === ws.id) addRef.current(d.files);
    };
    const onPick = () => fileInput.current?.click();
    window.addEventListener("orbit-attach-files", onFiles);
    window.addEventListener("orbit-attach-image", onPick);
    return () => {
      window.removeEventListener("orbit-attach-files", onFiles);
      window.removeEventListener("orbit-attach-image", onPick);
    };
  }, [ws.id]);

  // Attachments belong to a workspace; switching away drops unsent ones.
  useEffect(() => () => setPending([]), [ws.id]);
  const [highlight, setHighlight] = useState(0);
  const skills = useApp((s) => s.skills);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Dictated text lands at the cursor; with "send after dictating" on it goes straight out.
  const cursorAfter = useRef<number | null>(null);
  const autoSend = useRef<string | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  useEffect(() => {
    const onVoice = (e: Event) => {
      const d = (e as CustomEvent<VoiceTextDetail>).detail;
      if (d.workspaceId !== ws.id || d.handled) return;
      d.handled = true;
      const el = ref.current;
      const cur = textRef.current;
      const r = insertAtCursor(cur, el?.selectionStart ?? cur.length, el?.selectionEnd ?? cur.length, d.text);
      cursorAfter.current = r.cursor;
      if (!d.partial && useApp.getState().settings?.voiceAutoSend) autoSend.current = r.value;
      setText(r.value);
      el?.focus();
    };
    window.addEventListener("orbit-voice-text", onVoice);
    return () => window.removeEventListener("orbit-voice-text", onVoice);
  }, [ws.id]);
  useLayoutEffect(() => {
    if (cursorAfter.current === null) return;
    ref.current?.setSelectionRange(cursorAfter.current, cursorAfter.current);
    cursorAfter.current = null;
  }, [text]);
  useEffect(() => {
    if (autoSend.current !== null && autoSend.current === text) {
      autoSend.current = null;
      void send();
    }
  });

  // Autocomplete only while typing the first token of a slash command.
  const slashQuery = /^\/(\S*)$/.exec(text)?.[1];
  const skillMatches = slashQuery === undefined ? [] : rankSkills(workspacePackItems(skills, ws), slashQuery).sort((a,b) => Number(order.includes(b.id)) - Number(order.includes(a.id))).slice(0, 8);
  // `#` at the start does the same for task templates: Enter inserts the text with its defaults filled, blanks left to type over.
  const templates = useApp((s) => s.templates);
  const hashQuery = /^#([^\n]*)$/.exec(text)?.[1];
  const templateMatches = hashQuery === undefined ? [] : rankTemplates(templates, hashQuery).slice(0, 8);
  const toolboxMatches = slashQuery === undefined || !"toolbox".startsWith(slashQuery.toLowerCase()) ? [] : [
    ["plan", "<task>", "Plan a task and wait for your approval"],
    ["implement", "[--run=<id>]", "Implement the approved plan"],
    ["stop", undefined, "Stop the working run"],
  ].map(([sub, hint, desc]) => ({ key: `toolbox:${sub}`, label: `/toolbox ${sub}`, hint, desc: desc!, tag: "toolbox", insert: `/toolbox ${sub} ` }));
  const matches = [
    ...toolboxMatches,
    ...skillMatches.map((s) => ({ key: s.id, label: `/${s.id}`, hint: s.argumentHint, desc: s.description, tag: s.kind, insert: `/${s.id} ` })),
    ...templateMatches.map((t) => ({ key: t.id, label: t.name, hint: undefined, desc: t.body.replace(/\s+/g, " "), tag: "template", insert: fillTemplate(t.body, {}, true) })),
  ];
  useEffect(() => setHighlight(0), [slashQuery, hashQuery]);
  const [toolboxNote, setToolboxNote] = useState<Handled | null>(null);
  useEffect(() => setToolboxNote(null), [ws.id]);

  // Draft is per workspace and survives switching away.
  useEffect(() => {
    ref.current?.focus();
  }, [ws.id]);

  // A cancelled "start after" hands its held prompt back through here.
  useEffect(() => {
    const onDraft = (e: Event) => {
      const d = (e as CustomEvent<{ workspaceId: string; text: string }>).detail;
      if (d.workspaceId === ws.id) setText(d.text);
    };
    window.addEventListener("orbit-set-draft", onDraft);
    return () => window.removeEventListener("orbit-set-draft", onDraft);
  }, [ws.id]);

  const [draftUnsaved, setDraftUnsaved] = useState(false);
  useEffect(() => {
    setDraftUnsaved(!writeDraft(ws.id, text));
    const el = ref.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
    }
  }, [text, ws.id]);

  const uploading = pending.some((p) => !p.image && !p.file && !p.error);
  const ready = pending.filter((p) => p.image || p.file);
  const slashCmd = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
  // Skills are sent as a command: attachments can't ride along.
  const isSkill = !!slashCmd && !!resolveSkill(skills, slashCmd[1]);
  const failedUpload = pending.find(p => p.error);
  const canSend = !sending && !failedUpload && (!goalMode || (!!text.trim() && turns > 0 && minutes > 0 && ready.length === 0)) && (!!text.trim() || ready.length > 0) && !uploading && !(isSkill && ready.length > 0);

  const send = async () => {
    const t = text.trim();
    if (!canSend) return;
    const sent = pending;
    setSending(true);
    const shown = useApp.getState().error;
    // Toolbox commands are the app's: they never reach the agent.
    if (isToolboxCommand(t)) {
      const result = sent.length ? { ok: false, message: "A /toolbox command can't take attachments. Remove them first." } : await runToolboxCommand(t, ws);
      setToolboxNote(result);
      if (result?.ok) {
        clearSentDraft(ws.id, text);
        setText(current => current === text ? "" : current);
      }
      setSending(false);
      return;
    }
    setToolboxNote(null);
    const slash = /^\/(\S+)\s*([\s\S]*)$/.exec(t);
    const skill = slash && resolveSkill(skills, slash[1]);
    // Skills and goals ask on their own way out.
    if (!await confirmTakeover(ws.id, goalMode)) { setSending(false); return; }
    try {
      // Unknown slash commands pass through untouched (e.g. Claude's own /compact).
      if (goalMode) { await goalApi.start(ws.id, t, goalChecks(checks), turns, undefined, minutes, testFirst); setGoalMode(false); }
      else if (skill) await api.runSkill(ws.id, skill.id, slash[2]);
      else {
        const images = sent.flatMap((p) => (p.image ? [p.image] : []));
        const files = sent.flatMap((p) => (p.file ? [p.file] : []));
        await api.sendMessage(ws.id, t, images, files);
      }
      useApp.setState(s => ({ error: afterSuccess(s.error, shown, "Couldn’t send the message.", "Couldn’t start the goal.") }));
      // A slow response must not overwrite edits or remove files added while sending.
      clearSentDraft(ws.id, text);
      setText(current => current === text ? "" : current);
      setPending(current => current.filter(item => !sent.includes(item)));
      for (const p of sent) if (p.preview) URL.revokeObjectURL(p.preview);
    } catch (e) {
      useApp.getState().setError(actionFailure(goalMode ? "Couldn’t start the goal." : "Couldn’t send the message.", e,
        "Your draft is still here. Check the conversation before retrying."));
    } finally {
      setSending(false);
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.items].flatMap((i) => (i.kind === "file" ? [i.getAsFile()].filter((f): f is File => !!f) : []));
    if (files.length === 0) return;
    e.preventDefault();
    addFiles(files);
  };

  // Puts the chosen text in the box; the first blank left over is selected so typing replaces it.
  const insertMenuItem = (value: string) => {
    setText(value);
    const blank = /\{\{[A-Za-z_][A-Za-z0-9_-]*\}\}/.exec(value);
    if (blank) requestAnimationFrame(() => ref.current?.setSelectionRange(blank.index, blank.index + blank[0].length));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const voice = useVoice.getState();
    if (e.key === "Escape" && goalMode) { e.preventDefault(); e.stopPropagation(); setGoalMode(false); return; }
    if (e.key === "Escape" && voice.status === "listening" && voice.mode === "dictate" && voice.workspaceId === ws.id) {
      // Cancel the recording before Esc gets to interrupt the agent.
      e.preventDefault();
      void voice.cancel();
      return;
    }
    if (matches.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        setHighlight((h) => (h + d + matches.length) % matches.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        insertMenuItem(matches[highlight].insert);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setText("");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape" && running) {
      e.preventDefault();
      void useApp.getState().interrupt(ws.id);
    }
  };

  return (
    <div className="shrink-0 px-4 pb-3">

      <HandsFreeBar wsId={ws.id} />
      <VoiceNotice wsId={ws.id} />
      {toolboxNote && (
        <div role={toolboxNote.ok ? "status" : "alert"} data-toolbox-note className="mx-auto mb-2 flex max-w-[760px] items-start gap-2 text-[12px] font-medium">
          <p className={cn("selectable min-w-0 flex-1 [overflow-wrap:anywhere]", toolboxNote.ok ? "text-mute" : "text-warn")}>{toolboxNote.message}</p>
          <button aria-label="Dismiss message" className="shrink-0 rounded text-mute hover:text-fg" onClick={() => setToolboxNote(null)}><X className="size-3.5" /></button>
        </div>
      )}
      {notice && (
        <p role="status" className="mx-auto mb-2 flex max-w-[760px] items-center gap-1.5 text-[12px] font-medium text-mute">
          <Check className="size-3" strokeWidth={3} /> {notice}
        </p>
      )}
      <div className="orbit-composer relative mx-auto max-w-[760px] rounded-[10px] border border-line-strong bg-raised shadow-hard">
        {running && (
          <span className="absolute inset-x-0 -top-[1.5px] h-[3px] overflow-hidden">
            <span className="dither-sweep bg-run" />
          </span>
        )}
        {matches.length > 0 && (
          <ul className="absolute inset-x-0 bottom-full z-20 mb-3 max-h-[32vh] overflow-auto rounded-[6px] border-[1.5px] border-line-strong bg-raised p-1 shadow-hard">
            {matches.map((s, i) => (
              <li key={s.key}>
                <button
                  // The list scrolls at small sizes; arrow keys must not move the highlight out of view.
                  ref={i === highlight ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                  aria-current={i === highlight || undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMenuItem(s.insert);
                  }}
                  onMouseEnter={() => setHighlight(i)}
                  title={`${s.label}\n${s.desc}`}
                  className={cn(
                    "flex w-full items-baseline gap-3 rounded-[3px] px-2.5 py-1.5 text-left",
                    i === highlight && "bg-accent [&_span]:text-accent-fg",
                  )}
                >
                  <span className="min-w-0 max-w-[75%] shrink-0 truncate text-[12px] font-semibold text-fg">{s.label}</span>
                  {s.hint && <span className="shrink-0 text-[11px] text-mute">{s.hint}</span>}
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-mute">{s.desc}</span>
                  <span className="shrink-0 text-[10px] uppercase text-mute/70">{s.tag}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && <PendingStrip items={pending} onRemove={removePending} />}
        {failedUpload && <p role="alert" className="break-words px-3 pt-1 text-xs text-bad">
          Couldn’t attach {failedUpload.name}. {failedUpload.error!.replace(/\.$/, "")}. {/space|denied|read.only/i.test(failedUpload.error!) && recoveryHint(failedUpload.error!)} Remove it to send, then attach it again.
        </p>}
        {draftUnsaved && <p role="alert" className="px-4 pt-2 text-[11.5px] font-medium text-warn">This draft couldn’t be saved to disk. Send or copy it before closing Orbit.</p>}
        {isSkill && ready.length > 0 && <p className="px-4 pt-2 text-[11.5px] font-medium text-mute">Skills can't take attachments. Remove them or send as a plain message.</p>}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          data-attach-input
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        {goalMode && <GoalFields testFirst={testFirst} setTestFirst={setTestFirst} checks={checks} setChecks={setChecks} turns={turns} setTurns={setTurns} minutes={minutes} setMinutes={setMinutes} repoId={ws.repoId} />}
        <textarea
          data-composer-input
          ref={ref}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const v = useVoice.getState();
            if (v.handsFree.phase !== "off" && v.handsFree.workspaceId === ws.id) void v.cancel(); // typing takes over from hands-free
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          rows={2}
          placeholder={running ? `Steer ${agentLabel[ws.agent]}, sent mid-run…` : `Ask ${agentLabel[ws.agent]} to do something, or type / for skills`}
          className="block max-h-[40vh] w-full resize-none overflow-y-auto bg-transparent px-4 pt-3 text-[13px] leading-relaxed text-fg placeholder:text-mute focus:outline-none"
        />
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3 pt-1">
          <div className="relative">
            <button data-composer-more aria-label="More actions" title="More actions" aria-expanded={more}
              className="grid size-8 place-items-center rounded text-dim hover:bg-hover" onClick={() => setMore(!more)}><Plus className="size-4"/></button>
            {more && <>
              <div className="fixed inset-0 z-20" onMouseDown={() => setMore(false)} />
              <Popover aria-label="Composer actions" onDismiss={() => setMore(false)} className="absolute bottom-full left-0 z-30 mb-2 grid w-[320px] gap-1 p-2">
                <Button disabled={isSkill} aria-label="Attach file" onClick={() => {setMore(false);fileInput.current?.click();}}><ImagePlus className="size-4"/>Attach files or images</Button>
                <Button onClick={() => {setMore(false);void pickAttachFolder(ws.id).catch(e=>useApp.getState().setError(String(e)));}}><Folder className="size-4"/>Attach folder</Button>
                <Button aria-pressed={goalMode} onClick={() => {
                  if (!goalMode) {setTurns(settings?.goalDefaultTurns ?? 20);setMinutes(settings?.goalDefaultMinutes ?? 120);}
                  setGoalMode(!goalMode);setMore(false);ref.current?.focus();
                }}>{goalMode ? "Turn off goal" : "Goal"}</Button>
                <Button disabled={isToolboxCommand(text)} onClick={() => {setMore(false);useApp.getState().setScheduleOpen(true);}}><CalendarClock className="size-4"/>Schedule this message</Button>
                <PairChip ws={ws} />
                <Button onClick={() => {setMore(false);useApp.getState().openPlugins("Installed packs");}}>Session settings</Button>
                <div className="mt-1 border-t border-line pt-2">
                  <SkillChips ws={ws} text={text} onRun={() => { setText(current => current === text ? "" : current); setMore(false); }} />
                </div>
              </Popover>
            </>}
          </div>
          {scheduleOpen && (
          <ScheduleButton
            ws={ws}
            text={text}
            onScheduled={(when) => {
              setText("");
              setNotice(`Scheduled: ${when}`);
              window.setTimeout(() => setNotice(null), 6000);
            }}
          />
          )}
          <MicButton wsId={ws.id} />
          <HandsFreeButton wsId={ws.id} />
          {goalMode && <Button onClick={() => setGoalMode(false)}>Goal on ×</Button>}
          <ReviewChip wsId={ws.id} />
          <span className="flex-1" />
          <AgentIcon agent={ws.agent} />
          <select data-composer-model aria-label="Workspace model" title={running ? "Wait for the current turn to finish" : "Model for the next turn"} disabled={running} value={ws.model ?? ""}
            onChange={e => void api.changeModel(ws.id,e.target.value || null).then(w => useApp.getState().upsertWorkspace(w)).catch(e => useApp.getState().setError(String(e)))}
            className="h-7 max-w-40 truncate rounded bg-raised px-1 text-[12px] font-medium hover:bg-hover">
            {[...new Set(["",...modelsFor(ws.agent,settings,modelLists),ws.model ?? ""])].map(model =>
              <option key={model} value={model}>{modelLabelFor(ws.agent,model,modelLists) || agentLabel[ws.agent]}</option>)}
          </select>
          <ProfileMenu ws={ws} running={running} />
          {running && !text.trim() && pending.length === 0 ? (
            <button
              onClick={() => void useApp.getState().interrupt(ws.id)}
              title="Interrupt (Esc)" aria-label="Stop"
              className="grid size-8 place-items-center rounded-[4px] border-[1.5px] border-line-strong text-fg hover:bg-fg hover:text-bg"
            >
              <Square className="size-3 fill-current" />
            </button>
          ) : (
            <button
              onClick={() => void send()}
              disabled={!canSend}
              title="Send (Enter)" aria-label={running ? "Steer" : "Send"}
              className="grid size-8 place-items-center rounded-[4px] bg-accent text-accent-fg shadow-hard-sm transition-[transform,box-shadow,opacity] hover:brightness-110 active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-25 disabled:shadow-none"
            >
              <ArrowUp className="size-4" strokeWidth={3} />
            </button>
          )}
        </div>
      </div>
      <div className="mx-auto mt-1 flex max-w-[760px] items-center gap-2 px-1 text-[12px] text-dim">
        <ContextMeter ws={ws} running={running} />
        <LimitsBadge />
        <span className="min-w-0 flex-1 truncate" title={ws.path}>{project} / {ws.branch}</span>
        {settings && <button className="shrink-0 hover:text-fg" onClick={() => useApp.getState().openSettingsAt("agents")}>
          {profile?.readonly ? "Read-only" : settings.approvalsMode === "rules" ? "Ask before risky actions" :
          (ws.agent === "claude" ? settings.claudePermissionMode === "acceptEdits" : settings.codexSandbox === "workspace-write") ? "Accept edits" : "Full access"}
        </button>}
      </div>
    </div>
  );
}

/** Header control: open the worktree in the external editor; the arrow picks another detected editor for once. */
function EditorButton({ ws }: { ws: Workspace }) {
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [menu, setMenu] = useState(false);
  const command = useApp((s) => s.settings?.editorCommand);
  const keyLabel = useKeybindingLabels();
  useEffect(() => {
    api.listEditors().then(setEditors).catch(e => useApp.getState().setError("Couldn’t detect installed editors. Choose a custom command in Settings > Editor. " + String(e)));
  }, []);
  const open = (editor?: string) => {
    setMenu(false);
    api.openInEditor(ws.path, editor).catch((e) => useApp.getState().setError(String(e).replace(/^Error:\s*/, "")));
  };
  const name = editorLabel(editors, command);
  const kb = keyLabel("workbench.openInEditor");
  return (
    <span className="relative flex min-w-0 items-center" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}>
      <Button title={`Open in ${name}` + (kb ? ` (${kb})` : "")} aria-label="Open in editor" className="min-w-0 px-1.5" onClick={() => open()}>
        <SquareArrowOutUpRight className="size-3.5 shrink-0" /> <span className="truncate">Open in {name}</span>
      </Button>
      {editors.length > 1 && (
        <Button title="Open with another editor" aria-label="Choose editor" className="px-0.5" onClick={() => setMenu((m) => !m)}>
          <ChevronDown className="size-3" />
        </Button>
      )}
      {menu && (
        <Menu onDismiss={() => setMenu(false)} role="menu" className="absolute right-0 top-full z-30 mt-1 min-w-[150px] rounded-[4px] border-[1.5px] border-line-strong bg-panel p-1 shadow-hard-sm">
          {editors.map((e) => (
            <button key={e.id} role="menuitem" onClick={() => open(e.id)} className="block w-full rounded-[3px] px-2 py-1 text-left text-[12px] hover:bg-hover">
              {e.name}
            </button>
          ))}
        </Menu>
      )}
    </span>
  );
}
