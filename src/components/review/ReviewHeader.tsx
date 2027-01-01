import { AgentIcon, Button, IconButton, Menu, Popover, cn } from "../ui";
import { ChevronDown, Ellipsis, GitBranch, MessageSquareText, RefreshCw, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { confirmAction } from "../../lib/confirm";
import { reviewApi, type PrDetail, type ReviewVerdict } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { localSig, usePrReview, type Opened } from "../../stores/prReview";
import { discardReview, sendReview, useReviewComments } from "../../stores/review";
import { PrActions } from "./PrActions";
import { Avatar } from "./ThreadCard";

/** Loads the open review again, asking first if that would take away a comment being typed. */
export async function refreshReview() {
  const { opened, file, reload } = usePrReview.getState();
  const typed = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea")?.value.trim();
  if (opened?.local && typed) {
    // A file that is no longer changed leaves the list, and its comment box with it.
    const fresh = await reviewApi.local(opened.local.workspaceId).catch(() => null);
    if (fresh && !fresh.files.some((f) => f.path === file) && !(await confirmAction(`${file} is no longer changed. Refresh and drop the comment you are typing?`, "Refresh"))) return;
  }
  await reload();
}

function StateWord({ pr }: { pr: PrDetail }) {
  const [label, dot] =
    pr.state === "MERGED" ? ["Merged", "bg-merged"] : pr.state === "CLOSED" ? ["Closed", "bg-bad"] : pr.isDraft ? ["Draft", "bg-line-strong"] : ["Open", "bg-ok"];
  return <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-dim"><span className={cn("size-2 rounded-full", dot)} />{label}</span>;
}

function Checks({ pr }: { pr: PrDetail }) {
  const c = pr.checks;
  const total = c.passed + c.failed + c.pending;
  if (!total) return null;
  const [dot, text] = c.failed ? ["bg-bad", `${c.failed} failing`] : c.pending ? ["bg-run", `${c.pending} running`] : ["bg-ok", "Checks pass"];
  return (
    <span className="flex items-center gap-1.5 text-[12px] text-dim" title={c.failing.length ? `Failing: ${c.failing.join(", ")}` : `${c.passed}/${total} passed`}>
      <span className={cn("size-1.5 rounded-full", dot)} />
      {text}
    </span>
  );
}

const Branch = ({ head, base }: { head: string; base: string }) => (
  <span className="flex min-w-0 items-center gap-1 text-[12px] text-mute">
    <GitBranch className="size-3 shrink-0" />
    <code className="truncate font-mono text-[11px] text-dim">{head}</code>
    <span>→</span>
    <code className="font-mono text-[11px] text-dim">{base}</code>
  </span>
);

export function ReviewHeader({ opened, leading, trailing }: { opened: Opened; leading?: React.ReactNode; trailing?: React.ReactNode }) {
  const loading = usePrReview((s) => s.loading);
  const reload = () => void refreshReview();
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 px-4 py-2" data-tauri-drag-region>
      {leading}
      {opened.pr ? <PrTitle pr={opened.pr} /> : <LocalTitle opened={opened} />}
      <div className="ml-auto flex flex-wrap items-center gap-1">
        {trailing}
        {opened.pr ? (
          <PrActions pr={opened.pr} review={(variant) => <SubmitReview opened={opened} pr={opened.pr!} variant={variant} />} loading={loading} onReload={reload} />
        ) : (
          <LocalActions opened={opened} loading={loading} onReload={reload} />
        )}
      </div>
    </header>
  );
}

