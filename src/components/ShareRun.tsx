import { create } from "zustand";
import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { historyApi } from "../lib/ipc";
import { isTauri } from "../lib/env";
import { Button, Dialog, ErrorState } from "./ui";

export const useShareRun = create<{ workspaceId: string | null }>(() => ({ workspaceId: null }));
export const shareRun = (workspaceId: string) => useShareRun.setState({ workspaceId });

export function ShareRun() {
  const id = useShareRun((s) => s.workspaceId);
  // Export choices are per invocation. Never carry a prior decision to include
  // tool output or expose paths over to the next workspace.
  return id ? <ExportDialog key={id} id={id} /> : null;
}

function ExportDialog({ id }: { id: string }) {
  const [options, setOptions] = useState({ includeDiffs: true, includeToolOutput: false, redactPaths: true });
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const close = () => {
    if (!busy) useShareRun.setState({ workspaceId: null });
  };

  const exportFile = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const destination = isTauri() ? await save({
        title: "Share run as HTML",
        defaultPath: "orbit-run.html",
        filters: [{ name: "HTML", extensions: ["html"] }],
      }) : undefined;
      if (destination !== null) setPath(await historyApi.exportRun(id, { ...options, destination }));
    } catch (e) {
      setError(`Couldn’t save the transcript. Choose a writable folder and try again. ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog aria-label="Share run as HTML" className="fixed inset-0 z-50 grid place-items-center bg-overlay" onDismiss={close}>
      <section className="w-[440px] space-y-4 rounded-md border border-line-strong bg-raised p-5 text-[13px] shadow-pop">
        <h2 className="text-[15px] font-semibold">Share run as HTML</h2>
        {!path ? (
          <>
            <p className="text-dim">Save an offline transcript. Orbit redacts common secret patterns. Review the file before sharing it.</p>
            <fieldset disabled={busy} className="divide-y divide-line">
              <legend className="sr-only">Export options</legend>
              {([
                ["includeDiffs", "Include per-turn diffs"],
                ["includeToolOutput", "Include tool output"],
                ["redactPaths", "Redact home and user paths"],
              ] as const).map(([key, label]) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 py-2">
                  <input type="checkbox" className="size-3.5 accent-accent" checked={options[key]}
                    onChange={(e) => setOptions({ ...options, [key]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </fieldset>
          </>
        ) : (
          <div role="status" className="space-y-2">
            <p>{isTauri() ? "Transcript saved" : "Mock export complete. No file was written."}</p>
            <p className="break-all font-mono text-[12px] text-mute">{path}</p>
            {isTauri() && <div className="flex gap-2">
              <Button onClick={() => void openPath(path).catch((e) => setError(`Open the file manually at the path above. ${e}`))}>Open</Button>
              <Button onClick={() => void revealItemInDir(path).catch((e) => setError(`Open the folder manually at the path above. ${e}`))}>Reveal</Button>
            </div>}
          </div>
        )}
        {error && <ErrorState>{error}</ErrorState>}
        <div className="flex justify-end gap-2">
          <Button key={path || "cancel"} autoFocus variant={path ? "primary" : "ghost"} onClick={close} disabled={busy}>
            {path ? "Done" : "Cancel"}
          </Button>
          {!path && <Button variant="primary" onClick={() => void exportFile()} disabled={busy}>{busy ? "Saving…" : "Save HTML…"}</Button>}
        </div>
      </section>
    </Dialog>
  );
}
