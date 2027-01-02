// Installs real Windows installers on a throwaway machine and checks that the app opens and keeps its data.
//   bun scripts/installer-check.mjs <previous-setup.exe> <new-setup.exe>
// 1. installs the previous release and makes sample data with it, 2. installs the new build over it and
// compares everything, 3. starts it once more, and once with no data at all. No agent is started and no
// account is needed. It replaces the Orbit installed for this user, so it only runs on a CI machine.
import { Database } from "bun:sqlite";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHarness, sleep } from "./e2e-harness.mjs";

if (!process.env.CI) throw new Error("This replaces your installed Orbit. It is meant for a CI machine only.");
const [previous, next] = process.argv.slice(2).map((p) => path.resolve(p));
const exe = path.join(process.env.LOCALAPPDATA, "Orbit", "orbit.exe");
const scratch = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "orbit-installer-check");
const db = path.join(scratch, "home", "state.db");
const powershell = (script) => execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim();
const said = (what) => console.log(`ok  ${what}`);

function install(setup, what) {
  execFileSync(setup, ["/S"], { timeout: 180_000 });
  const hash = createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
  said(`${what} installed`);
  return hash;
}

/** What the machine shows when the app did not come up. */
function explain(name) {
  const shots = path.join(scratch, "shots");
  fs.mkdirSync(shots, { recursive: true });
  process.env.CHECK_SHOT = path.join(shots, `${name}-desktop.png`);
  console.error(powershell(`
    Get-Process orbit -ErrorAction SilentlyContinue | Format-List Id, MainWindowTitle, StartTime, Responding
    Get-CimInstance Win32_Process | Where-Object Name -in 'orbit.exe','msedgewebview2.exe' | Format-List ProcessId, ParentProcessId, CommandLine
    Get-NetTCPConnection -LocalPort 9333 -ErrorAction SilentlyContinue | Format-Table LocalAddress, State, OwningProcess
    Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application' -ErrorAction SilentlyContinue | Format-Table Name
    Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Application Error'} -MaxEvents 3 -ErrorAction SilentlyContinue | Format-List Message
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $i = New-Object Drawing.Bitmap $b.Width, $b.Height
    [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
    $i.Save($env:CHECK_SHOT)
    try { (Invoke-WebRequest -UseBasicParsing http://127.0.0.1:9333/json -TimeoutSec 5).Content } catch { "$_" }`));
}

/** Starts the installed app, runs `check` in it, and makes sure its window was open and it did not crash. */
async function inApp(name, folder, check) {
  process.env.ORBIT_E2E_EXE = exe;
  const h = createHarness({ scratch: folder });
  try {
    await h.launch();
  } catch (e) {
    explain(name);
    throw e;
  }
  try {
    await h.waitFor("the first screen", `return document.querySelector("#root")?.innerText.trim().length > 20`, 60_000);
    const result = await check(h);
    await sleep(10_000);
    const window = powershell(`(Get-Process -Id ${h.processId()}).MainWindowTitle`);
    assert.match(window, /Orbit/, "the window is open");
    await h.shot(name);
    assert.deepEqual(h.consoleErrors(), [], "no errors in the window");
    said(`${name}: window "${window}" open, no crash, no errors`);
    return result;
  } catch (e) {
    await h.shot(`${name}-failed`).catch(() => {});
    console.error("Window errors:", h.consoleErrors());
    throw e;
  } finally {
    await h.quit();
  }
}

/** What has to be the same before and after. */
async function everything({ invoke }) {
  const workspaces = await invoke("list_workspaces");
  const repos = await invoke("list_repos");
  return {
    repos,
    chats: workspaces.map(({ id, name, branch, path, agent, model, status, pinned }) => ({ id, name, branch, path, agent, model, status, pinned })),
    events: Object.fromEntries(await Promise.all(workspaces.map(async (w) => [w.id, await invoke("load_events", { id: w.id })]))),
    templates: await invoke("template_list"),
    backlog: await invoke("backlog_list", { repoId: repos[0].id }),
  };
}

const KEPT = { accessPending: false, claudePermissionMode: "acceptEdits", codexSandbox: "workspace-write", approvalsMode: "rules", branchPrefix: "sample/", defaultAgent: "codex" };
const CHATS = [["Fix the sample greeting", "claude"], ["Add a test for the total", "codex"]];