function PrTitle({ pr }: { pr: PrDetail }) {
  return (
    <div className="min-w-0 flex-1 basis-[340px]">
      <div className="flex items-baseline gap-2">
        <h2 className="selectable break-words text-[15px] font-semibold tracking-[-0.015em]">{pr.title}</h2>
        <span className="shrink-0 text-[13px] text-mute tabular-nums">#{pr.number}</span>
      </div>
      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <StateWord pr={pr} />
        <span className="flex items-center gap-1.5 text-[12px] text-dim">
          <Avatar login={pr.author} url={pr.authorAvatarUrl} size={16} />
          {pr.author}
        </span>
        <span className="text-[12px] text-mute">{pr.repo}</span>
        <Branch head={pr.headRef} base={pr.baseRef} />
        <Checks pr={pr} />
        {pr.reviewDecision === "APPROVED" && <span className="text-[12px] font-medium text-ok">Approved</span>}
        {pr.reviewDecision === "CHANGES_REQUESTED" && <span className="text-[12px] font-medium">Changes requested</span>}
      </div>
    </div>
  );
}

function LocalTitle({ opened }: { opened: Opened }) {
  const ws = useApp((s) => s.workspaces.find((w) => w.id === opened.local!.workspaceId));
  const repo = useApp((s) => s.repos.find((r) => r.id === ws?.repoId));
  if (!ws) return <h2 className="text-[15px] font-semibold">Chat</h2>;
  return (
    <div className="min-w-0 flex-1 basis-[340px]">
      <div className="flex items-center gap-2">
        <h2 className="break-words text-[15px] font-semibold tracking-[-0.015em]">{ws.name}</h2>
      </div>
      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-dim">
        <span className="flex items-center gap-1.5"><AgentIcon agent={ws.agent} className="size-3" />Local changes in {repo?.name}</span>
        <Branch head={ws.branch} base={repo?.baseBranch ?? "main"} />
        {opened.local!.dirty && <span className="text-mute">includes uncommitted changes</span>}
        {ws.status === "running" && <span className="flex items-center gap-1.5 text-run"><span className="size-1.5 rounded-full bg-run" />agent is working</span>}
      </div>
    </div>
  );
}

function LocalActions({ opened, loading, onReload }: { opened: Opened; loading: boolean; onReload: () => void }) {
  const id = opened.local!.workspaceId;
  const drafts = useReviewComments(id);
  const stale = usePrReview((s) => s.stale);
  const reviewed = usePrReview((s) => s.reviewed[opened.key] === localSig(opened.local!.files)) && !stale;
  const [menu, setMenu] = useState(false);
  const item = "w-full justify-start";
  const pick = (act: () => void) => () => { setMenu(false); act(); };
  return (
    <>
      <Button className="min-w-[7.25rem] justify-center" variant={drafts.length ? "outline" : "primary"} disabled={reviewed || stale} onClick={() => void usePrReview.getState().markReviewed()} title={stale ? "Refresh to see the latest changes first" : "Remember this state; later agent changes show as new"} data-testid="review-mark-reviewed">
        {reviewed ? "Reviewed" : "Mark reviewed"}
      </Button>
      {drafts.length > 0 && (
        <Button
          variant="primary"
          onClick={async () => {
            if (await sendReview(id)) {
              useApp.getState().select(id);
              useApp.getState().setView("workspace");
            }
          }}
          data-testid="review-send-agent"
        >
          <Send className="size-3.5" /> Send to agent ({drafts.length})
        </Button>
      )}
      <div className="relative">
        <IconButton label="Review actions" aria-haspopup="menu" aria-expanded={menu} data-testid="review-menu" onClick={() => setMenu(!menu)}><Ellipsis className="size-4" /></IconButton>
        {menu && (
          <Menu aria-label="Review actions" onDismiss={() => setMenu(false)} className="absolute right-0 top-9 z-30 w-52 rounded-[14px] bg-raised p-1.5 shadow-pop">
            <Button role="menuitem" className={item} onClick={pick(() => (useApp.getState().select(id), useApp.getState().setView("workspace")))}>
              <MessageSquareText className="size-4" /> Open chat
            </Button>
            <Button role="menuitem" className={item} onClick={pick(onReload)}>
              <RefreshCw className={cn("size-4", loading && "animate-spin")} /> Reload
            </Button>
            {drafts.length > 0 && <Button role="menuitem" className={item} onClick={pick(() => void discardReview(id))}><Trash2 className="size-4" /> Discard comments</Button>}
          </Menu>
        )}
      </div>
    </>
  );
}

