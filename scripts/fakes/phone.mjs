// A fake phone for the mobile bridge (protocol: ../ide_mobile/docs/protocol.md). Pairs from the orbit://pair
// URI, authenticates as a returning device, speaks the sealed rpc / event / workspace frames. NaCl box comes
// from the same `tweetnacl` the phone app uses: looked up in this repo's node_modules, then in the ide_mobile
// checkout next to (or above) it, or ORBIT_IDE_MOBILE. If it is not installed `loadNacl()` returns null and the
// e2e step skips. Uses Node's global WebSocket. ASCII only.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** Finds and loads tweetnacl, or returns null. */
export function loadNacl(from = import.meta.dirname) {
  const candidates = [];
  if (process.env.ORBIT_IDE_MOBILE) candidates.push(path.join(process.env.ORBIT_IDE_MOBILE, "node_modules"));
  candidates.push(path.join(from, "..", "..", "node_modules"));
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    candidates.push(path.join(dir, "ide_mobile", "node_modules"), path.join(dir, "..", "ide_mobile", "node_modules"));
    if (path.dirname(dir) === dir) break;
  }
  for (const base of candidates) {
    const pkg = path.join(base, "tweetnacl", "package.json");
    if (!fs.existsSync(pkg)) continue;
    try { return createRequire(pkg)("tweetnacl"); } catch { /* try the next */ }
  }
  return null;
}

export function parsePairingUri(uri) {
  const url = new URL(uri);
  if (url.protocol !== "orbit:") throw new Error(`not an orbit pairing URI: ${uri.slice(0, 20)}`);
  const q = url.searchParams;
  const b64u = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return {
    orbitPk: new Uint8Array(b64u(q.get("pk") ?? "")),
    code: q.get("code") ?? "",
    port: Number(q.get("port") ?? 47821),
    hosts: (q.get("hosts") ?? "").split(",").filter(Boolean),
    name: q.get("name") ?? "",
  };
}

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));

export class FakePhone {
  constructor(nacl, { name = "e2e-phone" } = {}) {
    this.nacl = nacl;
    this.name = name;
    this.keys = nacl.box.keyPair();
    this.events = [];
    this.workspaces = new Map();
    this.closed = true;
    this.nextId = 1;
    this.pending = new Map();
    this.pairing = null;
  }

  seal(value) {
    const nonce = this.nacl.randomBytes(this.nacl.box.nonceLength);
    const c = this.nacl.box(new TextEncoder().encode(JSON.stringify(value)), nonce, this.orbitPk, this.keys.secretKey);
    return { n: b64(nonce), c: b64(c) };
  }

  open(sealed) {
    const plain = this.nacl.box.open(unb64(sealed.c), unb64(sealed.n), this.orbitPk, this.keys.secretKey);
    if (!plain) throw new Error("bad box");
    return JSON.parse(new TextDecoder().decode(plain));
  }

  /** First connection: scan the QR (the URI), pair, and stay connected. */
  async pair(uri, hosts = []) {
    const p = parsePairingUri(uri);
    this.orbitPk = p.orbitPk;
    const ready = await this.#connect([...hosts, ...p.hosts, "127.0.0.1"], p.port, (hello) => ({
      t: "pair",
      pk: b64(this.keys.publicKey),
      box: this.seal({ code: p.code, name: this.name, challenge: hello.challenge }),
    }));
    this.pairing = { orbitPk: p.orbitPk, hosts: [this.host], port: p.port, deviceId: ready.deviceId };
    return ready;
  }

  /** Reconnect as the already paired device. Rejects with the bridge's error code (unknown_device after a revoke). */
  async connect() {
    if (!this.pairing) throw new Error("not paired");
    this.orbitPk = this.pairing.orbitPk;
    return this.#connect(this.pairing.hosts, this.pairing.port, (hello) => ({
      t: "auth",
      pk: b64(this.keys.publicKey),
      box: this.seal({ challenge: hello.challenge }),
    }));
  }

  async #connect(hosts, port, firstReply) {
    let last = new Error("no hosts");
    for (const host of hosts) {
      try {
        const ready = await this.#tryHost(host, port, firstReply);
        this.host = host;
        return ready;
      } catch (e) {
        last = e;
        if (e.code) throw e; // the bridge answered: not a reachability problem
      }
    }
    throw last;
  }

  #tryHost(host, port, firstReply) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${host}:${port}/v1`);
      let settled = false;
      const fail = (e) => { if (!settled) { settled = true; try { ws.close(); } catch {} reject(e); } };
      const timer = setTimeout(() => fail(new Error(`handshake timed out via ${host}`)), 10_000);
      ws.onerror = () => fail(new Error(`could not connect to ${host}:${port}`));
      ws.onclose = () => {
        clearTimeout(timer);
        fail(new Error("closed during the handshake"));
        if (this.ws === ws) this.#dropped("closed");
      };
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data));
        if (msg.t === "hello") return ws.send(JSON.stringify(firstReply(msg)));
        if (msg.t === "error") { const e = new Error(`${msg.code}: ${msg.message}`); e.code = msg.code; return fail(e); }
        if (msg.t === "ready" && !settled) {
          settled = true;
          clearTimeout(timer);
          this.ws = ws;
          this.closed = false;
          ws.onmessage = (frame) => this.#frame(JSON.parse(String(frame.data)));
          return resolve(this.open(msg.box));
        }
      };
    });
  }

  #frame(frame) {
    if (frame.t !== "box") return;
    const msg = this.open(frame);
    if (msg.t === "rpc-result") {
      const waiter = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (waiter) (msg.ok ? waiter.resolve(msg.result) : waiter.reject(new Error(msg.error)));
    } else if (msg.t === "event") {
      this.events.push(msg);
    } else if (msg.t === "workspace") {
      this.workspaces.set(msg.workspace.id, msg.workspace);
    }
  }

  #dropped(reason) {
    this.closed = true;
    for (const w of this.pending.values()) w.reject(new Error(reason));
    this.pending.clear();
  }

  rpc(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("not connected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ t: "box", ...this.seal({ t: "rpc", id, method, params }) }));
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`rpc ${method} timed out`)); }, 30_000);
    });
  }

  /** Resolves with the first collected event (or one that arrives) matching `pred`. */
  async waitEvent(pred, timeoutMs = 120_000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.events.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error("timed out waiting for a phone event");
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  close() {
    try { this.ws?.close(); } catch { /* already closed */ }
    this.closed = true;
  }
}
