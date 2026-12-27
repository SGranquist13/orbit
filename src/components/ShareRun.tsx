import { Dialog } from "./ui";
import { create } from "zustand";
import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { historyApi } from "../lib/ipc";
import { isTauri } from "../lib/env";
import { Button } from "./ui";
export const useShareRun = create<{ workspaceId: string | null }>(() => ({ workspaceId: null }));
export const shareRun = (workspaceId: string) => useShareRun.setState({ workspaceId });
export function ShareRun() {
  const id = useShareRun(s => s.workspaceId);
  const [includeDiffs, setDiffs] = useState(true), [includeToolOutput, setOutput] = useState(false), [redactPaths, setRedact] = useState(true);
  const [busy, setBusy] = useState(false), [path, setPath] = useState(""), [error, setError] = useState("");
  if (!id) return null;
  const close = () => { if (!busy) { useShareRun.setState({ workspaceId: null }); setPath(""); setError(""); } };
  const exportFile = async () => {
    setBusy(true); setError("");
    try {
      const destination = isTauri() ? await save({ title: "Share run as HTML", defaultPath: "orbit-run.html", filters: [{ name: "HTML", extensions: ["html"] }] }) : undefined;
      if (destination === null) return;
      setPath(await historyApi.exportRun(id, { includeDiffs, includeToolOutput, redactPaths, destination }));
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  return <Dialog aria-label="Share run" className="fixed inset-0 z-50 grid place-items-center bg-overlay" onDismiss={close} onKeyDown={e => { if (e.key === "Escape") close(); }}>
    <section role="dialog" aria-modal="true" aria-label="Share run as HTML" className="w-[440px] max-w-[95vw] space-y-4 rounded-[6px] border-[1.5px] border-line-strong bg-panel p-5 shadow-hard" onMouseDown={e => e.stopPropagation()}>
      <h2 className="text-[16px] font-medium">Share run as HTML</h2>
      <p className="text-[12px] text-mute">A self-contained transcript that reads offline. Common secret patterns are always redacted.</p>
      {!path && <div className="space-y-2 text-[13px]">{[["Include per-turn diffs", includeDiffs, setDiffs], ["Include tool output", includeToolOutput, setOutput], ["Redact home and user paths", redactPaths, setRedact]].map(([label, checked, change]) => <label key={String(label)} className="flex items-center gap-2"><input type="checkbox" checked={checked as boolean} onChange={e => (change as (v: boolean) => void)(e.target.checked)} disabled={busy} />{String(label)}</label>)}</div>}
      {error && <p role="alert" className="text-[12px] text-bad">{error}</p>}
      {path && <div role="status" className="space-y-2 text-[12px]"><p>Saved.</p><p className="break-all font-mono text-mute">{path}</p><div className="flex gap-2"><Button onClick={() => { if (isTauri()) void openPath(path).catch(e => setError(String(e))); }}>Open</Button><Button onClick={() => { if (isTauri()) void revealItemInDir(path).catch(e => setError(String(e))); }}>Reveal</Button></div></div>}
      <div className="flex justify-end gap-2"><Button autoFocus onClick={close} disabled={busy}>{path ? "Done" : "Cancel"}</Button>{!path && <Button onClick={() => void exportFile()} disabled={busy}>{busy ? "Saving..." : "Save HTML..."}</Button>}</div>
    </section>
  </Dialog>;
}