const VERDICTS: { v: ReviewVerdict; label: string; hint: string }[] = [
  { v: "COMMENT", label: "Comment", hint: "General feedback without explicit approval." },
  { v: "APPROVE", label: "Approve", hint: "Give your approval to merge these changes." },
  { v: "REQUEST_CHANGES", label: "Request changes", hint: "Feedback that must be addressed before merging." },
];

function SubmitReview({ pr, variant }: { opened: Opened; pr: PrDetail; variant: "primary" | "outline" }) {
  // Your pending review lives on GitHub, so it is also visible (to you) on github.com.
  const drafts = pr.pendingReview?.comments ?? [];
  const busy = usePrReview((s) => s.busy);
  const error = usePrReview((s) => s.error);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [verdict, setVerdict] = useState<ReviewVerdict>("COMMENT");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", off);
    return () => window.removeEventListener("mousedown", off);
  }, [open]);
  const own = pr.viewerDidAuthor;
  const closed = pr.state !== "OPEN";
  const empty = verdict !== "APPROVE" && !body.trim() && !drafts.length;
  const stale = error?.startsWith("stale:");
  const go = async () => {
    if (await usePrReview.getState().submit(verdict, body.trim())) {
      setBody("");
      setVerdict("COMMENT");
      setOpen(false);
    }
  };
  return (
    <div className="relative" ref={ref}>
      <Button variant={variant} onClick={() => setOpen((o) => !o)} disabled={closed} data-testid="review-submit-open">
        Review{drafts.length ? ` (${drafts.length})` : ""} <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <Popover onDismiss={() => setOpen(false)} className="absolute right-0 top-9 z-30 w-[420px] rounded-2xl bg-raised p-4 shadow-pop">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[13px] font-semibold">Finish your review</span>
            <span className="text-[12px] text-mute tabular-nums">
              {drafts.length} pending comment{drafts.length === 1 ? "" : "s"}
              {pr.pendingReview && (
                <button className="ml-2 underline underline-offset-2 hover:text-bad" onClick={async () => (await usePrReview.getState().discardPending()) && setOpen(false)} data-testid="review-discard-pending">
                  Discard
                </button>
              )}
            </span>
          </div>
          <textarea
            autoFocus
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") setOpen(false);
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !empty) void go();
            }}
            rows={5}
            placeholder="Leave a summary (Markdown)"
            className="selectable w-full resize-y rounded-lg bg-bg px-2.5 py-1.5 text-[13px]"
          />
          <div className="mt-2 space-y-1">
            {VERDICTS.map(({ v, label, hint }) => {
              const disabled = own && v !== "COMMENT";
              return (
                <label key={v} className={cn("flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5", verdict === v ? "bg-raised" : "hover:bg-hover", disabled && "pointer-events-none opacity-40")}>
                  <input type="radio" name="verdict" checked={verdict === v} disabled={disabled} onChange={() => setVerdict(v)} className="mt-[3px] accent-[var(--fg)]" />
                  <span>
                    <span className={cn("block text-[12.5px] font-medium", v === "APPROVE" && "text-ok", v === "REQUEST_CHANGES" && "text-fg")}>{label}</span>
                    <span className="block text-[12px] text-mute">{disabled ? "You can't do this on your own pull request." : hint}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {error && (
            <div className="mt-2 rounded-lg bg-bg px-2.5 py-1.5 text-[12px] text-bad">
              {stale ? "New commits were pushed since you loaded this PR. Reload to see them; your pending comments are kept." : error}
              {stale && (
                <button className="ml-2 font-medium underline underline-offset-2" onClick={() => (usePrReview.setState({ error: null }), void usePrReview.getState().reload())}>
                  Reload
                </button>
              )}
            </div>
          )}
          <div className="mt-3 flex justify-end gap-1.5">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={empty || busy === "submit"} onClick={() => void go()} data-testid="review-submit">
              {busy === "submit" ? "Submitting…" : "Submit review"}
            </Button>
          </div>
        </Popover>
      )}
    </div>
  );
}
