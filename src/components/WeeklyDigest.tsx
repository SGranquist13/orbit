import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { insightsApi, type WeeklyDigest, type InsightRun } from "../lib/insights/api";
import { formatCost, formatTokens } from "../lib/transcript";
import { isTauri } from "../lib/env";
import { useApp } from "../stores/app";
import { Button } from "./ui";
import { openPostmortem } from "./Postmortem";
const errorToApp = (e: unknown) => useApp.getState().setError(String(e));
export function DigestInboxItem() {
  const [digest, setDigest] = useState<WeeklyDigest | null>(null), [open, setOpen] = useState(false);
  const refresh = useCallback(() => { void insightsApi.digest().then(setDigest).catch(errorToApp); }, []);
  useEffect(() => { refresh(); if (!isTauri()) return; let disposed = false; let off: (() => void) | undefined; void listen("weekly-digest", refresh).then(fn => { if (disposed) fn(); else off = fn; }); return () => { disposed = true; off?.(); }; }, [refresh]);
  if (!digest) return null;
  return <div data-weekly-digest-item className="mx-auto max-w-[880px] px-6 py-3"><button className="w-full rounded-[4px] border-[1.5px] border-line-strong bg-panel p-3 text-left hover:bg-hover" onClick={() => setOpen(true)}><span className="text-[13px] font-medium">Weekly digest</span><span className="ml-3 text-[12px] text-mute">{new Date(digest.generatedAt).toLocaleDateString()} / {digest.merged.length} merged / {digest.waiting.length} waiting</span></button>{open && <DigestView digest={digest} close={() => setOpen(false)} dismiss={async () => { try { await insightsApi.dismissDigest(); setDigest(null); setOpen(false); } catch (e) { errorToApp(e); } }} />}</div>;
}
function RunList({ rows, postmortem = false }: { rows: InsightRun[]; postmortem?: boolean }) {
  if (!rows.length) return <p className="text-mute">None this week.</p>;
  return <ul className="space-y-2">{rows.map(r => <li key={r.id} className="space-y-1 border-t border-line py-2"><p>{r.name} <span className="text-mute">{r.repo} / {r.agent}</span></p>{r.pr?.url && /^https:\/\//.test(r.pr.url) && <a href={r.pr.url} target="_blank" rel="noreferrer" className="text-info underline">PR #{r.pr.number}</a>}{r.attention && <p className="text-warn">{r.attention}</p>}{postmortem && <Button variant="outline" onClick={() => openPostmortem(r.id)}>Why did this run go wrong?</Button>}</li>)}</ul>;
}
function DigestView({ digest, close, dismiss }: { digest: WeeklyDigest; close: () => void; dismiss: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onCancel={close} aria-label="Weekly digest" className="m-auto max-h-[85vh] w-[680px] max-w-[95vw] overflow-y-auto rounded-[6px] border-[1.5px] border-line-strong bg-panel p-5 text-fg shadow-hard backdrop:bg-overlay"><article className="space-y-4 text-[13px]"><h2 className="text-[16px] font-medium">Weekly digest</h2><p className="text-mute">Seven days through {new Date(digest.generatedAt).toLocaleString()}</p>{digest.summary && <p className="whitespace-pre-wrap">{digest.summary}</p>}<h3 className="font-medium">Merged</h3><RunList rows={digest.merged} /><h3 className="font-medium">Stuck or waiting on you</h3><RunList rows={digest.waiting} postmortem /><h3 className="font-medium">Tokens and cost this week</h3><table className="w-full text-left tabular-nums"><caption className="sr-only">Weekly usage by repository and agent</caption><thead><tr><th className="font-medium">Group</th><th className="font-medium">Tokens</th><th className="font-medium">Cost</th></tr></thead><tbody>{digest.usage.map(r => <tr key={r.label}><td className="py-1">{r.label}</td><td>{formatTokens(r.tokens)}</td><td>{formatCost(r.cost)}</td></tr>)}</tbody></table><h3 className="font-medium">Three longest-running workspaces</h3><ul className="space-y-2">{digest.longest.map(r => <li key={r.id}>{r.name} <span className="text-mute">{r.repo} / {Math.max(0, Math.floor((digest.generatedAt - r.createdAt) / 86_400_000))} days</span></li>)}</ul><div className="flex justify-end gap-2"><Button variant="outline" onClick={() => void dismiss()}>Dismiss digest</Button><Button autoFocus onClick={close}>Close</Button></div></article></dialog>;
}
