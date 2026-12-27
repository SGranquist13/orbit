// Saved keys are write-only: these helpers give the store and the mock the backend's rules
// (settings.rs `public` / `patched`, mcp.rs `redact` / `restore`).
import { MCP_STORED_VALUE, type McpServer, type Settings } from "./ipc";

const hide = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v ? MCP_STORED_VALUE : ""]));

export function publicSettings(s: Settings): Settings {
  return { ...s, localApiKey: "", localApiKeySet: !!s.localApiKey };
}

/** A blank key beside `localApiKeySet` is an outbound object sent back, so the key is kept. */
export function patchSettings(current: Settings, patch: Partial<Settings>): Settings {
  const { localApiKeySet: echoed, ...rest } = patch;
  if (echoed !== undefined && rest.localApiKey === "") delete rest.localApiKey;
  return { ...current, ...rest };
}

/** The store's optimistic update: the typed key never becomes app state. */
export function optimisticSettings(before: Settings, patch: Partial<Settings>): Settings {
  const next = publicSettings(patchSettings(before, patch));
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
