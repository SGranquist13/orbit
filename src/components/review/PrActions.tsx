import { openLink } from "../../lib/openExternal";
import { Button, IconButton, Menu, Popover, cn } from "../ui";
import { Check, Ellipsis, ExternalLink, GitBranch, GitMerge, Plus, RefreshCw, RotateCw, UserPlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MergeMethod, PrDetail } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { usePrReview } from "../../stores/prReview";

type Panel = "merge" | "reviewers";

/** The review button, and everything else about the pull request behind one menu. */
export function PrActions({ pr, review, loading, onReload }: { pr: PrDetail; review: (variant: "primary" | "outline") => React.ReactNode; loading: boolean; onReload: () => void }) {
  const busy = usePrReview((s) => s.busy);
  const ws = useApp((s) => (pr.workspaceId ? s.workspaces.find((w) => w.id === pr.workspaceId) : undefined));
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu && !panel) return;
    const off = (e: MouseEvent) => !root.current?.contains(e.target as Node) && (setMenu(false), setPanel(null));
    window.addEventListener("mousedown", off);
    return () => window.removeEventListener("mousedown", off);
  }, [menu, panel]);
  const open = pr.state === "OPEN";
  const canMerge = open && !pr.isDraft;
  // On your own pull request merging is the next step; on anyone else's it is your review.
  const mergeFirst = canMerge && pr.viewerDidAuthor;
  const item = "w-full justify-start";
  const pick = (act: () => void) => () => { setMenu(false); act(); };
  const toggle = (next: Panel) => () => { setMenu(false); setPanel((p) => (p === next ? null : next)); };
  const n = pr.requestedReviewers.length;
  return (
    <div ref={root} className="relative flex items-center gap-1">
      {review(mergeFirst ? "outline" : "primary")}
      {mergeFirst && (
        <Button variant="primary" disabled={busy === "merge"} onClick={toggle("merge")} title="Merge this pull request" data-testid="review-merge">
          <GitMerge className="size-3.5" /> {busy === "merge" ? "Merging…" : "Merge"}
        </Button>
      )}
      <IconButton label="Pull request actions" aria-haspopup="menu" aria-expanded={menu} data-testid="review-menu" onClick={() => (setPanel(null), setMenu(!menu))}><Ellipsis className="size-4" /></IconButton>
      {menu && (
        <Menu aria-label="Pull request actions" onDismiss={() => setMenu(false)} className="absolute right-0 top-9 z-30 w-56 rounded-[14px] bg-raised p-1.5 shadow-pop">
          {canMerge && !mergeFirst && <Button role="menuitem" className={item} disabled={busy === "merge"} onClick={toggle("merge")} data-testid="review-merge"><GitMerge className="size-4" /> {busy === "merge" ? "Merging…" : "Merge…"}</Button>}
          {open && pr.isDraft && <Button role="menuitem" className={item} title="Mark this draft ready for review" onClick={pick(() => void usePrReview.getState().ready())}><Check className="size-4" /> Ready for review</Button>}
          {open && <Button role="menuitem" className={item} onClick={toggle("reviewers")} data-testid="review-reviewers"><UserPlus className="size-4" /> {n ? `Reviewers (${n})…` : "Reviewers…"}</Button>}
          {ws ? (
            <Button role="menuitem" className={item} onClick={pick(() => (useApp.getState().select(ws.id), useApp.getState().setView("workspace")))} title={`Open the workspace on ${ws.branch}`}>
              <GitBranch className="size-4" /> Workspace
            </Button>
          ) : open && (
            <Button role="menuitem" className={item}
              onClick={pick(() => void usePrReview.getState().checkout())}
              disabled={busy === "checkout" || !pr.localRepoId}
              title={pr.localRepoId ? (pr.isCrossRepository ? "Check out into a workspace (a fork: your commits stay local)" : `Check out ${pr.headRef} into a workspace`) : `Add ${pr.repo} to Orbit to check it out`}
              data-testid="review-checkout"
            >
              <GitBranch className="size-4" /> {busy === "checkout" ? "Checking out…" : "Check out"}
            </Button>
          )}
          <Button role="menuitem" className={item} onClick={pick(() => void openLink(pr.url))}><ExternalLink className="size-4" /> Open on GitHub</Button>
          <Button role="menuitem" className={item} onClick={pick(onReload)}><RefreshCw className={cn("size-4", loading && "animate-spin")} /> Reload</Button>
        </Menu>
      )}
      {panel && (
        <Popover onDismiss={() => setPanel(null)} className="absolute right-0 top-9 z-30 w-[320px] rounded-2xl bg-raised p-4 shadow-pop">
          {panel === "merge" ? <Merge pr={pr} close={() => setPanel(null)} /> : <Reviewers pr={pr} />}
        </Popover>
      )}
    </div>
  );
}

