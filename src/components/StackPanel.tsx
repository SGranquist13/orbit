import { openLink } from "../lib/openExternal";
import { ArrowDown, ArrowUp, ExternalLink, Layers, LoaderCircle, Plus, RefreshCw, X } from "lucide-react";
import { useEffect } from "react";
import type { StackFile, StackLayer, Workspace } from "../lib/ipc";
import { addLayer, checksTone, layerState, moveFile, moveLayer, planProblem, removeLayer, renameLayer, shouldSuggestStack, stackSummary } from "../lib/stacks";
import { diffTotals, useApp } from "../stores/app";
import { useStacks } from "../stores/stacks";
import { Button, cn } from "./ui";

const STATE_TONE: Record<ReturnType<typeof layerState>, string> = { merged: "text-merged", closed: "text-bad", draft: "text-mute", open: "text-ok", pending: "text-mute" };
const CHECK_TONE = { bad: "bg-bad", run: "bg-run", ok: "bg-ok", none: "bg-line-strong" } as const;

/** Splits a big change into a stack of small PRs, and shows the stack once it exists. */
export function StackSection({ ws }: { ws: Workspace }) {
  const stack = useStacks((s) => s.stacks[ws.id]);
  const draft = useStacks((s) => s.drafts[ws.id]);
  const planning = useStacks((s) => !!s.planning[ws.id]);
  const busy = useStacks((s) => s.busy[ws.id]);
  const threshold = useApp((s) => s.settings?.stackSuggestLines ?? 400);
  const files = useApp((s) => s.changes[ws.id]);
  const lines = diffTotals(files);
  const changed = lines.additions + lines.deletions;
  const running = ws.status === "running";

  useEffect(() => {
    void useStacks.getState().load(ws.id);
    const t = window.setInterval(() => void useStacks.getState().load(ws.id), 60_000);
    return () => window.clearInterval(t);
  }, [ws.id]);

  if (stack) return <StackView ws={ws} layers={stack.layers} base={stack.base} note={stack.state === "needsRebase" ? stack.note : null} busy={busy} summary={stackSummary(stack)} />;
  if (draft) return <PlanEditor ws={ws} busy={busy === "create"} />;
  if (!shouldSuggestStack(changed, threshold, false)) return null;
  return (
    <>
      <div className="dither-rule bg-line-strong" />
      <section className="shrink-0 space-y-2 px-4 py-3.5" aria-label="Stack">
        <p className="text-[12px] text-mute">{changed} changed lines. Split it into a stack of small PRs that are reviewed in order.</p>
        <Button variant="outline" className="w-full justify-center text-[11.5px]" disabled={running || planning} onClick={() => void useStacks.getState().plan(ws.id)}>
          {planning ? <LoaderCircle className="size-3.5 animate-spin" /> : <Layers className="size-3.5" />}
          {planning ? "Planning the split..." : "Split into stack"}
        </Button>
      </section>
    </>
  );
}

