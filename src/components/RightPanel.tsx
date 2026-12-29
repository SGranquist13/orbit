import { PreviewPanel } from "./PreviewPanel";
import { REMOTE_NOTE } from "./TargetBadge";
import { StackSection } from "./StackPanel";
import { usePreview } from "../stores/preview";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { bufferKey, useCode } from "../stores/code";
import { openLink, showInFolder } from "../lib/openExternal";
import {
  Archive,
  Check,
  CircleDot,
  FolderOpen,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  LoaderCircle,
  RefreshCw,
  ScanSearch,
  Rocket,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { reviewBugCount } from "../lib/attention";
import { archiveWithWorktree } from "../lib/archive";
import { mergeLabel, mergeQuestion } from "../lib/merge";
import { confirmAction } from "../lib/confirm";
import type { AutoAddressMode, PrStatus, ReviewFinding, Workspace } from "../lib/ipc";
import { api } from "../lib/ipc";
import { conflictLine } from "../lib/forecast";
import { diffTotals, useApp } from "../stores/app";
import { Button, DiffStat, cn } from "./ui";

export function RightPanel({ ws }: { ws: Workspace }) {
  const preview = usePreview(s => !!s.tabs[ws.id]);
  const keyLabel = useKeybindingLabels();
  const files = useApp((s) => s.changes[ws.id]);
  const repo = useApp((s) => s.repos.find((r) => r.id === ws.repoId));
  const totals = diffTotals(files);
  const overlaps = useApp((s) => s.overlaps);
  const workspaces = useApp((s) => s.workspaces);
  const nChanges = files?.length ?? 0;
  const forecast = useApp((s) => s.forecast);
  useEffect(() => {
    void useApp.getState().refreshOverlaps();
    void useApp.getState().refreshForecast();
  }, [ws.id, nChanges]);
  // "Also edited in <workspace>: file, file" for each live workspace touching the same files.
  const alsoEdited = overlaps
    .filter((o) => o.a === ws.id || o.b === ws.id)
    .map((o) => {
      // A real conflict (git simulated the merge) is called out; otherwise the quiet "also edited" line.
      const f = forecast.find((p) => p.conflict && p.exact && ((p.a === o.a && p.b === o.b) || (p.a === o.b && p.b === o.a)));
      return { name: workspaces.find((w) => w.id === (o.a === ws.id ? o.b : o.a))?.name, files: o.files, conflictFiles: f?.conflictFiles ?? null };
    })
    .filter((o) => o.name);

  const archive = async () => {
    const ok = await confirmAction(`Archive "${ws.name}" and delete its worktree?\n\nThe branch ${ws.branch} is kept.`, "Archive");
    if (!ok) return;
    try {
      if (await archiveWithWorktree(ws.id, ws.name)) useApp.getState().removeWorkspace(ws.id);
    } catch (e) {
      useApp.getState().setError(String(e));
    }
  };

  return (
    <aside className={cn("flex h-full shrink-0 flex-col border-l-[1.5px] border-line bg-panel", preview ? "w-[48vw] max-w-[720px]" : "w-[304px]")}>
      <div className="flex h-12 items-center gap-1 px-3" data-tauri-drag-region>
        <button className={cn("label rounded-[3px] px-2 py-1 hover:bg-hover", !preview && "bg-hover text-fg")} aria-pressed={!preview} onClick={() => usePreview.getState().setTab(ws.id, false)}>Ship</button>
        <button disabled={!!ws.targetId} title={ws.targetId ? REMOTE_NOTE : undefined} className={cn("label rounded-[3px] px-2 py-1 hover:bg-hover disabled:pointer-events-none disabled:opacity-40", preview && "bg-hover text-fg")} aria-pressed={preview} onClick={() => usePreview.getState().setTab(ws.id, true)}>Preview</button>
        <span className="flex-1" />
        <Button disabled={!!ws.targetId} onClick={() => void showInFolder(ws.path)} title={ws.targetId ? REMOTE_NOTE : "Open worktree folder"} className="px-1.5">
          <FolderOpen className="size-3.5" />
        </Button>
        <Button onClick={() => void archive()} title="Archive workspace" className="px-1.5">
          <Archive className="size-3.5" />
        </Button>
        <Button onClick={() => useApp.getState().setShipOpen(false)} title={"Close" + (keyLabel("workbench.toggleShip") ? ` (${keyLabel("workbench.toggleShip")})` : "")} className="px-1.5">
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="dither-rule bg-line-strong" />
      {preview ? <PreviewPanel key={ws.id} ws={ws} /> : <>
      <ShipSection ws={ws} />
      <StackSection ws={ws} />
      <ReviewSection ws={ws} />

      <div className="dither-rule bg-line-strong" />
      <div className="flex items-center gap-2 px-4 pb-2 pt-3">
        <span className="label text-fg">Changes</span>
        <span className=" text-[11px] text-mute">{files?.length ?? 0}</span>
        <span className="flex-1" />
        <DiffStat {...totals} />
      </div>
      <div className="flex items-center gap-1.5 px-4 pb-2 text-[11px] text-mute">
        <GitBranch className="size-3" />
        <span className="truncate" title={repo?.baseBranch ?? "main"}>→ {repo?.baseBranch ?? "main"}</span>
      </div>

      {alsoEdited.map((o) =>
        o.conflictFiles ? (
          <p key={o.name} data-testid="forecast-conflict" className="flex items-center gap-1.5 truncate px-4 pb-2 text-[11px] text-bad" title={o.conflictFiles.join(", ")}>
            <span className="size-1.5 shrink-0 rounded-full bg-bad" />
            {conflictLine(o.name!, o.conflictFiles)}
          </p>
        ) : (
          <p key={o.name} className="truncate px-4 pb-2 text-[11px] text-mute" title={o.files.join(", ")}>
            Also edited in {o.name}: {o.files.slice(0, 3).join(", ")}
            {o.files.length > 3 ? ` +${o.files.length - 3}` : ""}
          </p>
        ),
      )}

      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {files?.map((f) => {
          const slash = f.path.lastIndexOf("/");
          return (
            <li key={f.path}><button className="flex h-7 w-full items-center gap-2 rounded-[3px] px-2 text-left hover:bg-hover" title={ws.targetId ? `${f.path} (${REMOTE_NOTE})` : f.path} onClick={() => void (async () => {
              if (ws.targetId) return;
              await useCode.getState().openRoot(ws.path, { workspaceId: ws.id });
              const root = useCode.getState().activeRoot;
              if (!root) return;
              await useCode.getState().openFile(f.path, { preview: false }, root);
              useCode.setState((s) => ({ agentDiff: null, diffTabs: { ...s.diffTabs, [bufferKey(root, f.path)]: "base" } }));
              useApp.getState().setView("code");
            })()}>
              <span className={cn("size-1.5 shrink-0", f.untracked ? "bg-ok" : "bg-warn")} />
              <span className="min-w-0 flex-1 truncate text-[12px]">
                <span className="font-medium text-fg">{f.path.slice(slash + 1)}</span>
                {slash > 0 && <span className="ml-1.5 text-mute">{f.path.slice(0, slash)}</span>}
              </span>
              <DiffStat additions={f.additions} deletions={f.deletions} />
            </button></li>
          );
        })}
        {files && files.length === 0 && <p className="px-2 pt-2 text-[12px] text-mute">No changes yet.</p>}
      </ul>
      </>}
    </aside>
  );
}

function ShipSection({ ws }: { ws: Workspace }) {
  const pr = useApp((s) => s.prs[ws.id]);
  const shipping = useApp((s) => !!s.shipping[ws.id]);
  const problem = useApp(s => s.prErrors[ws.id]);
  const running = ws.status === "running";
  const run = (skill: string) => void useApp.getState().runSkill(ws.id, skill);

  // Poll while checks are in flight; PRs change outside the app too.
  useEffect(() => {
    if (!pr || pr.state !== "OPEN") return;
    const t = window.setInterval(() => void useApp.getState().refreshPr(ws.id), pr.checks.pending > 0 ? 20_000 : 60_000);
    return () => window.clearInterval(t);
  }, [pr, ws.id]);

  // gh says what to do next on its last lines, so the box grows with the message before it scrolls.
  if (problem) return <div className="shrink-0 space-y-2 px-4 py-3">
    <p role="alert" className="selectable max-h-[45vh] overflow-auto whitespace-pre-wrap break-words text-xs text-bad">{problem}</p>
    <Button variant="outline" onClick={() => void useApp.getState().refreshPr(ws.id, true)}>Retry</Button>
  </div>;

  if (pr === undefined) {
    return (
      <div className="flex items-center gap-2 px-4 py-4 text-[12px] text-mute">
        <span className="dither-march h-2 w-8 bg-mute" /> <span className="label">Checking for a PR</span>
      </div>
    );
  }

  if (pr === null) {
    return (
      <div className="space-y-2.5 px-4 py-4">
        <p className="text-[12px] text-mute">No pull request for this branch yet.</p>
        <Button variant="primary" className="w-full justify-center" disabled={running || shipping} onClick={() => void useApp.getState().ship(ws.id)}>
          {shipping ? <LoaderCircle className="size-3.5 animate-spin" /> : <Rocket className="size-3.5" />} {shipping ? "Running checks…" : "Ship: commit, push, draft PR"}
        </Button>
      </div>
    );
  }

  return <PrCard ws={ws} pr={pr} running={running} shipping={shipping} run={run} />;
}

/** "Auto-address: on" with a switch for this workspace's repo (writes the per-repo override). */
function AutoAddressLine({ ws }: { ws: Workspace }) {
  const setting = useApp((s) => s.settings?.autoAddressComments ?? "suggest");
  const [override, setOverride] = useState<AutoAddressMode | null>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setOverride(undefined);
    setError("");
    api.getRepoAutoAddress(ws.repoId).then(m => { if (live) setOverride(m); },
      e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [ws.repoId, retry]);
  if (error) return <div role="alert" className="break-words text-xs text-bad">
    Couldn’t check auto-address. {error} <Button onClick={() => setRetry(n => n + 1)}>Retry</Button>
  </div>;
  if (override === undefined) return <span className="text-xs text-dim">Checking auto-address…</span>;
  const mode = override ?? setting;
  const on = mode === "auto";
  const toggle = () => {
    const next: AutoAddressMode = on ? "suggest" : "auto";
    api.setRepoAutoAddress(ws.repoId, next).then(() => setOverride(next), (e) => useApp.getState().setError(String(e)));
  };
  return (
    <div data-auto-address className="flex items-center gap-2 text-[11.5px] text-mute">
      <span>Auto-address: {on ? "on" : mode === "off" ? "off" : "suggest"}</span>
      <span className="flex-1" />
      <button role="switch" aria-checked={on} aria-label="Auto-address review comments" onClick={toggle} className={cn("h-4 w-7 rounded-full border-[1.5px] border-line-strong p-px transition-colors", on ? "bg-fg" : "bg-transparent")}>
        <span className={cn("block size-2.5 rounded-full transition-transform", on ? "translate-x-3 bg-bg" : "bg-mute")} />
      </button>
    </div>
  );
}

function PrCard({ ws, pr, running, shipping, run }: { ws: Workspace; pr: PrStatus; running: boolean; shipping: boolean; run: (skill: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const open = pr.state === "OPEN";
  const { passed, failed, pending, failing } = pr.checks;
  const conflicting = pr.mergeable === "CONFLICTING";
  const canMerge = open && !pr.isDraft && !conflicting && failed === 0 && pending === 0;
  const mergeMethod = useApp((s) => s.settings?.mergeMethod);

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      useApp.getState().setError(String(e));
    } finally {
      setBusy(null);
      if (key !== "refresh") void useApp.getState().refreshPr(ws.id);
    }
  };

  const StateIcon = pr.state === "MERGED" ? GitMerge : pr.isDraft ? GitPullRequestDraft : GitPullRequest;
  const stateLabel = pr.state === "MERGED" ? "Merged" : pr.state === "CLOSED" ? "Closed" : pr.isDraft ? "Draft" : "Open";
  const stateColor =
    pr.state === "MERGED" ? "text-merged" : pr.state === "CLOSED" ? "text-bad" : pr.isDraft ? "text-mute" : "text-ok";

  return (
    <div className="space-y-3 px-4 py-3.5">
      <div className="flex items-start gap-2">
        <StateIcon className={cn("mt-0.5 size-4 shrink-0", stateColor)} />
        <button onClick={() => void openLink(pr.url)} className="min-w-0 flex-1 text-left" title="Open on GitHub">
          <span className="line-clamp-2 text-[13px] font-semibold leading-snug text-fg hover:underline">{pr.title}</span>
          <span className=" text-[11px] text-mute">
            #{pr.number} · <span className={stateColor}>{stateLabel}</span>
          </span>
        </button>
        <button
          onClick={() => void act("refresh", () => useApp.getState().refreshPr(ws.id, true))}
          title="Refresh"
          className="text-mute hover:text-fg"
        >
          <RefreshCw className={cn("size-3.5", busy === "refresh" && "animate-spin")} />
        </button>
      </div>

      {open && (
        <div className="space-y-1.5 rounded-[4px] border-[1.5px] border-line-strong bg-bg px-3 py-2 text-[11.5px] font-medium">
          <div className="flex items-center gap-3 tabular-nums">
            {passed + failed + pending === 0 ? (
              <span className="text-mute">No checks</span>
            ) : (
              <>
                <span className="flex items-center gap-1 text-ok"><Check className="size-3" />{passed}</span>
                {failed > 0 && <span className="flex items-center gap-1 text-bad"><X className="size-3" />{failed}</span>}
                {pending > 0 && <span className="flex items-center gap-1 text-warn"><CircleDot className="size-3 animate-pulse-dot" />{pending}</span>}
              </>
            )}
            <span className="flex-1" />
            {pr.reviewDecision === "APPROVED" && <span className="text-ok">approved</span>}
            {pr.reviewDecision === "CHANGES_REQUESTED" && <span className="text-warn">changes requested</span>}
          </div>
          {failing.length > 0 && <p className="truncate text-bad/90">Failing: {failing.join(", ")}</p>}
          {conflicting && <p className="text-warn">Conflicts with base branch</p>}
        </div>
      )}

      {open && <AutoAddressLine ws={ws} />}

      {open && (
        <div className="grid grid-cols-2 gap-1.5">
          {failed > 0 && <Action icon={<X className="size-3.5" />} label="Fix CI" disabled={running} onClick={() => run("shipkit:fix-ci")} />}
          {conflicting && <Action label="Rebase" disabled={running} onClick={() => run("shipkit:rebase")} />}
          <Action label="Address comments" disabled={running} busy={busy === "comments"} onClick={() => void act("comments", () => api.addressComments(ws.id))} />
          <Action icon={<Rocket className="size-3.5" />} label={shipping ? "Running checks…" : "Push updates"} busy={shipping} disabled={running || shipping} onClick={() => void useApp.getState().ship(ws.id)} />
          {pr.isDraft && (
            <Action
              label="Ready for review"
              busy={busy === "ready"}
              onClick={() => void act("ready", () => api.markPrReady(ws.id, pr.number))}
            />
          )}
          <Action
            primary
            icon={<GitMerge className="size-3.5" />}
            label={mergeLabel(mergeMethod)}
            disabled={!canMerge}
            busy={busy === "merge"}
            title={canMerge ? undefined : "Needs: ready for review, green checks, no conflicts"}
            onClick={async () => {
              if (await confirmAction(mergeQuestion(mergeMethod, pr.number), "Merge")) {
                void act("merge", async () => {
                  const out = await api.mergePr(ws.id, pr.number);
                  // Orbit archived the workspace and removed its worktree.
                  if (out?.archived) useApp.getState().removeWorkspace(ws.id);
                });
              }
            }}
          />
        </div>
      )}
    </div>
  );
}

function Action({
  label,
  icon,
  primary,
  busy,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon?: React.ReactNode; primary?: boolean; busy?: boolean }) {
  return (
    // A second click while the first is on its way would send or merge twice.
    <Button variant={primary ? "primary" : "outline"} className="justify-center px-2 text-[11.5px]" {...props} disabled={busy || props.disabled}>
      {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : icon}
      {label}
    </Button>
  );
}

const SEVERITY_TONE: Record<ReviewFinding["severity"], string> = { bug: "text-bad", risk: "text-warn", nit: "text-mute" };

/** The AI review of the shipped branch: findings to send back to the agent or post on the PR. */
function ReviewSection({ ws }: { ws: Workspace }) {
  const pr = useApp((s) => s.prs[ws.id]);
  const state = useApp((s) => s.reviews[ws.id]);
  const mode = useApp((s) => s.settings?.reviewOnShip ?? "off");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const review = state?.review ?? null;
  const running = state?.status === "running";
  const openPr = pr?.state === "OPEN";
  const stale = !!review && !!pr && review.prNumber !== pr.number;

  useEffect(() => {
    setPicked(new Set(review?.findings.flatMap((f, i) => (f.severity === "bug" ? [i] : [])) ?? []));
  }, [review?.headSha, review?.createdAt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!openPr && !review) return null;

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      useApp.getState().setError(String(e));
    } finally {
      setBusy(null);
    }
  };
  const openAt = async (f: ReviewFinding) => {
    await useCode.getState().openRoot(ws.path, { workspaceId: ws.id });
    const root = useCode.getState().activeRoot;
    if (!root) return;
    await useCode.getState().openFileAt(f.path, { line: f.line, start: 0, end: 0 }, root);
    useApp.getState().setView("code");
  };
  const toggle = (i: number) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(i)) n.add(i);
      return n;
    });
  const bugs = reviewBugCount(review);

  return (
    <>
      <div className="dither-rule bg-line-strong" />
      <section className="max-h-[42%] shrink-0 space-y-2.5 overflow-y-auto px-4 py-3.5" aria-label="Review">
        <div className="flex items-center gap-2">
          <span className="label text-fg">Review</span>
          {review && <span className="text-[11px] text-mute">{review.findings.length}</span>}
          {bugs > 0 && <span className="text-[11px] font-medium text-bad">{bugs} bug{bugs === 1 ? "" : "s"}</span>}
          <span className="flex-1" />
          <Button
            variant="outline"
            className="px-2 text-[11.5px]"
            disabled={running || ws.status === "running" || !openPr}
            title={openPr ? "Read-only AI review of this branch against its base" : "Needs an open pull request"}
            onClick={() => void useApp.getState().runReview(ws.id)}
          >
            {running ? <LoaderCircle className="size-3.5 animate-spin" /> : <ScanSearch className="size-3.5" />}
            {running ? "Reviewing…" : review ? "Run again" : "Run review"}
          </Button>
        </div>
        {running && <div className="dither-march h-2 w-full bg-run" />}
        {state?.status === "failed" && state.error && <p className="text-[11.5px] text-bad">{state.error}</p>}
        {!review && !running && state?.status !== "failed" && (
          <p className="text-[12px] text-mute">
            {mode === "off" ? "Run a review on demand, or turn on Review after Ship in Settings > Git." : "Runs automatically after Ship."}
          </p>
        )}
        {review && (
          <>
            <p className="text-[12px] leading-snug text-dim">{review.summary}</p>
            {stale && <p className="text-[11px] text-warn">This review is for an earlier pull request.</p>}
            {review.findings.length === 0 && <p className="text-[12px] text-mute">No findings.</p>}
            <ul className="space-y-2">
              {review.findings.map((f, i) => (
                <li key={`${f.path}:${f.line}:${i}`} className="flex gap-2">
                  <input
                    type="checkbox"
                    className="mt-1 shrink-0"
                    aria-label={`Select finding: ${f.title}`}
                    checked={picked.has(i)}
                    onChange={() => toggle(i)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-1.5">
                      <span className={cn("label shrink-0", SEVERITY_TONE[f.severity])}>{f.severity}</span>
                      <span className="min-w-0 text-[12px] font-medium text-fg">{f.title}</span>
                    </div>
                    <button
                      className="block max-w-full truncate font-mono text-[11px] text-mute hover:text-fg hover:underline"
                      title="Open in the Code view"
                      onClick={() => void openAt(f)}
                    >
                      {f.path}:{f.line}
                    </button>
                    <p className="mt-0.5 text-[11.5px] leading-snug text-dim">{f.body}</p>
                  </div>
                </li>
              ))}
            </ul>
            {review.findings.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5">
                <Action
                  label={`Send to agent${picked.size ? ` (${picked.size})` : ""}`}
                  disabled={picked.size === 0 || ws.status === "running" || !!busy}
                  busy={busy === "send"}
                  onClick={() => void act("send", () => api.sendFindingsToAgent(ws.id, [...picked].sort((a, b) => a - b)))}
                />
                <Action
                  label="Post to PR"
                  disabled={!openPr || stale || !!busy}
                  busy={busy === "post"}
                  title="Posts the summary and every finding as a review comment on the pull request"
                  onClick={() => void act("post", () => api.postReview(ws.id))}
                />
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
