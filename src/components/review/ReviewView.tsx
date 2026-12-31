import { ChevronLeft, ChevronRight, Code2, Columns2, Eye, LoaderCircle, Rows2, Space, WrapText, Check, PanelLeft, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp } from "../../stores/app";
import { rangeShas, usePrReview, type Range } from "../../stores/prReview";
import type { PrDetail } from "../../lib/ipc";
import { isImage, isRich } from "./RichDiff";
import { Button, EmptyState, ErrorState, IconButton, PageHeader, cn, Menu } from "../ui";
import { Conversation } from "./Conversation";
import { FileTree, StatusLetter } from "./FileTree";
import { ReviewDiff } from "./ReviewDiff";
import { ReviewHeader, refreshReview } from "./ReviewHeader";
import { ReviewQueue, ReviewRefresh } from "./ReviewQueue";
import { DiffStat } from "../ui";

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** The Review view: a queue of local workspaces and GitHub PRs, and a careful file-by-file review of one. */
export function ReviewView() {
  const { opened, loading, error, file, tab, stale } = usePrReview();
  const [showQueue, setShowQueue] = useState(false);
  const [showFiles, setShowFiles] = useState(true);
  useEffect(() => { setShowQueue(false); }, [opened]);
  const settings = useApp((s) => s.settings);
  const layout = usePrReview((s) => s.layout) ?? settings?.reviewDiffLayout ?? "unified";
  const wrap = usePrReview((s) => s.wrap) ?? settings?.reviewWrapLines ?? false;
  const context = settings?.reviewContextLines ?? 3;
  const hideWhitespace = usePrReview((s) => s.hideWhitespace) ?? settings?.reviewHideWhitespace ?? false;
  const preview = usePrReview((s) => s.preview);
  const rangeView = usePrReview((s) => s.rangeView);
  const range = usePrReview((s) => s.range);
  // A range has its own file list; viewed marks always come from the whole PR.
  const files = rangeView ? rangeView.files.map((f) => ({ ...f, viewed: opened?.files.find((x) => x.path === f.path)?.viewed ?? false })) : (opened?.files ?? []);
  const current = files.find((f) => f.path === file) ?? null;

  // Look again when the app re-reads this workspace's changes (tool results, turn ends, rewinds) and when
  // the window comes back from an outside editor. A failed look changes nothing; "Mark reviewed" checks again.
  useEffect(() => {
    const check = () => void usePrReview.getState().checkFresh().catch(() => {});
    check();
    window.addEventListener("focus", check);
    const unsubscribe = useApp.subscribe((s, prev) => {
      const id = usePrReview.getState().opened?.local?.workspaceId;
      if (id && s.changes[id] !== prev.changes[id]) check();
    });
    return () => {
      window.removeEventListener("focus", check);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useApp.getState().paletteOpen || e.defaultPrevented || typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const s = usePrReview.getState();
      if (!s.opened) return;
      if (e.key === "]") s.step(1);
      else if (e.key === "[") s.step(-1);
      else if (e.key === "v" && s.file) s.setViewed(s.file, !s.opened.files.find((f) => f.path === s.file)?.viewed);
      else if (e.key === "w") s.setHideWhitespace(!(s.hideWhitespace ?? useApp.getState().settings?.reviewHideWhitespace ?? false));
      else if (e.key === "o" && s.file) void s.openInCode(s.file);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="@container/review flex min-w-0 flex-1 flex-col bg-bg" data-view="review">
      <PageHeader title="Review"><ReviewRefresh /></PageHeader>
      <div className="flex min-h-0 flex-1">
      <div className={cn("flex shrink-0 flex-col", opened && (showQueue ? "@max-[1060px]/review:flex-1" : "@max-[1060px]/review:hidden"))}>
        {opened && <Button className="m-2 self-start @min-[1060px]/review:hidden" onClick={() => setShowQueue(false)}>Back to changes</Button>}
        <ReviewQueue />
      </div>
      <main className={cn("@container/detail flex min-w-0 flex-1 flex-col", opened && showQueue && "@max-[1060px]/review:hidden")}>
        {!opened ? (
          <Empty loading={loading} error={error} />
        ) : (
          <>
            <ReviewHeader opened={opened} leading={<Button className="@min-[1060px]/review:hidden" onClick={() => setShowQueue(true)}>Review queue</Button>} />
            {stale && (
              <div role="status" className="mx-4 mb-2 flex shrink-0 items-center gap-3 rounded-2xl bg-panel px-4 py-2 text-[13px]" data-testid="review-stale">
                This changed since you opened it.
                <Button variant="outline" onClick={() => void refreshReview()}>Refresh</Button>
              </div>
            )}
            {error && <div className="selectable mx-4 mb-2 rounded-2xl bg-panel px-4 py-2 text-[13px] text-bad">{error.startsWith("stale:") ? "New commits were pushed since you loaded this PR. Reload to see them." : error}</div>}
            {opened.pr && (
              <div className="flex h-9 shrink-0 items-end gap-4 border-b border-line px-4">
                <Tab active={tab === "files"} onClick={() => usePrReview.getState().setTab("files")} count={opened.files.length}>Files</Tab>
                <Tab active={tab === "conversation"} onClick={() => usePrReview.getState().setTab("conversation")} count={opened.pr.comments.length + opened.pr.reviews.filter((r) => r.body.trim()).length}>
                  Conversation
                </Tab>
              </div>
            )}
            {opened.pr && tab === "conversation" ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <Conversation pr={opened.pr} />
              </div>
            ) : opened.files.length === 0 ? (
              <div className="grid flex-1 place-items-center text-[12.5px] text-mute">No changes to review.</div>
            ) : (
              <div className="flex min-h-0 flex-1">
                <div className={cn("flex w-[216px] shrink-0 flex-col bg-panel @min-[900px]/detail:w-[272px]", !showFiles && "hidden")}>
                  {opened.pr && opened.pr.commits.length > 0 && <RangePicker pr={opened.pr} range={range} />}
                  <div className="min-h-0 flex-1">
                    <FileTree opened={opened} files={files} selected={file} />
                  </div>
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  {current && (
                    <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 px-3 py-1">
                      <StatusLetter status={current.status} />
                      <code className="selectable min-w-0 flex-1 basis-32 break-all font-mono text-[12px] text-fg" title={current.path}>
                        {current.previousPath && <span className="text-mute">{current.previousPath} → </span>}
                        {current.path}
                      </code>
                      <DiffStat additions={current.additions} deletions={current.deletions} />
                      <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-dim hover:text-fg" title="Toggle viewed (V)">
                        <input type="checkbox" checked={current.viewed} onChange={(e) => usePrReview.getState().setViewed(current.path, e.target.checked)} className="accent-[var(--fg)]" data-testid="review-viewed" />
                        Viewed
                      </label>
                      <div className="ml-auto flex flex-wrap items-center gap-1">
                      <Seg onClick={() => void usePrReview.getState().openInCode(current.path)} title={current.status === "removed" ? "Deleted in this change" : "Open in Code (O)"} disabled={current.status === "removed"}>
                        <Code2 className="size-3.5" />
                      </Seg>
                      <Seg onClick={() => usePrReview.getState().step(-1)} title="Previous file ([)"><ChevronLeft className="size-3.5" /></Seg>
                      <Seg onClick={() => usePrReview.getState().step(1)} title="Next file (])"><ChevronRight className="size-3.5" /></Seg>
                      <ViewMenu>
                        {(item) => (
                          <>
                            {item("Show file list", <PanelLeft className="size-4" />, showFiles, () => setShowFiles(!showFiles))}
                            {isRich(current.path) && item("Show rendered", <Eye className="size-4" />, preview, () => usePrReview.getState().setPreview(!preview))}
                            {!isImage(current.path) && item("Hide whitespace changes (W)", <Space className="size-4" />, hideWhitespace, () => usePrReview.getState().setHideWhitespace(!hideWhitespace))}
                            {item("Unified", <Rows2 className="size-4" />, layout === "unified", () => usePrReview.getState().setLayout("unified"))}
                            {item("Split", <Columns2 className="size-4" />, layout === "split", () => usePrReview.getState().setLayout("split"))}
                            {item("Wrap lines", <WrapText className="size-4" />, wrap, () => usePrReview.getState().setWrap(!wrap))}
                          </>
                        )}
                      </ViewMenu>
                      </div>
                    </div>
                  )}
                  <div className="min-h-0 flex-1 overflow-auto">
                    {current && <ReviewDiff key={`${opened.key}:${current.path}`} opened={opened} file={current} layout={layout} wrap={wrap} context={context} hideWhitespace={hideWhitespace} preview={preview} rangeView={rangeView} />}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>
      </div>
    </div>
  );
}

function Tab({ active, onClick, count, children }: { active: boolean; onClick: () => void; count: number; children: React.ReactNode }) {
  return (
    <button aria-pressed={active} onClick={onClick} className={cn("-mb-[1.5px] flex h-9 items-center gap-1.5 border-b-[1.5px] px-0.5 text-[12.5px] font-medium", active ? "border-fg text-fg" : "border-transparent text-mute hover:text-fg")}>
      {children}
      <span className="text-[12px] tabular-nums text-mute">{count}</span>
    </button>
  );
}

/** How the diff is shown: set once, so out of the way. */
function ViewMenu({ children }: { children: (item: (label: string, icon: React.ReactNode, on: boolean, act: () => void) => React.ReactNode) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const item = (label: string, icon: React.ReactNode, on: boolean, act: () => void) => (
    <Button role="menuitemcheckbox" aria-checked={on} title={label} className="w-full justify-start" onClick={() => { setOpen(false); act(); }}>
      {icon} {label} {on && <Check className="ml-auto size-4" />}
    </Button>
  );
  return (
    <div className="relative">
      <IconButton label="View options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal className="size-3.5" /></IconButton>
      {open && (
        <Menu aria-label="View options" onDismiss={() => setOpen(false)} className="absolute right-0 top-9 z-30 w-64 rounded-[14px] bg-raised p-1.5 shadow-pop">{children(item)}</Menu>
      )}
    </div>
  );
}

function Seg({ active, onClick, title, disabled, children }: { active?: boolean; onClick: () => void; title: string; disabled?: boolean; children: React.ReactNode }) {
  return (
    <IconButton onClick={onClick} label={title} title={title} aria-pressed={active} disabled={disabled} className={cn("grid size-7 place-items-center rounded-lg disabled:opacity-40", active ? "bg-raised text-fg" : "text-mute hover:bg-hover hover:text-fg")}>
      {children}
    </IconButton>
  );
}

/** All changes, only what's new since your last review, or one commit. */
function RangePicker({ pr, range }: { pr: PrDetail; range: Range }) {
  const since = rangeShas(pr, { kind: "since" });
  const value = range.kind === "commit" ? `commit:${range.oid}` : range.kind;
  const pick = (v: string) =>
    void usePrReview.getState().setRange(v === "all" ? { kind: "all" } : v === "since" ? { kind: "since" } : { kind: "commit", oid: v.slice(7) });
  return (
    <div className="px-3 pt-2.5">
      <select
        value={value}
        onChange={(e) => pick(e.target.value)}
        aria-label="Changes to show"
        data-testid="review-range"
        className="h-8 w-full rounded-lg bg-raised px-2 text-[13px] text-fg"
      >
        <option value="all">All changes ({pr.commits.length} commit{pr.commits.length === 1 ? "" : "s"})</option>
        {since && <option value="since">{since.label}</option>}
        <optgroup label="One commit">
          {pr.commits.map((c) => (
            <option key={c.oid} value={`commit:${c.oid}`}>
              {c.oid.slice(0, 7)} {c.message}
            </option>
          ))}
        </optgroup>
      </select>
      {range.kind === "since" && <p className="mt-1.5 text-[11px] text-mute">Only what changed after the commit you last reviewed.</p>}
    </div>
  );
}

function Empty({ loading, error }: { loading: boolean; error: string | null }) {
  return (
    <div className="grid flex-1 place-items-center" data-tauri-drag-region>
      {loading ? (
        <LoaderCircle className="size-4 animate-spin text-mute" />
      ) : (
        <EmptyState>
          <p>Choose local changes or a pull request to review.</p>
          {error && <ErrorState>{error}</ErrorState>}
        </EmptyState>
      )}
    </div>
  );
}
