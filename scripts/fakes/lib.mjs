// Shared helpers for the e2e fake services (plain Node, no dependencies): JSON over http, a tiny
// WebSocket server (RFC 6455 text frames only), and a standalone runner. ASCII only.
import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

export async function readJson(req) {
  const text = await readBody(req);
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { return {}; }
}

/** Starts `handler` on 127.0.0.1 (port 0 = any free port) and resolves { server, port, url, stop }. */
export function serve(handler, port = 0) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((e) => {
      if (!res.headersSent) sendJson(res, 500, { error: String(e?.message ?? e) });
      else res.end();
    });
  });
  const sockets = new Set();
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const p = server.address().port;
      resolve({
        server,
        port: p,
        url: `http://127.0.0.1:${p}`,
        stop: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
      });
    });
  });
}

// ---- minimal WebSocket server ----

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}

/**
 * Accepts WebSocket upgrades on `server` for requests whose path matches `match(req)`.
 * `onConnect(conn, req)` gets { send(text), close(), onMessage(fn), onClose(fn), closed }.
 */
export function attachWebSocket(server, match, onConnect) {
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key || !match(req)) { socket.destroy(); return; }
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const handlers = { message: [], close: [] };
    const conn = {
      closed: false,
      send: (text) => { if (!conn.closed) socket.write(frame(0x1, Buffer.from(String(text), "utf8"))); },
      close: () => { if (!conn.closed) { conn.closed = true; try { socket.write(frame(0x8, Buffer.alloc(0))); } catch {} socket.end(); } },
      onMessage: (fn) => handlers.message.push(fn),
      onClose: (fn) => handlers.close.push(fn),
    };
    let buf = Buffer.alloc(0);
    let fragments = [];
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const fin = (buf[0] & 0x80) !== 0;
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const maskLen = masked ? 4 : 0;
        if (buf.length < off + maskLen + len) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        buf = buf.subarray(off + maskLen + len);
        if (opcode === 0x8) { conn.close(); return; }
        if (opcode === 0x9) { socket.write(frame(0xa, payload)); continue; }
        if (opcode === 0xa) continue;
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString("utf8");
          fragments = [];
          for (const fn of handlers.message) fn(text);
        }
      }
    });
    const gone = () => { if (!conn.closed) conn.closed = true; for (const fn of handlers.close.splice(0)) fn(); };
    socket.on("close", gone);
    socket.on("error", gone);
    onConnect(conn, req);
  });
}

/** `node scripts/fakes/x.mjs [port]`: runs a fake standalone and prints its URL. */
export async function runStandalone(metaUrl, start) {
  if (!process.argv[1] || metaUrl !== pathToFileURL(process.argv[1]).href) return;
  const fake = await start({ port: Number(process.argv[2] ?? 0) });
  console.log(fake.url);
  process.on("SIGINT", () => fake.stop().then(() => process.exit(0)));
}
