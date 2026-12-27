// Saved keys are write-only: these helpers give the store and the mock the backend's rules
// (settings.rs `public` / `patched`, mcp.rs `redact` / `restore`).
import { LOCAL_KEY_SERVER_CHANGED, MCP_STORED_VALUE, type McpServer, type Settings } from "./ipc";

const hide = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v ? MCP_STORED_VALUE : ""]));

/** Backend-held settings also remember which server the key was entered for. */
type Stored = Settings & { localApiKeyOrigin?: string };

export function publicSettings(s: Settings): Settings {
  const { localApiKeyOrigin: _, ...rest } = s as Stored;
  return { ...rest, localApiKey: "", localApiKeySet: !!s.localApiKey };
}

function keyOrigin(s: Settings): string {
  const raw = (s.localProvider === "openai" && s.localUrl.trim()) || "http://localhost:1234";
  const url = raw.includes("://") ? raw : `http://${raw}`;
  try { return new URL(url).origin; } catch { return url; }
}

/** A blank key beside `localApiKeySet` is an outbound object sent back, so the key is kept. */
function mergeSettings(current: Settings, patch: Partial<Settings>): Settings {
  const { localApiKeySet: echoed, ...rest } = patch;
  if (echoed !== undefined && rest.localApiKey === "") delete rest.localApiKey;
  return { ...current, ...rest };
}

export function patchSettings(current: Stored, patch: Partial<Settings>): Stored {
  const next: Stored = mergeSettings(current, patch);
  const supplied = patch.localApiKey !== undefined && !(patch.localApiKeySet !== undefined && patch.localApiKey === "");
  if (!next.localApiKey) next.localApiKeyOrigin = "";
  else if (supplied) next.localApiKeyOrigin = keyOrigin(next);
  else {
    const bound = current.localApiKeyOrigin || keyOrigin(current);
    if (next.localProvider === "openai" && keyOrigin(next) !== bound) throw LOCAL_KEY_SERVER_CHANGED;
    next.localApiKeyOrigin = bound;
  }
  return next;
}

/** The store's optimistic update: the typed key never becomes app state. */
export function optimisticSettings(before: Settings, patch: Partial<Settings>): Settings {
  const next = publicSettings(mergeSettings(before, patch));
  const touched = patch.localApiKey !== undefined && !(patch.localApiKeySet !== undefined && patch.localApiKey === "");
  return touched ? next : { ...next, localApiKeySet: before.localApiKeySet };
}

export function redactMcp(server: McpServer): McpServer {
  return { ...server, env: hide(server.env), headers: hide(server.headers) };
}

export function resolveMcp(server: McpServer, known: McpServer[]): McpServer {
  const names = [...Object.entries(server.env), ...Object.entries(server.headers)].filter(([, v]) => v === MCP_STORED_VALUE).map(([k]) => k);
  if (!names.length) return server;
  const kept = names.join(", ");
  const stored = server.id ? known.find((s) => s.id === server.id) : undefined;
  if (!stored) throw `No stored value for ${kept}. Enter it again.`;
  const changed: string[] = [];
  if (server.transport !== stored.transport) changed.push("transport");
  if (server.transport === "http") {
    if (server.url !== stored.url) changed.push("URL");
  } else {
    if (server.command !== stored.command) changed.push("command");
    if (JSON.stringify(server.args) !== JSON.stringify(stored.args)) changed.push("arguments");
  }
  if (changed.length) throw `The ${changed.join(", ")} changed. Enter these values again: ${kept}`;
  const fill = (map: Record<string, string>, old: Record<string, string>) =>
    Object.fromEntries(Object.entries(map).map(([k, v]) => {
      if (v !== MCP_STORED_VALUE) return [k, v];
      if (!Object.hasOwn(old, k) || old[k] === MCP_STORED_VALUE) throw `No stored value for ${k}. Enter it again.`;
      return [k, old[k]];
    }));
  return { ...server, env: fill(server.env, stored.env), headers: fill(server.headers, stored.headers) };
}
