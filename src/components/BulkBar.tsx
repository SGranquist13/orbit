import { useEffect, useMemo, useState } from "react";
import { BULK_LABEL, bulkEligible, type BulkAction } from "../lib/board";
import { useApp } from "../stores/app";
import { reasonOf, runBulk, useBulkRun } from "../stores/bulk";
import { Button, cn } from "./ui";

const ACTIONS: BulkAction[] = ["message", "sync", "ship", "archive", "dismiss"];

/** Bottom bar for the workspaces picked on the board or in the sidebar; Esc clears the pick. */
export function BulkBar() {
  const bulk = useApp((s) => s.bulk);
  const composer = useApp((s) => s.bulkComposer);
  const workspaces = useApp((s) => s.workspaces);
  const changes = useApp((s) => s.changes);
  const prs = useApp((s) => s.prs);
  const summaries = useApp((s) => s.summaries);
  const progress = useBulkRun((s) => s.progress);
  const [text, setText] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || useApp.getState().bulk.length === 0) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (useBulkRun.getState().progress?.running) return;
      useApp.getState().clearBulk();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // How many of the picked workspaces each action applies to.
  const counts = useMemo(() => {
    const state = useApp.getState();
    const picked = bulk.map((id) => workspaces.find((w) => w.id === id)).filter((w) => !!w);
    return Object.fromEntries(
      ACTIONS.map((a) => [a, picked.filter((w) => bulkEligible(a, w!, { changedFiles: changes[w!.id]?.length ?? 0, pr: prs[w!.id], reason: reasonOf(state, w!) }).ok).length]),
    ) as Record<BulkAction, number>;
    // reasonOf reads the whole store; summaries stands in for the activity that changes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bulk, workspaces, changes, prs, summaries]);

  if (bulk.length < 2 && !composer && !progress) return null;
  const running = !!progress?.running;
  const send = () => {
    const body = text.trim();
    if (!body) return;
    setText("");
    // A workspace that did not get it stays selected, so keep the words to send again.
    void runBulk("message", body).then(() => {
      if (useBulkRun.getState().progress?.failures.length) setText((current) => current || body);
    });
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4" data-testid="bulk-bar">
      <div className="pointer-events-auto w-full max-w-[640px] rounded-[6px] border-[1.5px] border-line-strong bg-panel p-2.5 shadow-hard">
        {composer && !running && (
          <div className="mb-2 space-y-2">
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
                if (e.key === "Escape") useApp.getState().setBulkComposer(false);
              }}
              rows={3}
              placeholder={`Send the same message to ${bulk.length} workspace${bulk.length === 1 ? "" : "s"}`}
              aria-label="Message all"
              className="w-full resize-none rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 py-1.5 text-[12.5px] text-fg placeholder:text-mute focus:outline-none"
            />
            <div className="flex items-center gap-2">
              <Button variant="primary" disabled={!text.trim()} onClick={send}>Send to {bulk.length}</Button>
              <Button onClick={() => useApp.getState().setBulkComposer(false)}>Cancel</Button>
              <span className="text-[11px] text-mute">Ctrl+Enter sends. Running agents get it mid-turn.</span>
            </div>
          </div>
        )}
        {progress && (
          <div className="mb-2 space-y-1 text-[12px]" data-testid="bulk-progress">
            <div className="flex items-center gap-2">
              <span className="font-medium text-fg">{BULK_LABEL[progress.action]}</span>
              <span className="tabular-nums text-dim">{progress.done} of {progress.total} done</span>
              {progress.running && (
                <span className="h-1 w-20 bg-line" aria-hidden>
                  <span className="block h-full bg-run" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
                </span>
              )}
              {!progress.running && <Button className="ml-auto" onClick={() => useBulkRun.getState().close()}>Close</Button>}
            </div>
            {progress.failures.map((f) => (
              <p key={f.name} className="truncate text-bad" title={f.error}>{f.name}: {f.error}</p>
            ))}
            {progress.skipped.map((f) => (
              <p key={f.name} className="truncate text-mute">{f.name}: skipped ({f.reason})</p>
            ))}
          </div>
        )}
        {bulk.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[12px] font-medium tabular-nums text-fg">{bulk.length} selected</span>
            {ACTIONS.map((a) => (
              <Button
                key={a}
                variant="outline"
                disabled={running || counts[a] === 0}
                title={counts[a] === bulk.length ? undefined : `${counts[a]} of ${bulk.length} apply`}
                onClick={() => (a === "message" ? useApp.getState().setBulkComposer(true) : void runBulk(a))}
                className={cn(a === "archive" && "text-bad")}
              >
                {BULK_LABEL[a]}
                {counts[a] > 0 && counts[a] < bulk.length && <span className="tabular-nums text-mute">{counts[a]}</span>}
              </Button>
            ))}
            <Button className="ml-auto" disabled={running} onClick={() => useApp.getState().clearBulk()} title="Esc">Clear</Button>
          </div>
        )}
      </div>
    </div>
  );
}
