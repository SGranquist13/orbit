import { useEffect, useState } from "react";
import { insightsApi, type OrbitServerStatus } from "../../lib/insights/api";
import { useApp } from "../../stores/app";
import { Button } from "../ui";
import { Row, Toggle, TextInput, save, useSettings } from "./controls";
export function OrbitMcpServer() {
  const s = useSettings();
  const [status, setStatus] = useState<OrbitServerStatus | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [copied, setCopied] = useState("");
  // Polled like Settings > Mobile: the listener starts after the switch is flipped, so one read is too early.
  useEffect(() => {
    let live = true;
    const read = () => insightsApi.serverStatus().then(v => { if (live) setStatus(v); }).catch(e => { if (live) setError(String(e)); });
    void read();
    const timer = window.setInterval(read, 3000);
    return () => { live = false; window.clearInterval(timer); };
  }, [s?.mcpServer, s?.mcpServerPort]);
  if (!s) return null;
  const snippet = status ? `claude mcp add --transport http orbit http://127.0.0.1:${s.mcpServerPort ?? 4399}/mcp --header "Authorization: Bearer ${status.token}"` : "";
  const copy = async (text: string, kind: string) => { try { await navigator.clipboard.writeText(text); setCopied(kind); } catch (e) { setError(String(e)); } };
  return <section data-orbit-mcp-server className="space-y-3 border-b border-line pb-5 text-[12px]"><h3 className="pt-4 text-[13px] font-medium">Orbit as an MCP server</h3><p className="text-mute">Let Claude Code and other MCP clients list workspaces, read your inbox and start agent turns. Listens on 127.0.0.1 only.</p>
    <Row label="Enable Orbit MCP server" field="mcpServer"><Toggle label="Enable Orbit MCP server" checked={s.mcpServer ?? false} onChange={v => void save({ mcpServer: v })} /></Row>
    <Row label="Port" field="mcpServerPort"><TextInput label="Orbit MCP port" type="number" value={String(s.mcpServerPort ?? 4399)} onCommit={v => { if (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535) void save({ mcpServerPort: Number(v) }); else useApp.getState().setError("Choose a port from 1 to 65535"); }} /></Row>
    {(error || status?.error) && <p role="alert" className="text-bad">{error || status?.error}</p>}
    <p role="status" className="text-mute">{status?.address ? `Listening on ${status.address}` : "Server stopped"}</p>
    {status && <><label className="block space-y-1">Bearer token<input aria-label="Orbit MCP bearer token" className="w-full rounded-[4px] border border-line-strong bg-bg px-2 py-1 font-mono" readOnly value={status.token} /></label><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => void copy(status.token, "token")}>{copied === "token" ? "Token copied" : "Copy token"}</Button><Button variant="outline" disabled={busy} onClick={async () => { setBusy(true); setError(""); try { setStatus(await insightsApi.regenerate()); setCopied(""); } catch (e) { setError(String(e)); } finally { setBusy(false); } }}>{busy ? "Regenerating..." : "Regenerate token"}</Button></div><p className="text-mute">Regenerating disconnects clients and invalidates the old token.</p><pre className="overflow-x-auto rounded-[4px] border border-line bg-bg p-3 font-mono text-[11px]">{snippet}</pre><Button variant="outline" onClick={() => void copy(snippet, "config")}>{copied === "config" ? "Command copied" : "Copy Claude Code command"}</Button></>}
  </section>;
}