function Reviewers({ pr }: { pr: PrDetail }) {
  const [login, setLogin] = useState("");
  // People who reviewed but aren't requested any more can be asked again.
  const reviewed = [...new Set(pr.reviews.filter((r) => r.state !== "PENDING" && r.author !== pr.viewerLogin && r.author !== pr.author).map((r) => r.author))].filter((a) => !pr.requestedReviewers.includes(a));
  const act = (add: string[], remove: string[] = []) => void usePrReview.getState().requestReviewers(add, remove);
  const n = pr.requestedReviewers.length;
  return (
        <div className="space-y-3 text-[12px]">
          <Group title="Requested">
            {n === 0 && <p className="text-mute">Nobody yet.</p>}
            {pr.requestedReviewers.map((r) => (
              <Person key={r} login={r}>
                <IconBtn title={`Remove ${r}`} onClick={() => act([], [r])}><X className="size-3.5" /></IconBtn>
              </Person>
            ))}
          </Group>
          {reviewed.length > 0 && (
            <Group title="Reviewed">
              {reviewed.map((r) => (
                <Person key={r} login={r}>
                  <IconBtn title={`Re-request a review from ${r}`} onClick={() => act([r])}><RotateCw className="size-3.5" /></IconBtn>
                </Person>
              ))}
            </Group>
          )}
          {pr.suggestedReviewers.length > 0 && (
            <Group title="Suggested">
              {pr.suggestedReviewers.map((r) => (
                <Person key={r} login={r}>
                  <IconBtn title={`Request ${r}`} onClick={() => act([r])}><Plus className="size-3.5" /></IconBtn>
                </Person>
              ))}
            </Group>
          )}
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const v = login.trim().replace(/^@/, "");
              if (v) act([v]), setLogin("");
            }}
          >
            <input
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              onKeyDown={(e) => { if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation(); }}
              placeholder="username or org/team"
              aria-label="Reviewer to request"
              className="h-8 min-w-0 flex-1 rounded-lg bg-bg px-2 text-[13px] placeholder:text-mute"
            />
            <Button variant="outline" type="submit" disabled={!login.trim()}>Request</Button>
          </form>
        </div>
  );
}

const METHODS: { m: MergeMethod; label: string; hint: string }[] = [
  { m: "squash", label: "Squash and merge", hint: "One commit on the base branch" },
  { m: "merge", label: "Create a merge commit", hint: "Keep every commit, plus a merge commit" },
  { m: "rebase", label: "Rebase and merge", hint: "Replay the commits onto the base branch" },
];

function Merge({ pr, close }: { pr: PrDetail; close: () => void }) {
  const settings = useApp((s) => s.settings);
  const [method, setMethod] = useState<MergeMethod>(settings?.mergeMethod ?? "squash");
  const [del, setDel] = useState(settings?.deleteBranchOnMerge ?? false);
  const conflict = pr.mergeable === "CONFLICTING";
  const c = pr.checks;
  const warning = conflict ? "This branch has conflicts with the base branch." : c.failed ? `${c.failed} check${c.failed === 1 ? "" : "s"} failing.` : c.pending ? `${c.pending} check${c.pending === 1 ? "" : "s"} still running.` : pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes were requested." : pr.reviewDecision === "REVIEW_REQUIRED" ? "A review is still required." : null;
  return (
        <div className="space-y-2.5 text-[12px]">
          {warning && <p className={cn("rounded-lg bg-bg px-2.5 py-1.5 text-[12px]", (conflict || c.failed) && "text-bad")}>{warning}</p>}
          <div className="space-y-1">
            {METHODS.map(({ m, label, hint }) => (
              <label key={m} className={cn("flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5", method === m ? "bg-raised" : "hover:bg-hover")}>
                <input type="radio" name="merge-method" checked={method === m} onChange={() => setMethod(m)} className="mt-[3px] accent-[var(--fg)]" />
                <span>
                  <span className="block font-medium">{label}</span>
                  <span className="block text-[11.5px] text-mute">{hint}</span>
                </span>
              </label>
            ))}
          </div>
          {!pr.isCrossRepository && (
            <label className="flex cursor-pointer items-center gap-2 px-2 text-[11.5px] text-dim">
              <input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} className="accent-[var(--fg)]" />
              <span className="min-w-0 [overflow-wrap:anywhere]">Delete <code className="font-mono text-[11px]">{pr.headRef}</code> after merging</span>
            </label>
          )}
          <div className="flex justify-end">
            <Button variant="primary" disabled={conflict} onClick={async () => (await usePrReview.getState().merge(method, del)) && close()} data-testid="review-merge-confirm">
              {METHODS.find((x) => x.m === method)!.label}
            </Button>
          </div>
        </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-mute">{title}</div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function Person({ login, children }: { login: string; children: React.ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2 rounded-lg px-1.5 hover:bg-hover">
      <span className="min-w-0 flex-1 truncate">{login}</span>
      {children}
    </div>
  );
}

function IconBtn({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={title} aria-label={title} className="grid size-6 place-items-center rounded-md text-mute hover:bg-raised hover:text-fg">
      {children}
    </button>
  );
}
