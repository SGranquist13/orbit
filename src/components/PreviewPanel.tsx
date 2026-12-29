import { ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, events, type Workspace } from "../lib/ipc";
import { previewAddress } from "../lib/previewAddress";
import { isTauri } from "../lib/env";
import { openLink } from "../lib/openExternal";
import { useApp } from "../stores/app";
import { defaultPreviewTarget, usePreview } from "../stores/preview";
import { startDevServer, useScripts } from "../stores/scripts";
import { Button } from "./ui";

// Browser-demo fixture only; desktop previews continue to load the workspace's dev server.
const mockPage = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;font:14px system-ui;background:#f6f7f9;color:#202b39}nav{background:#fff;border-bottom:1px solid #dfe4eb;padding:20px 28px;display:flex;gap:28px;align-items:center}nav strong{font-size:22px;letter-spacing:-1px}nav span{color:#637188}main{padding:36px;max-width:750px}h1{font-size:28px;margin:0 0 8px}p{color:#637188;line-height:1.6}.card{margin-top:28px;background:#fff;border:1px solid #dfe4eb;border-radius:10px;padding:26px}label{display:block;font-weight:600;margin:18px 0 7px}input{width:100%;padding:12px;border:1px solid #b9c3d1;border-radius:6px;font:inherit}button{margin-top:22px;background:#355bd8;color:white;border:0;border-radius:6px;padding:12px 18px;font:600 14px system-ui}.step{font-size:12px;font-weight:600;color:#355bd8}small{display:block;margin-top:12px;color:#637188}#error{color:#b34039;font-size:13px}
</style></head><body><nav><strong>relay</strong><span>Your team, in sync</span></nav><main><div class="step">SETUP · STEP 1 OF 3</div><h1>Create your team workspace</h1><p>Bring your shared inbox, conversations, and teammates together.</p><form class="card" onsubmit="event.preventDefault();const n=document.getElementById('org').value.trim();document.getElementById('error').textContent=n?'Workspace created. Next: invite your teammates.':'Enter a name for your organization.'"><h2 style="margin-top:0">Organization details</h2><label for="org">Organization name</label><input id="org" value="Northwind Studio" required><small>Your team will use this name across Relay.</small><label for="email">Work email</label><input id="email" type="email" value="maya@northwind.studio" required><button>Create organization</button><p id="error" role="status"></p></form><p>Already have a workspace? Sign in to your team.</p></main></body></html>`;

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
  const url = run?.port != null ? previewAddress(run.port, target.path, window.location.origin) : null;

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void api.getRepoScripts(ws.repoId).then(s => { if (live) setHasScript(!!s.runScript?.trim()); }).catch(e => { if (live) setError(String(e)); });
      void useScripts.getState().refreshRun(ws.id).catch(e => { if (live) setError("Couldn’t check the preview server. Reopen Preview to retry. " + String(e)); });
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
  // The first load can beat a starting server to its port: load again once it is listening.
  useEffect(() => {
    if (!running || !isTauri()) return;
    let live = true;
    void api.waitForRun(ws.id).then(ready => { if (live && ready) setReload(n => n + 1); }).catch(e => setError(String(e)));
    return () => { live = false; };
  }, [ws.id, running, run?.port]);
  const navigate = () => {
    const path = input.trim();
    if (!path.startsWith("/") || path.startsWith("//") || /[\\\r\n]/.test(path) || path.length > 2048) {
      setError("Enter a local URL path starting with / (for example /dashboard)."); return;
    }
    setError("");
    usePreview.getState().setTarget(ws.id, { ...target, path });
    setReload(n => n + 1);
  };
  if (running && !url) return <p role="alert" className="p-4 text-[13px] text-dim">
    Orbit can’t preview this address. Choose a different local port and a path starting with /, then restart the workspace server.
  </p>;
  return <section aria-label="Live preview" className="flex min-h-0 flex-1 flex-col">
    {running && url ? <>
      <form className="flex items-center gap-1 border-b border-line p-2" onSubmit={e => { e.preventDefault(); navigate(); }}>
        <span className="text-[11px] text-mute">:{run.port}</span>
        <input aria-label="Preview URL path" className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 py-1 text-[12px]" value={input} onChange={e => setInput(e.target.value)} />
        <Button type="button" title="Reload preview" onClick={() => setReload(n => n + 1)}><RefreshCw className="size-3.5" /></Button>
        <Button type="button" title="Open preview in browser" onClick={() => void openLink(url)}><ExternalLink className="size-3.5" /></Button>
      </form>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <label htmlFor={`preview-width-${ws.id}`} className="text-[11px] text-mute">Viewport</label>
        <select id={`preview-width-${ws.id}`} aria-label="Preview viewport" value={target.width} className="rounded-lg border border-line bg-panel px-2 py-1 text-[12px]" onChange={e => usePreview.getState().setTarget(ws.id, { ...target, width: Number(e.target.value) })}>
          <option value={1280}>Desktop</option><option value={768}>Tablet 768</option><option value={390}>Phone 390</option>
        </select>
        <span className="text-[11px] text-mute">{target.width}px</span>
      </div>
      {/* Credentialless frames can embed ordinary dev servers under Orbit's COEP isolation. */}
      <div className="min-h-0 flex-1 overflow-auto bg-bg">
        <iframe key={`${ws.id}:${url}:${reload}`} title="Workspace preview" data-preview-frame onLoad={e => { e.currentTarget.dataset.previewLoaded = "true"; }} {...{ credentialless: "true" }} src={isTauri() ? url : "about:blank"} srcDoc={isTauri() ? undefined : mockPage} sandbox="allow-scripts allow-same-origin allow-forms" className="block h-full min-h-[400px] border-0 bg-panel" style={{ width: target.width }} />
      </div>
    </> : <div className="space-y-3 px-4 py-6 text-[13px] text-mute">
      <p className="text-[16px] font-semibold text-fg">See your app here</p>
      <p>Run this workspace's app to see it beside the chat.</p>
      {hasScript === null ? <p>Checking run script...</p> : hasScript ? <Button variant="primary" disabled={starting} onClick={() => {
        setStarting(true); setError("");
        void startDevServer(ws.id, setError).finally(() => setStarting(false));
      }}>{starting ? "Starting..." : "Start"}</Button> : <button className="text-fg underline underline-offset-2" onClick={() => { useApp.getState().openSettings(); useApp.setState({ settingsSection: "repos" }); }}>Add a run script in Settings &gt; Repos</button>}
    </div>}
    {error && <p role="status" className="px-3 py-2 text-[12px] text-bad">{error}</p>}
  </section>;
}
