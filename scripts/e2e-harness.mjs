// Shared driver for Orbit's real-app e2e scripts: launches the debug build with WebView2 remote
// debugging, talks CDP, and records step results. Each scenario script creates one harness.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Every Codex turn in e2e uses the cheapest Codex model; a null model would fall back to the
// Codex CLI default (gpt-6-astra on this machine), the most expensive one. Override with ORBIT_E2E_CODEX_MODEL.
export const E2E_CODEX_MODEL = process.env.ORBIT_E2E_CODEX_MODEL || "gpt-6-luna";

/**
 * Resolves the scratch dir. Default: <tmpdir>/<name> (outside any git repo); an explicit CLI arg
 * overrides. Aborts when the dir is inside a git work tree: git would resolve "plain" folders in
 * it to the enclosing repo (e.g. Orbit's own), and Orbit would create real worktrees of that repo.
 */
export function resolveScratch(arg, name) {
  const scratch = path.resolve(arg ?? path.join(os.tmpdir(), name));
  assertOutsideGit(scratch);
  return scratch;
}

export function assertOutsideGit(dir) {
  let probe = dir;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  let top = "";
  try {
    top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: probe, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return; // not a work tree (or git missing): fine
  }
  if (top) throw new Error(`e2e scratch dir ${dir} is inside the git work tree ${top}; pass a scratch path outside any repo (default: the OS temp dir)`);
}

/**
 * Kills leftovers of an earlier run on the same scratch dir (a crashed run leaves the app, WebView2 and
 * agent processes holding files there, so clearing the dir fails with EPERM). WebView2 processes are found by
 * their `--user-data-dir` (which lives in the scratch dir); the orbit.exe that owns them is their parent.
 */
export function killLeftovers(scratch) {
  if (process.platform !== "win32") return;
  const script = `
    $s = $env:ORBIT_E2E_SCRATCH
    $procs = Get-CimInstance Win32_Process
    $web = @($procs | Where-Object { $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($s, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
    $ids = @($web | ForEach-Object { $_.ProcessId })
    $ids += @($procs | Where-Object { $_.Name -in @('orbit.exe', 'claude.exe', 'codex.exe', 'node.exe') -and $_.CommandLine -and $_.CommandLine.IndexOf($s, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.ProcessId })
    foreach ($w in $web) { $p = $procs | Where-Object { $_.ProcessId -eq $w.ParentProcessId -and $_.Name -eq 'orbit.exe' }; if ($p) { $ids += $p.ProcessId } }
    $ids | Sort-Object -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 800`;
  try {
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, ORBIT_E2E_SCRATCH: scratch }, stdio: "ignore", timeout: 30_000 });
  } catch {}
}

/**
 * Page errors that fail the step they happen in (React key / render-loop warnings and the like). Known-harmless
 * ones can be listed in HARMLESS_PAGE_ERRORS; none have shown up so far.
 */
const FATAL_PAGE_ERROR = /Warning: |same key|Maximum update depth|Cannot update a component/;
const HARMLESS_PAGE_ERRORS = [];