fs.rmSync(scratch, { recursive: true, force: true });
// CI runs as administrator, where WebView2 takes extra arguments from the machine's policy and not from the environment.
powershell(`$k = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'; New-Item -Path $k -Force | Out-Null; Set-ItemProperty -Path $k -Name 'orbit.exe' -Value '--remote-debugging-port=9333'`);
const oldHash = install(previous, "the previous release");
await inApp("1-previous-first-start", scratch, async ({ invoke }) => {
  await invoke("update_settings", { patch: KEPT });
  const repo = await invoke("create_sample_project");
  await invoke("set_repo_trusted", { repoId: repo.id, trusted: true });
  for (const [name, agent] of CHATS) await invoke("create_workspace", { repoId: repo.id, name, agent, prompt: null });
  await invoke("template_save", { input: { name: "Sample template", body: "Look at {{path}}" } });
  await invoke("backlog_add", { input: { repoId: repo.id, text: "A sample task for later" } });
});

// A finished turn in each chat, as an agent would have left it.
{
  const store = new Database(db);
  const add = store.prepare("INSERT INTO events (workspace_id, ts, payload) VALUES (?, ?, ?)");
  for (const { id, name } of store.query("SELECT id, name FROM workspaces").all()) {
    for (const event of [{ type: "userMessage", text: `Please: ${name}` }, { type: "turnStarted" }, { type: "message", text: `Sample answer about ${name}` }, { type: "turnCompleted", isError: false, interrupted: false }])
      add.run(id, Date.now(), JSON.stringify(event));
    store.prepare("UPDATE workspaces SET status = 'done' WHERE id = ?").run(id);
  }
  store.close();
}
const before = await inApp("2-previous-with-data", scratch, everything);
assert.equal(before.chats.length, CHATS.length);
assert.ok(before.chats.every((c) => before.events[c.id].length === 4), "the sample turns are readable in the previous release");
const version = (file) => {
  const store = new Database(file, { readonly: true });
  const [{ user_version }] = store.query("PRAGMA user_version").all();
  const [{ integrity_check }] = store.query("PRAGMA integrity_check").all();
  const chats = store.query("SELECT count(*) AS n FROM workspaces").get().n;
  store.close();
  assert.equal(integrity_check, "ok");
  return { user_version, chats };
};
const old = version(db);

assert.notEqual(install(next, "the new build, over the previous one"), oldHash, "the program was replaced");
const after = await inApp("3-new-after-upgrade", scratch, async (h) => {
  const all = await everything(h);
  const settings = await h.invoke("get_settings");
  for (const [key, value] of Object.entries(KEPT)) assert.deepEqual(settings[key], value, `setting ${key}`);
  for (const [name] of CHATS) await h.waitFor(`${name} in the window`, `return document.body.innerText.includes(${JSON.stringify(name)})`, 20_000);
  await h.key("4", { alt: true });
  await h.waitFor("Tasks with both chats", `const t = document.querySelector('[data-testid=tasks]')?.innerText ?? ""; return ${JSON.stringify(CHATS.map(([n]) => n))}.every((n) => t.includes(n))`, 20_000);
  await h.shot("3-tasks");
  await h.key("n", { ctrl: true });
  await h.waitFor("New chat", `return document.body.innerText.includes("What should we work on?")`, 20_000);
  const agents = (await h.invoke("agent_catalog")).map((a) => a.id);
  assert.deepEqual(agents, ["claude", "codex", "antigravity", "grok"]);
  return all;
});
assert.deepEqual(after, before, "projects, chats, messages, templates and backlog are the same");
said("projects, chats, messages, templates, backlog and settings survived the upgrade");
const now = version(db);
const backups = fs.readdirSync(`${db}.backups`).filter((f) => f.endsWith(".db")).map((f) => version(path.join(`${db}.backups`, f)));
console.log({ old, now, backups });
assert.ok(now.user_version > old.user_version && now.chats === old.chats);
assert.ok(backups.some((b) => b.user_version === old.user_version && b.chats === old.chats), "a copy of the old data was kept");
said("the old data was copied before the upgrade");

assert.deepEqual(await inApp("4-new-second-start", scratch, everything), before);
await inApp("5-new-without-data", path.join(scratch, "fresh"), async () => {});
const crashes = powershell(`@(Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Application Error','Windows Error Reporting'} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'orbit.exe' }).Count`);
assert.equal(crashes, "0", "Windows recorded no crash of Orbit");
said("Windows recorded no crash");