function StackView({ ws, layers, base, note, busy, summary }: { ws: Workspace; layers: StackLayer[]; base: string; note: string | null; busy?: string; summary: string }) {
  return (
    <>
      <div className="dither-rule bg-line-strong" />
      <section data-stack className="max-h-[40%] shrink-0 space-y-2.5 overflow-y-auto px-4 py-3.5" aria-label="Stack">
        <div className="flex items-center gap-2">
          <span className="label text-fg">Stack</span>
          <span className="text-[11px] text-mute">{summary}</span>
          <span className="flex-1" />
          <button className="text-mute hover:text-fg" title="Refresh the stack" onClick={() => void useStacks.getState().load(ws.id, true)}>
            <RefreshCw className="size-3.5" />
          </button>
        </div>
        <ol className="space-y-1.5">
          {layers.map((l, i) => {
            const st = layerState(l);
            return (
              <li key={l.branch} data-stack-layer className="flex items-start gap-2 text-[12px]">
                <span className="mt-0.5 w-3 shrink-0 text-right tabular-nums text-mute">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-fg" title={l.title}>{l.title}</span>
                  <span className="flex items-center gap-1.5 text-[11px] text-mute">
                    {l.prNumber && <span className="tabular-nums">#{l.prNumber}</span>}
                    <span className={STATE_TONE[st]}>{st}</span>
                    <span className={cn("size-1.5 shrink-0 rounded-full", CHECK_TONE[checksTone(l)])} title={`${l.checksPassed} passed, ${l.checksFailed} failed, ${l.checksPending} pending`} />
                    {l.reviewDecision === "APPROVED" && <span className="text-ok">approved</span>}
                    {l.reviewDecision === "CHANGES_REQUESTED" && <span className="text-warn">changes requested</span>}
                  </span>
                </div>
                {l.url && (
                  <button className="mt-0.5 text-mute hover:text-fg" title="Open on GitHub" onClick={() => void openLink(l.url!)}>
                    <ExternalLink className="size-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ol>
        {note ? (
          <div className="space-y-1.5">
            <p className="text-[11.5px] leading-snug text-warn">Stack needs a rebase. {note}</p>
            <div className="grid grid-cols-2 gap-1.5">
              <Button variant="outline" className="justify-center px-2 text-[11.5px]" disabled={ws.status === "running" || !!busy} onClick={() => void useStacks.getState().resolve(ws.id)}>
                {busy === "resolve" && <LoaderCircle className="size-3.5 animate-spin" />} Ask agent
              </Button>
              <Button variant="outline" className="justify-center px-2 text-[11.5px]" disabled={ws.status === "running" || !!busy} onClick={() => void useStacks.getState().restack(ws.id)}>
                {busy === "restack" && <LoaderCircle className="size-3.5 animate-spin" />} Retry
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[11px] text-mute">
            <span className="min-w-0 flex-1 truncate">Kept on {base} as lower PRs merge.</span>
            <Button variant="outline" className="px-2 text-[11.5px]" disabled={ws.status === "running" || !!busy} onClick={() => void useStacks.getState().restack(ws.id)}>
              {busy === "restack" && <LoaderCircle className="size-3.5 animate-spin" />} Restack now
            </Button>
          </div>
        )}
      </section>
    </>
  );
}

function PlanEditor({ ws, busy }: { ws: Workspace; busy: boolean }) {
  const draft = useStacks((s) => s.drafts[ws.id])!;
  const { layers, files: stats } = draft;
  const paths = stats.map((f) => f.path);
  const statOf = new Map<string, StackFile>(stats.map((f) => [f.path, f]));
  const problem = planProblem(layers, paths);
  const set = (next: typeof layers) => useStacks.getState().setLayers(ws.id, next);

  return (
    <>
      <div className="dither-rule bg-line-strong" />
      <section data-stack-plan className="max-h-[55%] shrink-0 space-y-2.5 overflow-y-auto px-4 py-3.5" aria-label="Split into stack">
        <div className="flex items-center gap-2">
          <span className="label text-fg">Split into stack</span>
          <span className="text-[11px] text-mute">{draft.totalLines} lines</span>
          <span className="flex-1" />
          <button className="text-mute hover:text-fg" title="Cancel" onClick={() => useStacks.getState().discard(ws.id)}>
            <X className="size-3.5" />
          </button>
        </div>
        {draft.fallback && <p className="text-[11.5px] text-mute">The model's split was unusable, so this is one layer per folder.</p>}
        <ol className="space-y-2">
          {layers.map((l, i) => (
            <li key={i} data-plan-layer className="space-y-1 rounded-[4px] border-[1.5px] border-line-strong bg-bg p-2">
              <div className="flex items-center gap-1">
                <span className="w-3 shrink-0 text-right text-[11px] tabular-nums text-mute">{i + 1}</span>
                <input
                  aria-label={`Layer ${i + 1} title`}
                  className="min-w-0 flex-1 bg-transparent text-[12px] font-medium text-fg outline-none"
                  value={l.title}
                  onChange={(e) => set(renameLayer(layers, i, e.target.value))}
                />
                <button className="text-mute hover:text-fg disabled:opacity-30" title="Move up" disabled={i === 0} onClick={() => set(moveLayer(layers, i, -1))}><ArrowUp className="size-3.5" /></button>
                <button className="text-mute hover:text-fg disabled:opacity-30" title="Move down" disabled={i === layers.length - 1} onClick={() => set(moveLayer(layers, i, 1))}><ArrowDown className="size-3.5" /></button>
                <button className="text-mute hover:text-fg disabled:opacity-30" title="Remove layer (files join a neighbour)" disabled={layers.length <= 2} onClick={() => set(removeLayer(layers, i))}><X className="size-3.5" /></button>
              </div>
              {l.body && <p className="pl-4 text-[11px] leading-snug text-mute">{l.body}</p>}
              <ul className="space-y-0.5 pl-4">
                {l.files.map((f) => {
                  const slash = f.lastIndexOf("/");
                  const st = statOf.get(f);
                  return (
                    <li key={f} className="flex items-center gap-1.5 text-[11.5px]" title={f}>
                      <span className="min-w-0 flex-1 truncate text-dim">{f.slice(slash + 1)}{slash > 0 && <span className="ml-1 text-mute">{f.slice(0, slash)}</span>}</span>
                      {st && <span className="shrink-0 tabular-nums text-mute">+{st.additions} -{st.deletions}</span>}
                      <select
                        aria-label={`Layer for ${f}`}
                        className="h-5 shrink-0 rounded-[3px] border border-line-strong bg-panel px-0.5 text-[11px] text-dim"
                        value={i}
                        onChange={(e) => set(moveFile(layers, f, Number(e.target.value)))}
                      >
                        {layers.map((_, k) => <option key={k} value={k}>{k + 1}</option>)}
                      </select>
                    </li>
                  );
                })}
                {l.files.length === 0 && <li className="text-[11.5px] text-warn">Empty: move a file here or remove the layer.</li>}
              </ul>
            </li>
          ))}
        </ol>
        <div className="flex items-center gap-1.5">
          <Button variant="outline" className="px-2 text-[11.5px]" disabled={layers.length >= 6} onClick={() => set(addLayer(layers))}><Plus className="size-3.5" /> Layer</Button>
          <span className="flex-1" />
          <Button variant="primary" className="px-2.5 text-[11.5px]" disabled={!!problem || busy || ws.status === "running"} title={problem ?? "Creates the branches and opens one PR per layer"} onClick={() => void useStacks.getState().create(ws.id)}>
            {busy && <LoaderCircle className="size-3.5 animate-spin" />} {busy ? "Creating..." : `Create ${layers.length} PRs`}
          </Button>
        </div>
        {problem && <p className="text-[11.5px] text-warn">{problem}</p>}
      </section>
    </>
  );
}
