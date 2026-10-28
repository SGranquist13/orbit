import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, events, type Workspace } from "../lib/ipc";
import { isTauri } from "../lib/env";
import { useApp } from "../stores/app";
import { defaultPreviewTarget, usePreview } from "../stores/preview";
import { startDevServer, useScripts } from "../stores/scripts";
import { Button } from "./ui";

const mockPage = '<!doctype html><html><body style="font-family:system-ui;padding:32px;background:#fff;color:#222"><h1>Workspace app</h1><p>Your live app appears here while the agent works.</p><button onclick="this.textContent=\'Updated\'">Try the app</button></body></html>';

export function PreviewPanel({ ws }: { ws: Workspace }) {
  const target = usePreview(s => s.targets[ws.id] ?? defaultPreviewTarget);
  const [input, setInput] = useState(target.path);
  const [reload, setReload] = useState(0);
  const [hasScript, setHasScript] = useState<boolean | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const run = useScripts(s => s.run[ws.id]);
  const settingsOpen = useApp(s => s.view === "settings");
  const reloadOnTurn = useApp(s => s.settings?.previewReloadOnTurn ?? true);
  const running = run?.status === "running" && run.port != null;
  const url = running ? `http://localhost:${run.port}${target.path}` : "";

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void api.getRepoScripts(ws.repoId).then(s => { if (live) setHasScript(!!s.runScript?.trim()); }).catch(e => { if (live) setError(String(e)); });
      void useScripts.getState().refreshRun(ws.id).catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); };
  }, [ws.id, ws.repoId, settingsOpen]);
  useEffect(() => {
    let live = true;
    const subscription = events.onAgentEvent(p => {
      if (live && p.workspaceId === ws.id && p.event.type === "turnCompleted" && reloadOnTurn) setReload(n => n + 1);
    });
    return () => { live = false; void subscription.then(unlisten => unlisten()); };
  }, [ws.id, reloadOnTurn]);
  useEffect(() => {
    void api.setPreviewTarget(ws.id, target.path, target.width).catch(e => setError(String(e)));
  }, [ws.id, target.path, target.width]);
  const navigate = () => {
    const path = input.trim();
    if (!path.startsWith("/") || path.startsWith("//") || /[\\\r\n]/.test(path) || path.length > 2048) {
      setError("Enter a local URL path starting with / (for example /dashboard)."); return;
    }
    setError("");
    usePreview.getState().setTarget(ws.id, { ...target, path });
    setReload(n => n + 1);
  };
  return <section aria-label="Live preview" className="flex min-h-0 flex-1 flex-col">
    {running ? <>
      <form className="flex items-center gap-1 border-b border-line p-2" onSubmit={e => { e.preventDefault(); navigate(); }}>
        <span className="text-[11px] text-mute">:{run.port}</span>
        <input aria-label="Preview URL path" className="min-w-0 flex-1 rounded-[4px] border border-line bg-bg px-2 py-1 text-[12px]" value={input} onChange={e => setInput(e.target.value)} />
        <Button type="button" title="Reload preview" onClick={() => setReload(n => n + 1)}><RefreshCw className="size-3.5" /></Button>
        <Button type="button" title="Open preview in browser" onClick={() => void openUrl(url).catch(e => setError(String(e)))}><ExternalLink className="size-3.5" /></Button>
      </form>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <label htmlFor={`preview-width-${ws.id}`} className="text-[11px] text-mute">Viewport</label>
        <select id={`preview-width-${ws.id}`} aria-label="Preview viewport" value={target.width} className="rounded-[4px] border border-line bg-panel px-2 py-1 text-[12px]" onChange={e => usePreview.getState().setTarget(ws.id, { ...target, width: Number(e.target.value) })}>
          <option value={1280}>Desktop</option><option value={768}>Tablet 768</option><option value={390}>Phone 390</option>
        </select>
        <span className="text-[11px] text-mute">{target.width}px</span>
      </div>
      {/* Credentialless frames can embed ordinary dev servers under Orbit's COEP isolation. */}
      <div className="min-h-0 flex-1 overflow-auto bg-bg">
        <iframe key={`${ws.id}:${url}:${reload}`} title="Workspace preview" data-preview-frame onLoad={e => { e.currentTarget.dataset.previewLoaded = "true"; }} {...{ credentialless: "" }} src={isTauri() ? url : "about:blank"} srcDoc={isTauri() ? undefined : mockPage} sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads" className="block h-full min-h-[400px] border-0 bg-panel" style={{ width: target.width }} />
      </div>
    </> : <div className="space-y-3 px-4 py-6 text-[12px] text-mute">
      <p>Run this workspace's app to see it beside the chat.</p>
      {hasScript === null ? <p>Checking run script...</p> : hasScript ? <Button variant="primary" disabled={starting} onClick={() => {
        setStarting(true); setError("");
        void startDevServer(ws.id, setError).finally(() => setStarting(false));
      }}>{starting ? "Starting..." : "Start"}</Button> : <button className="text-fg underline underline-offset-2" onClick={() => { useApp.getState().openSettings(); useApp.setState({ settingsSection: "repos" }); }}>Add a run script in Settings &gt; Repos</button>}
    </div>}
    {error && <p role="status" className="px-3 py-2 text-[12px] text-warn">{error}</p>}
  </section>;
}