export function createHarness({ scratch, port = 9333, only, selected, catalog }) {
  const debugExe = path.join(root, "src-tauri", "target", "debug", "orbit.exe");
  // ORBIT_E2E_EXE drives a built app, which carries its own screens and needs no dev server. It adds only
  // folders picked in the system dialog, so launch(env, { debug: true }) can add a project on the same home first.
  const builtExe = process.env.ORBIT_E2E_EXE && path.resolve(process.env.ORBIT_E2E_EXE);
  const home = path.join(scratch, "home");
  const shots = path.join(scratch, "shots");
  const results = [];
  const pageErrors = [];
  const pending = new Map();
  let app;
  let ws;
  let nextId = 0;

  // ── App process ─────────────────────────────────────────────
  async function launch(testEnv = {}, { debug = false } = {}) {
    const built = builtExe && !debug;
    const address = built ? "tauri.localhost" : "localhost:1420";
    app = spawn(built ? builtExe : debugExe, [], {
      // Own WebView2 profile: otherwise a running Orbit (the user's own window) owns the shared browser
      // process, the test window joins it, and the debugging port never opens.
      env: {
        ...process.env,
        ...testEnv,
        ORBIT_HOME: home,
        // Enables inert, debug-build-only memory proposal and pipeline-observation hooks.
        ORBIT_TEST_COUNTERS: "1",
        WEBVIEW2_USER_DATA_FOLDER: path.join(scratch, "webview2"),
        // The fake microphone plays this recording once per capture ("Reply with the word pong."), and
        // getUserMedia is granted without a prompt.
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
          `--remote-debugging-port=${port}`,
          "--use-fake-ui-for-media-stream",
          "--use-fake-device-for-media-stream",
          `--use-file-for-fake-audio-capture=${path.resolve(import.meta.dirname, "fixtures", "voice-pong.wav")}%noloop`,
        ].join(" "),
      },
      stdio: "ignore",
    });
    for (let i = 0; i < 60; i++) {
      try {
        const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        const page = pages.find((p) => p.type === "page" && p.url.includes(address));
        if (page) {
          await connect(page.webSocketDebuggerUrl);
          await cdp("Runtime.enable");
          return;
        }
      } catch {}
      await sleep(500);
    }
    throw new Error("app did not expose a debuggable page (is `bun run dev` running?)");
  }

  async function quit() {
    app?.kill();
    await sleep(1500);
    killLeftovers(scratch);
  }

  // ── CDP ─────────────────────────────────────────────────────
  function connect(url) {
    return new Promise((resolve, reject) => {
      ws = new WebSocket(url);
      ws.onopen = resolve;
      ws.onerror = reject;
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
        if (msg.method === "Runtime.exceptionThrown") {
          const d = msg.params.exceptionDetails;
          pageErrors.push(d.exception?.description ?? d.text);
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
          pageErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
        }
      };
    });
  }

  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function js(expr) {
    const r = await cdp("Runtime.evaluate", { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** Puts local files on an <input type=file> (fires its change event), like a user picking them. */
  async function setFileInputFiles(selector, files) {
    const { root } = await cdp("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (!nodeId) throw new Error(`no element matches ${selector}`);
    await cdp("DOM.setFileInputFiles", { nodeId, files });
  }

  async function waitFor(desc, expr, timeoutMs = 90_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = await js(expr).catch(() => null);
      if (v) return v;
      await sleep(400);
    }
    throw new Error(`timed out waiting for: ${desc}`);
  }

  /** Polls an async Node-side check (e.g. a `gh` query) until it returns a truthy value. */
  async function until(desc, fn, timeoutMs = 90_000, everyMs = 3000) {
    const end = Date.now() + timeoutMs;
    let last;
    while (Date.now() < end) {
      try {
        last = await fn();
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
      await sleep(everyMs);
    }
    throw new Error(`timed out waiting for: ${desc}${last ? ` (last: ${String(last).slice(0, 160)})` : ""}`);
  }

  async function key(k, { ctrl = false, shift = false, alt = false } = {}) {
    const codes = { Enter: 13, Escape: 27, Tab: 9, "`": 192 };
    const named = { "`": "Backquote", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", "/": "Slash", ",": "Comma", ".": "Period", " ": "Space" };
    const vk = codes[k] ?? k.toUpperCase().charCodeAt(0);
    const code = named[k] ?? (/^[0-9]$/.test(k) ? `Digit${k}` : k.length === 1 ? `Key${k.toUpperCase()}` : k);
    const base = { key: k, code, windowsVirtualKeyCode: vk, modifiers: (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0) };
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...base });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async function chord(...parts) {
    for (const [k, modifiers] of parts) await key(k, modifiers);
  }

  const type = (text) => cdp("Input.insertText", { text });

  async function shot(name) {
    fs.mkdirSync(shots, { recursive: true });
    const { data } = await cdp("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, "base64"));
  }

  /** Calls a Rust command in the real app; rejections become Errors carrying the backend's message. */
  async function invoke(cmd, args = {}) {
    const r = await js(`try { return { ok: await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}) }; }
      catch (e) { return { err: String(e) }; }`);
    if (r && "err" in r) throw new Error(r.err);
    return r?.ok;
  }

  // ── Repo isolation ───────────────────────────────────────────
  // Steps that add an extra repo must remove it again, or later steps that assume "the" scratch repo
  // (list_repos()[0]) pick the wrong one.
  let mainRepoPath = null;
  const norm = (p) => path.resolve(p).split("\\").join("/").toLowerCase();
  const samePath = (a, b) => norm(a) === norm(b);
  /** Tells the harness which path is the suite's main scratch repo (added by the `add-repo` step). */
  const setMainRepo = (p) => { mainRepoPath = p; };
  /** The row of the main scratch repo; never one of the temporary repos other steps add. */
  async function mainRepo() {
    if (!mainRepoPath) throw new Error("mainRepo() called before the suite set the main scratch repo path");
    const row = (await invoke("list_repos")).find((r) => samePath(r.path, mainRepoPath));
    if (!row) throw new Error(`the main scratch repo ${mainRepoPath} is not registered`);
    return row;
  }
  /** Archives the repo's workspaces, deletes its rows (debug-only hook) and waits until list_repos drops it. */
  async function removeRepo(id) {
    await invoke("test_remove_repo", { id });
    await until("temp repo removed", async () => !(await invoke("list_repos")).some((r) => r.id === id), 15_000, 200);
  }
  /** Adds `dir` as a repo, runs fn(repoRow), and always removes the repo again (unless it was already registered). */
  async function withTempRepo(dir, fn) {
    const existing = (await invoke("list_repos")).some((r) => samePath(r.path, dir));
    const row = await invoke("add_repo", { path: dir });
    await invoke("set_repo_trusted", { repoId: row.id, trusted: true });
    try { return await fn(row); }
    finally { if (!existing) await removeRepo(row.id); }
  }

  /**
   * Native confirm dialogs can't be clicked over CDP, and Tauri's `invoke` is non-writable, so
   * `confirmAction` (src/lib/confirm.ts) honours this page global instead. Survives until reload.
   */
  async function autoConfirm(answer = true) {
    await js(`window.__ORBIT_AUTOCONFIRM__ = ${answer}; return true;`);
  }

  // ── Progress, heartbeat and stall handling ───────────────────
  const runStart = Date.now();
  const HEARTBEAT_MS = 60_000;
  const FAILFAST_MS = 10_000;
  const DEFAULT_STEP_TIMEOUT_MS = (Number(process.env.ORBIT_E2E_STEP_TIMEOUT_MIN) || 8) * 60_000;
  let current = null; // { name, t0 }
  let lastActivity = "";
  const clock = (d = new Date()) => d.toTimeString().slice(0, 8);
  const fmtDur = (ms) => `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}s`;
  const withLimit = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw new Error("slow call"); })]);
  const counts = () => ({
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    skipped: results.filter((r) => r.skipped).length,
  });

  function writeProgress() {
    try {
      fs.mkdirSync(scratch, { recursive: true });
      const doc = {
        startedAt: new Date(runStart).toISOString(),
        updatedAt: new Date().toISOString(),
        current: current && { step: current.name, startedAt: new Date(current.t0).toISOString() },
        ...counts(),
        lastActivity,
        last: results.slice(-20).map((r) => ({ name: r.name, ok: r.ok, ms: r.ms, error: r.error, skipped: r.skipped })),
      };
      fs.writeFileSync(path.join(scratch, "e2e-progress.json"), JSON.stringify(doc, null, 2));
    } catch {}
  }

  /** Short summary of the newest app event (most recently updated workspace). Never throws. */
  async function activity() {
    try {
      const list = await withLimit(invoke("list_workspaces"), 5000);
      const ws = [...(list ?? [])].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
      if (!ws) return "no workspaces";
      const evs = await withLimit(invoke("load_events", { id: ws.id }), 5000);
      const e = (evs?.[evs.length - 1] ?? {}).event;
      if (!e) return `${ws.name}: no events`;
      const { type, ...rest } = e;
      const text = typeof rest.text === "string" ? rest.text : typeof rest.message === "string" ? rest.message : JSON.stringify(rest);
      return `${ws.name}: ${type} ${text.replace(/\s+/g, " ").slice(0, 60)}`;
    } catch {
      return "";
    }
  }

  /** Returns a failure message when a goal or orchestration touched since t0 has failed. */
  async function failFastCheck(t0) {
    const goals = (await withLimit(invoke("goals_list"), 5000)) ?? [];
    for (const g of goals) {
      if (g.updatedAt >= t0 && ["failed", "budget", "stuck", "blocked"].includes(g.status)) return `fail-fast: goal ${g.status}: ${g.reason ?? g.objective ?? g.id}`;
    }
    const orchs = (await withLimit(invoke("orchestrations_list"), 5000)) ?? [];
    for (const o of orchs) {
      if (o.updatedAt >= t0 && o.status === "failed") {
        const p = (o.parts ?? []).find((x) => x.status === "failed");
        return `fail-fast: orchestration failed: ${p ? p.title : o.summary ?? o.id}: ${(p?.reason ?? o.error ?? "no detail").toString().slice(0, 200)}`;
      }
    }
    return null;
  }

  /**
   * opts.always: runs even when a single step is selected (cheap prerequisites).
   * opts.failFast (default true): fail at once when a goal fails / hits a budget / gets stuck, or an
   *   orchestration fails, during the step. Set false for steps that expect those states.
   * opts.timeoutMs (default 8 min, env ORBIT_E2E_STEP_TIMEOUT_MIN): hard per-step limit.
   */
  async function step(name, fn, opts = {}) {
    if (catalog && !catalog[name]) throw new Error(`Missing step metadata: ${name}`);
    if (selected ? !selected.has(name) : only && only !== name && !opts.always) return;
    const t0 = Date.now();
    const timeoutMs = opts.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    const errorsBefore = pageErrors.length;
    current = { name, t0 };
    console.log(`▶ ${name} (${clock()})`);
    writeProgress();
    const skips = [];
    const realLog = console.log;
    console.log = (...a) => {
      const line = a.join(" ");
      if (/\bskipped\b/i.test(line)) skips.push(line.trim().replace(/^[()\s]+|[()\s]+$/g, ""));
      realLog(...a);
    };
    const timers = [];
    let abort;
    const watchdog = new Promise((_, reject) => { abort = reject; });
    watchdog.catch(() => {});
    let beating = false;
    timers.push(setInterval(async () => {
      if (beating) return;
      beating = true;
      try {
        const act = await activity();
        if (act) lastActivity = act;
        realLog(`… ${name} still running ${fmtDur(Date.now() - t0)} | ${lastActivity || "no activity yet"}`);
        writeProgress();
      } catch {} finally { beating = false; }
    }, HEARTBEAT_MS));
    if (opts.failFast !== false) {
      let checking = false;
      timers.push(setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
          const msg = await failFastCheck(t0);
          if (msg) abort(new Error(msg));
        } catch {} finally { checking = false; }
      }, FAILFAST_MS));
    }
    timers.push(setTimeout(() => abort(new Error(`step timed out after ${Math.round((timeoutMs / 60_000) * 10) / 10}m`)), timeoutMs));
    let body;
    let aborted = false;
    try {
      for (const dep of catalog?.[name]?.needs ?? []) {
        if (only && !selected?.has(dep)) throw new Error(`step "${name}" needs the full suite or --group (missing ${dep})`);
        const result = results.find(r => r.name === dep);
        if (result && !result.ok) throw new Error(`prerequisite failed: ${dep}`);
      }
      body = Promise.resolve().then(fn);
      body.catch(() => {});
      try {
        await Promise.race([body, watchdog]);
      } catch (e) {
        aborted = /^(fail-fast: |step timed out)/.test(e.message);
        throw e;
      }
      const bad = pageErrors.slice(errorsBefore).map(String).filter((e) => FATAL_PAGE_ERROR.test(e) && !HARMLESS_PAGE_ERRORS.some((h) => h.test(e)));
      if (bad.length) throw new Error(`page error during the step: ${bad[0].split(/\r?\n/)[0].slice(0, 300)}`);
      const entry = { name, ok: true, ms: Date.now() - t0 };
      if (skips.length) entry.skipped = skips[0];
      results.push(entry);
      realLog(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)${entry.skipped ? ` [skipped: ${entry.skipped}]` : ""}`);
    } catch (e) {
      results.push({ name, ok: false, ms: Date.now() - t0, error: e.message, pageErrors: pageErrors.slice(-5) });
      realLog(`  ✗ ${name}: ${e.message}`);
      for (const err of pageErrors.splice(0)) realLog(`      page error: ${String(err).split("\n").slice(0, 4).join(" | ")}`);
      await shot(`FAIL-${name}`).catch(() => {});
      if (aborted && body) {
        // The body cannot be cancelled: give its finally blocks (settings restore) up to 20s to run.
        const settled = await Promise.race([body.then(() => true, () => true), sleep(20_000).then(() => false)]);
        if (!settled) realLog("      (step body still running after 20s; continuing)");
      }
    } finally {
      for (const t of timers) { clearInterval(t); clearTimeout(t); }
      console.log = realLog;
      current = null;
      writeProgress();
    }
  }

  function writeReport(totalMs) {
    const c = counts();
    const failed = results.filter((r) => !r.ok);
    const skipped = results.filter((r) => r.skipped);
    const esc = (t) => String(t ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ");
    const lines = [
      "# Orbit e2e report", "",
      `- Started: ${new Date(runStart).toISOString()}`,
      `- Total time: ${fmtDur(totalMs)}`,
      `- Steps: ${results.length} (passed ${c.passed}, failed ${c.failed}, skipped ${c.skipped})`, "",
      "## Failed steps", "",
    ];
    if (failed.length) {
      lines.push("| Step | Duration | Reason |", "| --- | --- | --- |");
      for (const r of failed) lines.push(`| ${r.name} | ${fmtDur(r.ms ?? 0)} | ${esc(r.error).slice(0, 400)} |`);
    } else lines.push("None.");
    lines.push("", "## Skipped steps", "");
    if (skipped.length) for (const r of skipped) lines.push(`- ${r.name}: ${esc(r.skipped)}`);
    else lines.push("None.");
    const file = path.join(scratch, "e2e-report.md");
    try { fs.mkdirSync(scratch, { recursive: true }); fs.writeFileSync(file, lines.join("\n") + "\n"); } catch {}
    return file;
  }

  async function finish() {
    await quit();
    const failed = results.filter((r) => !r.ok);
    fs.writeFileSync(path.join(scratch, "results.json"), JSON.stringify(results, null, 2));
    const report = writeReport(Date.now() - runStart);
    writeProgress();
    console.log(`\nReport: ${report}`);
    if (failed.length) {
      console.log("Failed steps:");
      for (const r of failed) console.log(`  ✗ ${r.name}: ${String(r.error).split(/\r?\n/)[0].slice(0, 160)}`);
    }
    console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
    process.exit(failed.length ? 1 : 0);
  }

  return { home, launch, quit, processId: () => app?.pid, cdp, js, waitFor, until, key, chord, type, shot, invoke, setFileInputFiles, autoConfirm, setMainRepo, mainRepo, withTempRepo, removeRepo, step, finish, results, consoleErrors: () => [...pageErrors] };
}

// ── UI helpers shared by scenarios ───────────────────────────
/** Number of completed turns rendered in the open workspace. */
export const TURN_ENDS = `return document.querySelectorAll('[data-turn-end]').length`;

export function uiHelpers(h) {
  /**
   * Creates a workspace through the dialog and resolves once it exists and is the one on screen
   * (worktree creation takes a few seconds; until then the previous workspace is still showing).
   */
  async function newWorkspace({ prompt, name, agent = "claude", model, profile }) {
    if (agent === "codex" && !model) model = E2E_CODEX_MODEL;
    const known = new Set((await h.invoke("list_workspaces")).map((w) => w.id));
    const dialog = `return !!document.querySelector('textarea[placeholder^="Describe the task"]')`;
    // Use the global New workspace action: Ctrl+N creates a file while Code is visible.
    if (await h.js(`return !!document.querySelector('[data-code-view]')`)) await h.key("1", { alt: true });
    await h.key("n", { ctrl: true });
    if (!(await h.until("new workspace dialog (key)", async () => h.js(dialog), 3000, 250).catch(() => false))) {
      await h.js(`document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true })); return true`);
    }
    await h.waitFor("new workspace dialog", dialog, 5000).catch(async (e) => {
      const seen = await h.js(`return { active: document.activeElement?.tagName, overlays: [...document.querySelectorAll('.fixed.inset-0')].map((e) => e.innerText.slice(0, 40)), h1: document.querySelector('h1')?.innerText }`);
      throw new Error(`${e.message} (page: ${JSON.stringify(seen)})`);
    });
    await h.js(`document.querySelector('textarea[placeholder^="Describe the task"]').focus()`);
    await h.type(prompt);
    if (name || profile || model) await h.js(`document.querySelector('[data-testid=workspace-options][aria-expanded=false]')?.click()`);
    if (name) {
      await h.js(`document.querySelector('input[placeholder="Name (optional)"]').focus()`);
      await h.type(name);
    }
    // The agent is picked in the model menu; Escape closes only the menu.
    await h.js(`document.querySelector('[data-testid=new-workspace] button[aria-label^="Model:"]').click()`);
    await h.waitFor("agent choice", `return !!document.querySelector('[data-model-menu] [data-agent]')`, 5000);
    await h.js(`document.querySelector('[data-model-menu] [data-agent=${agent === "codex" ? "codex" : "claude"}]').click()`);
    await h.key("Escape");
    if (profile) {
      await h.js(`document.querySelector('[data-testid=workspace-options][aria-expanded=false]')?.click()`);
      await h.js(`
        const sel = document.querySelector('[data-testid=role-select]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(profile)});
        sel.dispatchEvent(new Event('change', { bubbles: true }));`);
    }
    if (model) {
      await h.js(`
        const sel = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === ${JSON.stringify(model)}));
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(model)});
        sel.dispatchEvent(new Event('change', { bubbles: true }));`);
    }
    if (!prompt && name) await h.js(`[...document.querySelectorAll('[data-testid=new-workspace] button')].find(b => b.innerText.trim() === 'Create').click()`);
    else await h.key("Enter", { ctrl: true });
    const ws = await h.until("new workspace created", async () => (await h.invoke("list_workspaces")).find((w) => !known.has(w.id)), 60_000, 500);
    await h.waitFor("new workspace on screen", `return document.querySelector('header h1')?.innerText === ${JSON.stringify(ws.name)}`, 15_000);
    return ws;
  }

  /** Opens the Ship panel if it isn't already (its open state persists between runs). */
  async function openShip() {
    const isOpen = `return [...document.querySelectorAll('aside')].some(a => /CHANGES/i.test(a.innerText))`;
    if (!(await h.js(isOpen))) await h.js(`[...document.querySelectorAll('header button')].find(b => /Ship/.test(b.innerText))?.click()`);
    await h.waitFor("Ship panel open", isOpen, 5000);
  }

  /** Runs a pinned skill chip by its label (chips render uppercase). */
  async function clickChip(label) {
    await h.js(`document.querySelector('[data-composer-more][aria-expanded=false]')?.click()`);
    await h.js(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label.toUpperCase())}).click()`);
    // Chips open a preview first; confirm it.
    await h.waitFor("skill preview", `return !!document.querySelector('[data-skill-preview]')`, 5000);
    await h.js(`[...document.querySelectorAll('[data-skill-preview] button')].find(b => /run in this workspace/i.test(b.innerText)).click()`);
  }

  /** Waits until the open workspace has more completed turns than `before`. */
  async function waitTurn(before, timeoutMs = 240_000) {
    await h.waitFor("turn completed", `${TURN_ENDS} > ${before}`, timeoutMs);
  }

  const lastMessage = () => h.js(`return [...document.querySelectorAll('.prose-chat')].at(-1)?.innerText ?? ''`);

  async function workspaceView() {
    await h.js(`const row = [...document.querySelectorAll('aside li button')].find(b => b.getBoundingClientRect().width > 0); row?.click()`);
  }
  return { newWorkspace, workspaceView, openShip, clickChip, waitTurn, lastMessage };
}
