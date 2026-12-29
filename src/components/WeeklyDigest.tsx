import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { insightsApi, type WeeklyDigest, type InsightRun } from "../lib/insights/api";
import { formatCost, formatTokens } from "../lib/transcript";
import { isTauri } from "../lib/env";
import { useApp } from "../stores/app";
import { Button, Dialog, ErrorState, ListRow } from "./ui";
import { openPostmortem } from "./Postmortem";
import { openLink } from "../lib/openExternal";
import { byAxis, plainLabel } from "../lib/plainLabel";

export function DigestInboxItem() {
  const [digest, setDigest] = useState<WeeklyDigest | null>(null);
  const [open, setOpen] = useState(false);
  const refresh = useCallback(() => {
    void insightsApi.digest().then(setDigest).catch((e) => {
      useApp.getState().setError(`Couldn’t load the weekly digest. Reopen Inbox to retry. ${e}`);
    });
  }, []);
  useEffect(() => {
    refresh();
    if (!isTauri()) return;
    let disposed = false;
    let off: (() => void) | undefined;
    void listen("weekly-digest", refresh).then((fn) => {
      if (disposed) fn();
      else off = fn;
    }).catch((e) => {
      if (!disposed) useApp.getState().setError(`Digest updates paused. Reopen Inbox to refresh. ${e}`);
    });
    return () => { disposed = true; off?.(); };
  }, [refresh]);

  if (!digest) return null;
  return (
    <div data-weekly-digest-item className="mt-8">
      <ListRow onClick={() => setOpen(true)} aria-haspopup="dialog" className="min-h-10 flex-wrap rounded-xl px-4">
        <span className="font-medium">Weekly digest</span>
        <span className="text-[12px] text-mute">
          {new Date(digest.generatedAt).toLocaleDateString()} · {digest.merged.length} merged · {digest.waiting.length} waiting
        </span>
      </ListRow>
      {open && <DigestView digest={digest} close={() => setOpen(false)} dismissed={() => { setDigest(null); setOpen(false); }} />}
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function RunList({ rows, postmortem = false }: { rows: InsightRun[]; postmortem?: boolean }) {
  if (!rows.length) return <p className="text-mute">None this week.</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.id} className="space-y-1 py-2">
          <p>{r.name} <span className="text-mute">{r.repo} · {plainLabel(`agent: ${r.agent}`).name}</span></p>
          {r.pr?.url && /^https:\/\//.test(r.pr.url) && (
            <a href={r.pr.url} onClick={(e) => { e.preventDefault(); void openLink(r.pr!.url!); }} className="text-info underline">PR #{r.pr.number}</a>
          )}
          {r.attention && <p className="text-dim">{r.attention}</p>}
          {postmortem && <Button className="-ml-3" onClick={() => openPostmortem(r.id)}>Why did this run go wrong?</Button>}
        </li>
      ))}
    </ul>
  );
}

function DigestView({ digest, close, dismissed }: { digest: WeeklyDigest; close: () => void; dismissed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function dismiss() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await insightsApi.dismissDigest();
      dismissed();
    } catch (e) {
      setError(`The digest is still in Inbox. Try dismissing it again. ${e}`);
      setBusy(false);
    }
  }
  return createPortal(
    <Dialog onDismiss={() => { if (!busy) close(); }} aria-label="Weekly digest" className="fixed inset-0 z-[60] grid place-items-center bg-overlay">
      <article className="flex max-h-[88vh] w-[min(650px,92vw)] flex-col rounded-xl bg-raised text-[13px] shadow-pop">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="text-[15px] font-semibold">Weekly digest</h2>
          <p className="text-[12px] text-mute">Seven days through {new Date(digest.generatedAt).toLocaleDateString()}</p>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto p-5 [overflow-wrap:anywhere]">
          {digest.summary && <p className="whitespace-pre-wrap">{digest.summary}</p>}
          <h3 className="font-medium">Merged</h3>
          <RunList rows={digest.merged} />
          <h3 className="font-medium">Stuck or waiting on you</h3>
          <RunList rows={digest.waiting} postmortem />
          <h3 className="font-medium">Tokens and cost this week</h3>
          {digest.usage.length ? (
            <table className="w-full text-left tabular-nums">
              <caption className="sr-only">Weekly usage by project and agent</caption>
              <thead className="text-[12px] text-mute"><tr>
                <th className="font-medium"><span className="sr-only">Group</span></th>
                <th className="text-right font-medium">Tokens</th>
                <th className="text-right font-medium">Cost</th>
              </tr></thead>
              {byAxis(digest.usage).map(({ group, rows }) => (
                <tbody key={group}>
                  <tr><th colSpan={3} scope="rowgroup" className="pb-1 pt-3 text-[12px] font-medium text-mute">{group}</th></tr>
                  {rows.map((r) => (
                    <tr key={r.label} className="border-t border-line">
                      <td className="py-1">{r.name}</td>
                      <td className="text-right">{formatTokens(r.tokens)}</td>
                      <td className="text-right">{formatCost(r.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          ) : <p className="text-mute">No usage this week.</p>}
          <h3 className="font-medium">Longest-running chats</h3>
          {digest.longest.length ? (
            <ul className="space-y-2">{digest.longest.map((r) => (
              <li key={r.id}>{r.name} <span className="text-mute">
                {r.repo} · {plural(Math.max(0, Math.floor((digest.generatedAt - r.createdAt) / 86_400_000)), "day")}
              </span></li>
            ))}</ul>
          ) : <p className="text-mute">No active chats.</p>}
        </div>
        {error && <ErrorState>{error}</ErrorState>}
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button disabled={busy} onClick={() => void dismiss()}>Dismiss digest</Button>
          <Button autoFocus disabled={busy} variant="primary" onClick={close}>Close</Button>
        </div>
      </article>
    </Dialog>, document.body,
  );
}
