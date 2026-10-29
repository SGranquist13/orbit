// Fake Slack for e2e (Orbit reads ORBIT_TEST_SLACK_API_URL = <url>/api). Web API: auth.test,
// apps.connections.open (returns a ws:// URL on this same server), chat.postMessage, conversations.replies.
// Socket Mode: a WebSocket at /socket that receives `hello`, envelopes pushed with POST /__push, and acks.
//   POST /__push  { type: "app_mention" | "message", channel, user, text, thread_ts?, ts?, channel_type? }
//   GET  /__log   { posts, acks, connections, calls }       POST /__reset clears the log
// Standalone: node scripts/fakes/slack.mjs [port]. ASCII only.
import { attachWebSocket, readJson, runStandalone, sendJson, serve } from "./lib.mjs";

export const BOT_USER = "UBOTFAKE";

export async function start({ port = 0 } = {}) {
  const posts = [];
  const acks = [];
  const calls = [];
  const sockets = new Set();
  let connections = 0;
  let seq = 0;
  const nextTs = () => `${1_760_000_000 + Math.floor(seq / 1000)}.${String(100000 + ++seq).slice(-6)}`;

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/__log") return sendJson(res, 200, { posts, acks, connections, calls });
    if (req.method === "POST" && url.pathname === "/__reset") { posts.length = acks.length = calls.length = 0; return sendJson(res, 200, { ok: true }); }
    if (req.method === "POST" && url.pathname === "/__push") {
      const ev = await readJson(req);
      // Wait briefly for Orbit's Socket Mode client to connect.
      for (let i = 0; i < 100 && sockets.size === 0; i++) await new Promise((r) => setTimeout(r, 100));
      if (sockets.size === 0) return sendJson(res, 409, { ok: false, error: "no socket connected" });
      const ts = ev.ts ?? nextTs();
      const event = {
        type: ev.type ?? "app_mention",
        channel: ev.channel,
        user: ev.user,
        text: ev.text ?? "",
        ts,
        ...(ev.thread_ts ? { thread_ts: ev.thread_ts } : {}),
        ...(ev.channel_type ? { channel_type: ev.channel_type } : {}),
      };
      const envelope = { type: "events_api", envelope_id: `env-${++seq}`, accepts_response_payload: false, payload: { event, type: "event_callback" } };
      for (const c of sockets) c.send(JSON.stringify(envelope));
      return sendJson(res, 200, { ok: true, ts, envelope_id: envelope.envelope_id });
    }
    const m = url.pathname.match(/^\/api\/([\w.]+)$/);
    if (req.method !== "POST" || !m) return sendJson(res, 404, { ok: false, error: "not_found" });
    const method = m[1];
    const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const body = await readJson(req);
    calls.push({ method, tokenKind: bearer.startsWith("xoxb-") ? "bot" : bearer.startsWith("xapp-") ? "app" : "other" });
    if (method === "auth.test") {
      if (!bearer.startsWith("xoxb-")) return sendJson(res, 200, { ok: false, error: "invalid_auth" });
      return sendJson(res, 200, { ok: true, user_id: BOT_USER, user: "orbit", team: "FakeTeam", team_id: "T1" });
    }
    if (method === "apps.connections.open") {
      if (!bearer.startsWith("xapp-")) return sendJson(res, 200, { ok: false, error: "invalid_auth" });
      return sendJson(res, 200, { ok: true, url: `ws://127.0.0.1:${s.port}/socket?ticket=fake` });
    }
    if (method === "chat.postMessage") {
      const ts = nextTs();
      posts.push({ channel: body.channel, thread_ts: body.thread_ts ?? null, text: body.text ?? "", ts });
      return sendJson(res, 200, { ok: true, channel: body.channel, ts, message: { text: body.text, ts } });
    }
    if (method === "conversations.replies") {
      const thread = posts.filter((p) => p.channel === body.channel && (p.thread_ts === body.ts || p.ts === body.ts));
      return sendJson(res, 200, { ok: true, messages: thread.map((p) => ({ text: p.text, ts: p.ts, user: BOT_USER })) });
    }
    return sendJson(res, 200, { ok: false, error: "unknown_method" });
  };

  const s = await serve(handler, port);
  attachWebSocket(s.server, (req) => req.url.startsWith("/socket"), (conn) => {
    connections += 1;
    sockets.add(conn);
    conn.send(JSON.stringify({ type: "hello", num_connections: 1, connection_info: { app_id: "AFAKE" }, debug_info: { host: "fake" } }));
    conn.onMessage((text) => { try { acks.push(JSON.parse(text)); } catch { /* ignore */ } });
    conn.onClose(() => sockets.delete(conn));
  });
  return { ...s, apiUrl: `${s.url}/api`, posts, acks, calls, botUser: BOT_USER };
}

await runStandalone(import.meta.url, start);
