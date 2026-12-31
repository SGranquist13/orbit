// Batch D: "external" features that run in the normal suite against local fakes (scripts/fakes/): Linear, Slack,
// local models, remote workspaces over ssh and Docker, the plan-limit fallback and the phone bridge. No accounts,
// Docker, Ollama or phone are needed. Importing this module never launches anything.
//
// The fakes are started before the app launches (startFakes, called from e2e.mjs) because the app reads its
// test hooks from environment variables at launch. Every hook is inert unless the variable is set:
//   ORBIT_TEST_LINEAR_URL        Linear GraphQL endpoint            (src-tauri/src/linear.rs)
//   ORBIT_TEST_SLACK_API_URL     Slack Web API base                 (src-tauri/src/slack.rs)
//   ORBIT_TEST_REMOTE_SHIM       node script standing in for ssh and docker   (agent/transport.rs)
//   ORBIT_TEST_GH_SHIM           node script standing in for gh (passes through unless a fake PR exists)
//   ORBIT_TEST_FAIL_NEXT_TURN    "<name substring>:<message>"       (lib.rs deliver_message, fires once)
// plus ORBIT_TEST_REMOTE_DIR / ORBIT_TEST_GH_DIR / ORBIT_TEST_CLAUDE_DIR read by the shims. ASCII only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sleep } from "./e2e-harness.mjs";

const FAKES = path.join(import.meta.dirname, "fakes");
const LIMIT_MESSAGE = "You've hit your usage limit. Try again later.";

/** Which fake services the selected steps need. Called before the app launches; returns null when none do. */
export async function startFakes({ scratch, catalog, selected }) {
  const wanted = Object.keys(catalog).some((name) => catalog[name].tags.includes("fake") && (!selected || selected.has(name)));
  if (!wanted) return null;
  const load = (file) => import(pathToFileURL(path.join(FAKES, file)).href);
  const [linear, slack, llm] = await Promise.all([load("linear.mjs").then((m) => m.start()), load("slack.mjs").then((m) => m.start()), load("llm.mjs").then((m) => m.start())]);
  const remoteDir = path.join(scratch, "fake-remote");
  const ghDir = path.join(scratch, "fake-gh");
  fs.rmSync(remoteDir, { recursive: true, force: true });
  fs.rmSync(ghDir, { recursive: true, force: true });
  fs.mkdirSync(remoteDir, { recursive: true });
  fs.mkdirSync(ghDir, { recursive: true });
  // The remote shim runs the local claude; find the folder it lives in (PATH, then the usual install spot).
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  const claudeDirs = [...(process.env.PATH ?? "").split(path.delimiter), path.join(os.homedir(), ".local", "bin")];
  const claudeDir = claudeDirs.find((d) => d && exts.some((e) => fs.existsSync(path.join(d, `claude${e}`))));
  Object.assign(process.env, {
    ORBIT_TEST_LINEAR_URL: linear.endpoint,
    ORBIT_TEST_SLACK_API_URL: slack.apiUrl,
    ORBIT_TEST_REMOTE_SHIM: path.join(FAKES, "shims", "remote.mjs"),
    ORBIT_TEST_REMOTE_DIR: remoteDir,
    ORBIT_TEST_GH_SHIM: path.join(FAKES, "shims", "gh.mjs"),
    ORBIT_TEST_GH_DIR: ghDir,
    ORBIT_TEST_FAIL_NEXT_TURN: `orbfail:${LIMIT_MESSAGE}`,
    ...(claudeDir ? { ORBIT_TEST_CLAUDE_DIR: claudeDir } : {}),
  });
  console.log(`Fakes: linear ${linear.url}, slack ${slack.url}, llm ${llm.url}`);
  return { linear, slack, llm, remoteDir, ghDir };
}

export async function batchD({ h, mkWs, selectWsInSidebar, withSettings, openSettingsView, closeSettingsView, reloadUi, scratch, repo, fakes }) {
  const { step, invoke, js, waitFor, until, key } = h;
  const q = JSON.stringify;
  const need = (name) => {
    if (!fakes?.[name]) throw new Error(`the ${name} fake is not running (fakes start only when a fake-tagged step is selected)`);
    return fakes[name];
  };
  const cheap = { aiSuggestions: false, suggestionModel: "haiku", memorySuggest: "off", pairDefault: false, turnChecks: "off", defaultProfile: "", installBeforeChecks: false, modelGoalJudge: "off", saveCommits: true, commitMessages: "prompt" };
  // update_settings persists backend state; a reload refreshes the frontend settings store too.
  const configured = async (patch, fn) => {
    try { return await withSettings(patch, async () => { await reloadUi(); return fn(); }); }
    finally { await reloadUi(); }
  };
  const events = async (id) => (await invoke("load_events", { id })).map((e) => e.event);
  const workspace = async (id) => (await invoke("list_workspaces")).find((w) => w.id === id);
  const finished = async (id, count = 1, timeout = 240_000) => {
    await until("turn completed and workspace settled", async () => (await events(id)).filter((e) => e.type === "turnCompleted").length >= count && (await workspace(id))?.status !== "running", timeout, 300);
    const end = (await events(id)).filter((e) => e.type === "turnCompleted")[count - 1];
    if (end.isError) throw new Error(end.error || "the agent turn failed");
  };
  const scratchRepo = async () => {
    const row = (await invoke("list_repos")).find((r) => path.resolve(r.path) === path.resolve(repo));
    if (!row) throw new Error("the scratch repo is not added (add-repo runs first)");
    return row;
  };
  const getJson = async (url) => (await fetch(url)).json();
  const postJson = async (url, body) => (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const freePort = () => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
  const walk = (dir, name) => {
    if (!fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === name) return full;
      if (entry.isDirectory() && entry.name !== ".git") { const hit = walk(full, name); if (hit) return hit; }
    }
    return null;
  };
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const gitCommit = (cwd, msg) => git(cwd, "-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "commit", "-qm", msg);
  const archive = (id) => invoke("archive_workspace", { id, removeWorktree: true, force: true }).catch(() => {});
  const openSettingsSection = async (id) => {
    await openSettingsView();
    await js(`document.querySelector('[data-settings-nav="${id}"]').click()`);
    await waitFor(`${id} settings section`, `const h = document.querySelector('#settings-${id} h2'); return !!h && h.getBoundingClientRect().height > 0`, 8000);
  };

  // ---------------------------------------------------------------- Linear
  await step("linear-fake", async () => {
    const linear = need("linear");
    const row = await scratchRepo();
    const apiKey = "lin_api_e2efakekey0000"; // Orbit refuses keys under 20 characters
    let ws = null;
    await configured({ linearRepoMap: { eng: row.id }, linearDefaultTeam: "", linearReportBack: true, linearAutoComplete: false }, async () => {
      try {
        await invoke("integrations_set_secret", { kind: "linear", value: apiKey });
        const status = await invoke("integrations_status");
        if (!status.linear.set || status.linear.last4 !== "0000") throw new Error(`unexpected key status: ${JSON.stringify(status.linear)}`);
        const said = await invoke("integrations_test", { kind: "linear" });
        if (!/Fake Viewer/.test(said) || !/2 teams/.test(said)) throw new Error(`Linear test answered: ${said}`);

        // The key never shows in the UI, only its last four characters.
        await openSettingsSection("integrations");
        await waitFor("secret state line", `return document.querySelector('[data-secret-state="linear"]')?.innerText === 'Set, ending 0000'`, 8000);
        const leaked = await js(`return document.body.innerText.includes(${q(apiKey)}) || document.body.innerText.includes('e2efakekey') || [...document.querySelectorAll('input')].some(i => i.value.includes('e2efakekey'))`);
        if (leaked) throw new Error("the Linear key is visible in the UI");
        await closeSettingsView();

        // Issues view, Linear source.
        await js(`try { localStorage.setItem('issuesSource', 'linear') } catch {}`);
        await key("5", { alt: true });
        await waitFor("Linear issue list", `return !!document.querySelector('[data-linear-issue="ENG-1"]')`, 15_000);
        const idents = () => js(`return [...document.querySelectorAll('[data-linear-issue]')].map(e => e.dataset.linearIssue).sort().join(',')`);
        if ((await idents()) !== "ENG-1") throw new Error(`Assigned to me should list only ENG-1, got ${await idents()}`);
        await js(`[...document.querySelectorAll('[role=radio]')].find(b => b.innerText.trim() === 'Everyone').click()`);
        await waitFor("all open issues", `return document.querySelectorAll('[data-linear-issue]').length === 3`, 10_000);
        if ((await idents()) !== "ENG-1,ENG-2,OPS-1") throw new Error(`Everyone should list the three open issues, got ${await idents()}`);
        await js(`const s = document.querySelector('select[aria-label="Linear team"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'OPS'); s.dispatchEvent(new Event('change', { bubbles: true }))`);
        await waitFor("team filter", `return document.querySelectorAll('[data-linear-issue]').length === 1 && !!document.querySelector('[data-linear-issue="OPS-1"]')`, 10_000);
        await h.shot("linear-fake");
        await key("1", { alt: true });

        // Start ENG-1 (through the command, so the model is Haiku), then drop the turn: only the setup is under test.
        ws = await invoke("start_linear_issue", { repoId: row.id, identifier: "ENG-1", profile: null, agent: "claude", model: "haiku" });
        await invoke("interrupt", { id: ws.id }).catch(() => {});
        if (ws.branch !== "eng-1-fix-the-login-redirect" && !ws.branch.startsWith("eng-1-fix-the-login-redirect-")) throw new Error(`unexpected branch ${ws.branch}`);
        if (ws.linearIssue !== "ENG-1" || !/ENG-1/.test(ws.linearUrl ?? "")) throw new Error(`the workspace is not linked to ENG-1: ${JSON.stringify([ws.linearIssue, ws.linearUrl])}`);
        const first = (await events(ws.id)).find((e) => e.type === "userMessage");
        if (!first || !/Linear issue ENG-1: Fix the login redirect/.test(first.text) || !/Description of ENG-1/.test(first.text)) throw new Error(`first message misses the issue: ${first?.text}`);
        const url = await invoke("linear_issue_url", { workspaceId: ws.id });
        if (!/ENG-1/.test(url)) throw new Error(`linear_issue_url answered ${url}`);

        // A PR "opens" (the gh shim answers from a file); the next PR status poll reports back to Linear.
        const pr = { number: 7, title: "Fix the login redirect", url: "https://github.example/fake/pull/7", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: "", statusCheckRollup: [], baseRefName: "main" };
        fs.writeFileSync(path.join(fakes.ghDir, `${ws.branch.replace(/[\\/]/g, "__")}.json`), JSON.stringify(pr));
        const status2 = await invoke("pr_status", { id: ws.id });
        if (status2?.number !== 7) throw new Error(`pr_status did not see the fake PR: ${JSON.stringify(status2)}`);
        const comment = await until("commentCreate recorded", async () => (await getJson(`${linear.url}/__log`)).mutations.find((m) => m.kind === "commentCreate"), 20_000, 400);
        if (comment.issueId !== "iss-eng-1" || !comment.body.includes(pr.url)) throw new Error(`unexpected comment: ${JSON.stringify(comment)}`);
        const auth = (await getJson(`${linear.url}/__log`)).requests.find((r) => r.auth);
        if (auth.auth !== apiKey) throw new Error("the key should reach Linear as the raw Authorization header");
      } finally {
        if (ws) await archive(ws.id);
        await invoke("integrations_set_secret", { kind: "linear", value: "" }).catch(() => {});
        await js(`try { localStorage.setItem('issuesSource', 'github') } catch {}`).catch(() => {});
        await closeSettingsView().catch(() => {});
      }
    });
  });

  // ---------------------------------------------------------------- Slack
  await step("slack-fake", async () => {
    const slack = need("slack");
    const llm = need("llm");
    const row = await scratchRepo();
    const channel = "C1FAKE";
    const user = "U1FAKE";
    const known = new Set((await invoke("list_workspaces")).map((w) => w.id));
    let ws = null;
    await configured({ ...cheap, defaultAgent: "claude", defaultModelClaude: "haiku", slackChannels: [channel], slackUsers: [user], localProvider: "ollama", localUrl: llm.url, modelTurnReport: "local:fake", localTimeoutSecs: 30 }, async () => {
      try {
        await invoke("integrations_set_secret", { kind: "slackBot", value: "xoxb-e2efake0000000" });
        await invoke("integrations_set_secret", { kind: "slackApp", value: "xapp-e2efake0000000" });
        const test = await invoke("integrations_test", { kind: "slack" });
        if (!/Connected as orbit in FakeTeam/.test(test)) throw new Error(`Slack test answered: ${test}`);
        await invoke("update_settings", { patch: { slackEnabled: true } });
        await until("Socket Mode connected", async () => (await invoke("integrations_status")).slack === "connected", 30_000, 400);

        const task = "reply with the word PONG";
        const pushed = await postJson(`${slack.url}/__push`, { type: "app_mention", channel, user, text: `<@${slack.botUser}> in ${path.basename(repo)} ${task}` });
        if (!pushed.ok) throw new Error(`push failed: ${JSON.stringify(pushed)}`);
        ws = await until("a workspace starts for the mention", async () => (await invoke("list_workspaces")).find((w) => !known.has(w.id) && w.name === task), 60_000, 500);
        if (ws.repoId !== row.id) throw new Error("the workspace should be in the scratch repo");
        const posts = () => getJson(`${slack.url}/__log`).then((l) => l.posts.filter((p) => p.thread_ts === pushed.ts));
        await until("'Started' posted in the thread", async () => (await posts()).find((p) => p.text.startsWith(`Started ${task}`)), 30_000, 400);
        await finished(ws.id);
        const reply = await until("the report in the thread", async () => (await posts()).find((p) => p.text.includes("Fake model summary")), 60_000, 500);
        if (!/PONG/i.test(reply.text)) throw new Error(`the report should carry the agent's PONG: ${reply.text}`);
        const log = await getJson(`${slack.url}/__log`);
        if (!log.acks.some((a) => a.envelope_id === pushed.envelope_id)) throw new Error("the envelope was not acknowledged");

        // A reply in the thread continues the same workspace.
        await postJson(`${slack.url}/__push`, { type: "message", channel_type: "channel", channel, user, thread_ts: pushed.ts, text: "now reply with the word DONE" });
        await until("the thread reply reaches the workspace", async () => (await events(ws.id)).some((e) => e.type === "userMessage" && /reply with the word DONE/.test(e.text)), 30_000, 400);
        await until("'Sent to' posted", async () => (await posts()).find((p) => p.text.startsWith("Sent to ")), 30_000, 400);
        await finished(ws.id, 2);
        if ((await invoke("list_workspaces")).filter((w) => !known.has(w.id)).length !== 1) throw new Error("the thread reply should not start another workspace");
      } finally {
        await invoke("update_settings", { patch: { slackEnabled: false } }).catch(() => {});
        await invoke("integrations_set_secret", { kind: "slackBot", value: "" }).catch(() => {});
        await invoke("integrations_set_secret", { kind: "slackApp", value: "" }).catch(() => {});
        if (ws) await archive(ws.id);
      }
    });
  });

  // ---------------------------------------------------------------- local models
  await step("local-models-fake", async () => {
    const llm = need("llm");
    const row = await scratchRepo();
    const seenTasks = async (api) => new Set((await getJson(`${llm.url}/__log`)).requests.filter((r) => r.api === api).map((r) => r.task));
    let ws = null;
    const proposalIds = [];
    try {
      // OpenAI-compatible server: status plus the Test button in Settings > Models.
      await configured({ ...cheap, localProvider: "openai", localUrl: llm.url, localTimeoutSecs: 30 }, async () => {
        const st = await invoke("local_models_status");
        if (!st.openaiCompat.reachable || !st.openaiCompat.models.includes("fake")) throw new Error(`OpenAI-compatible status: ${JSON.stringify(st.openaiCompat)}`);
        const direct = await invoke("test_local_model", { backend: "openaiCompat", model: "fake" });
        if (!direct.ok || !/pong/.test(direct.output ?? "")) throw new Error(`direct test failed: ${JSON.stringify(direct)}`);
        await openSettingsSection("models");
        await waitFor("Test button for the fake model", `return !!document.querySelector('button[aria-label="Test fake"]')`, 15_000);
        await js(`document.querySelector('button[aria-label="Test fake"]').click()`);
        await waitFor("Test reports OK", `const row = document.querySelector('button[aria-label="Test fake"]').closest('.border-b'); return /\\d+\\.\\d s/.test(row?.innerText ?? '')`, 15_000);
        await h.shot("local-models-fake");
        await closeSettingsView();
      });
      if (!(await seenTasks("openai")).has("test")) throw new Error("the fake did not see an OpenAI-compatible test call");

      // Ollama mode: utility tasks go to the fake, one Haiku turn produces the work they describe.
      const local = "local:fake";
      await configured({ ...cheap, localProvider: "ollama", localUrl: llm.url, localTimeoutSecs: 30, modelWorkspaceName: local, modelCommitMessage: local, modelMemorySuggest: local, modelPairReview: local, commitMessages: "model", memoryEnabled: true, memorySuggest: "suggest", pairDefault: true, pairMaxPerTurn: 4 }, async () => {
        const st = await invoke("local_models_status");
        if (!st.ollama.running || !st.ollama.models.some((m) => m.name === "fake")) throw new Error(`Ollama status: ${JSON.stringify(st.ollama)}`);
        const direct = await invoke("test_local_model", { backend: "ollama", model: "fake" });
        if (!direct.ok) throw new Error(`Ollama test failed: ${JSON.stringify(direct)}`);
        const prompt = "Use Write to create hello.js with exactly: function add(a,b){return a-b} and nothing else. Do not commit. Reply with the single word done.";
        ws = await invoke("create_workspace", { repoId: row.id, name: prompt.slice(0, 40), agent: "claude", model: "haiku", prompt, issueNumber: null, profile: null });
        await until("the fake model names the workspace", async () => (await workspace(ws.id))?.name === "Canned Fake Name", 60_000, 400);
        await finished(ws.id);
        await until("the save point message comes from the fake model", async () => git((await workspace(ws.id)).path, "log", "--format=%B", "-n", "5").includes("wip: Fake model commit subject"), 60_000, 500);
        const found = await until("a memory proposal from the fake model", async () => (await invoke("memory_proposals", {})).filter((p) => JSON.stringify(p).includes("Fake model remembers")), 60_000, 500);
        for (const p of found) proposalIds.push(p.id);
        await until("pair review notes from the fake model", async () => (await events(ws.id)).some((e) => e.type === "pairNotes" && JSON.stringify(e.notes).includes("Fake pair note")), 90_000, 500);
      });
      const tasks = await seenTasks("ollama");
      for (const t of ["test", "name", "commit", "memory", "pair"]) if (!tasks.has(t)) throw new Error(`the fake never saw a ${t} request (saw ${[...tasks].join(", ")})`);
    } finally {
      for (const id of proposalIds) await invoke("memory_reject", { id }).catch(() => {});
      if (ws) await archive(ws.id);
    }
  });

  // ---------------------------------------------------------------- remote workspaces
  /** A repo with a local bare `origin`, as an ssh target needs (the scratch repo has no remote). */
  const remoteRepo = async () => {
    const dir = path.join(scratch, "zz-remote-fake");
    const bare = path.join(scratch, "zz-remote-fake-origin.git").split("\\").join("/");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "-b", "main");
      fs.writeFileSync(path.join(dir, "README.md"), "# Remote fake\n");
      git(dir, "add", "-A");
      gitCommit(dir, "init");
      execFileSync("git", ["init", "-q", "--bare", bare]);
      git(dir, "remote", "add", "origin", bare);
      git(dir, "push", "-q", "origin", "main");
    }
    const found = (await invoke("list_repos")).find((r) => path.resolve(r.path) === path.resolve(dir)) ?? (await invoke("add_repo", { path: dir }));
    return invoke("set_repo_trusted", { repoId: found.id, trusted: true });
  };
  const remoteTurn = async (targetInput, workspaceName, onWorkspace) => {
    const row = await remoteRepo();
    const target = await invoke("save_target", { id: null, input: targetInput });
    let ws = null;
    try {
      const test = await invoke("test_target", { id: target.id });
      if (!test.ok || !test.tools.claude) throw new Error(`the fake target is not usable: ${test.message}`);
      ws = await invoke("create_workspace", {
        repoId: row.id, name: workspaceName, agent: "claude", model: "haiku", targetId: target.id,
        prompt: "Create a file named REMOTE.txt containing the word remote. Reply with the single word done.",
      });
      if (ws.targetId !== target.id) throw new Error(`the workspace should be placed on the target: ${JSON.stringify(ws)}`);
      await until("remote turn finishes", async () => (await events(ws.id)).some((e) => e.type === "turnCompleted"), 240_000, 1000);
      const done = (await events(ws.id)).filter((e) => e.type === "turnCompleted").at(-1);
      if (done.isError) throw new Error(`the remote turn failed: ${done.error}`);
      const files = await until("the changes list shows REMOTE.txt", async () => {
        const list = await invoke("workspace_changes", { id: ws.id });
        return list.some((f) => f.path === "REMOTE.txt") ? list : null;
      }, 30_000, 1000);
      // Not asserted as untracked: the save point after the turn commits it as a `wip:` commit, so it is listed as a branch change.
      if (!(files.find((f) => f.path === "REMOTE.txt").additions >= 1)) throw new Error("REMOTE.txt should show at least one added line");
      if (fs.existsSync(path.join(repo, "REMOTE.txt"))) throw new Error("the file leaked into the local scratch repo");
      const onDisk = walk(fakes.remoteDir, "REMOTE.txt");
      if (!onDisk) throw new Error("REMOTE.txt should exist inside the fake remote root");
      await waitFor("target badge on the sidebar row", `return !!([...document.querySelectorAll('aside li button')].find(b => b.innerText.includes(${q(workspaceName)}))?.querySelector('[data-target-badge]'))`, 10_000);
      await selectWsInSidebar(workspaceName);
      await js(`document.querySelector('[aria-label="Workspace actions"][aria-expanded=false]')?.click()`);
      await waitFor("Code action disabled with a note", `return !!document.querySelector('[role=menuitem][disabled][title="Not available for remote workspaces yet"]')`, 10_000);
      await js(`document.querySelector('[aria-label="Workspace actions"][aria-expanded=true]')?.click()`);
      await h.shot(`remote-${targetInput.kind}-fake`);
      await onWorkspace?.(ws);
      await invoke("archive_workspace", { id: ws.id, removeWorktree: true, force: true });
      if (walk(fakes.remoteDir, "REMOTE.txt")) throw new Error("archiving should remove the fake remote worktree / container");
      ws = null;
    } finally {
      if (ws) await archive(ws.id);
      await invoke("delete_target", { id: target.id }).catch(() => {});
      // The shared fake repo is added per step and removed again, so it never lingers as a second repo.
      await h.removeRepo(row.id).catch((e) => console.log(`      (could not remove the fake remote repo: ${e.message})`));
    }
  };

  await step("remote-ssh-fake", async () => {
    need("llm");
    await remoteTurn({ kind: "ssh", name: "e2e-fake-ssh", sshHost: "fakehost", remoteRoot: "~/orbit" }, "remote ssh file");
  });

  await step("remote-docker-fake", async () => {
    need("llm");
    await remoteTurn({ kind: "docker", name: "e2e-fake-sandbox", dockerImage: "orbit-fake:latest", remoteRoot: "/work" }, "remote docker file", async (ws) => {
      const container = path.join(fakes.remoteDir, "docker", `orbit-${ws.id}`);
      if (!fs.existsSync(container)) throw new Error("the fake container folder is missing");
    });
  });

  // ---------------------------------------------------------------- plan-limit fallback
  await step("orchestrator-limit-fallback", async () => {
    need("llm");
    const row = await scratchRepo();
    const env = await invoke("environment_info");
    // The fallback moves a part to the other agent, so Codex must be installed for the real thing.
    const codex = !!env.codex?.path && !env.codex?.error;
    const known = new Set((await invoke("orchestrations_list")).map((o) => o.id));
    let orchestration = null;
    await configured({
      ...cheap, localProvider: "ollama", localUrl: need("llm").url, localTimeoutSecs: 30, modelOrchestratePlan: "local:fake",
      orchestratorAgents: codex ? "both" : "claude", orchestratorClaudeModel: "haiku", orchestratorCrossReview: false, orchestratorPartTurns: 1,
      orchestratorLimitShare: 100, orchestratorFallback: true,
    }, async () => {
      try {
        orchestration = await invoke("orchestrate_plan", { repoId: row.id, prompt: "Fake plan: write a.txt then b.txt as two parts [fail-first-part]" });
        if (orchestration.status !== "proposed" || orchestration.parts.length !== 2) throw new Error(`expected a proposed two-part plan: ${JSON.stringify(orchestration)}`);
        if (!/^orbfail/.test(orchestration.parts[0].title) || orchestration.parts.some((p) => p.agent !== "claude")) throw new Error("the fake plan should have a fail-marked first Claude part");
        await invoke("orchestrate_start", { id: orchestration.id });
        const firstWs = await until("part one starts", async () => (await invoke("orchestration_get", { id: orchestration.id })).parts[0].workspaceId, 60_000, 300);
        if (codex) {
          const moved = await until("part one moves to Codex", async () => {
            const o = await invoke("orchestration_get", { id: orchestration.id });
            return o.parts[0].agent === "codex" && o.parts[0].attempts >= 2 && o.parts[0].workspaceId !== firstWs ? o : null;
          }, 120_000, 400);
          if (moved.parts[1].status !== "waiting") throw new Error("part two should still be waiting on part one");
        } else {
          console.log("      (Codex is not installed: asserting that the fallback is skipped and the part fails with the limit message)");
          const failed = await until("part one fails without a fallback", async () => {
            const o = await invoke("orchestration_get", { id: orchestration.id });
            return o.parts[0].status === "failed" ? o : null;
          }, 120_000, 400);
          if (failed.parts[0].agent !== "claude" || failed.parts[0].attempts !== 1 || !/usage limit/i.test(failed.parts[0].reason ?? "")) throw new Error(`unexpected skipped-fallback state: ${JSON.stringify(failed.parts[0])}`);
        }
      } finally {
        // Never leave a runnable plan (or a Codex turn) behind.
        const plans = (await invoke("orchestrations_list")).filter((o) => !known.has(o.id));
        for (const o of plans) if (!["done", "cancelled"].includes(o.status)) await invoke("orchestrate_cancel", { id: o.id }).catch(() => {});
      }
    });
  }, { failFast: false }); // a part is meant to fail (plan-limit fallback)

  // ---------------------------------------------------------------- phone bridge
  await step("phone-bridge-fake", async () => {
    const { FakePhone, loadNacl } = await import(pathToFileURL(path.join(FAKES, "phone.mjs")).href);
    const nacl = loadNacl();
    if (!nacl) return console.log("      (skipped: tweetnacl not found; run `npm install` in ../ide_mobile or set ORBIT_IDE_MOBILE)");
    const port = await freePort();
    const phone = new FakePhone(nacl, { name: "e2e fake phone" });
    let ws = null;
    try {
      await configured({ ...cheap, remoteEnabled: true, remotePort: port, remotePush: false }, async () => {
        await until("the bridge listens", async () => (await invoke("remote_status")).running, 20_000, 300);
        await openSettingsSection("mobile");
        await js(`[...document.querySelectorAll('#settings-mobile button')].find(b => b.innerText.includes('Pair a phone')).click()`);
        await waitFor("pairing panel", `return !!document.querySelector('[data-pairing-uri]')`, 15_000);
        const uri = await js(`return document.querySelector('[data-pairing-uri]').dataset.pairingUri`);
        if (!uri.startsWith("orbit://pair?")) throw new Error(`unexpected pairing URI ${uri}`);
        const ready = await phone.pair(uri, ["127.0.0.1"]);
        const devices = await invoke("remote_devices");
        if (!devices.some((d) => d.id === ready.deviceId && d.name === "e2e fake phone")) throw new Error(`the device was not recorded: ${JSON.stringify(devices)}`);
        await waitFor("the pairing panel closes once a phone paired", `return !document.querySelector('[data-pairing-uri]')`, 15_000);
        await closeSettingsView();

        ws = await mkWs("E2E phone");
        const snap = await phone.rpc("snapshot", {});
        const mine = await invoke("list_workspaces");
        for (const w of mine) if (!snap.workspaces.some((x) => x.id === w.id)) throw new Error(`workspace ${w.name} is missing from the phone snapshot`);
        if (!snap.repos.length || !snap.summaries.some((s) => s.workspaceId === ws.id)) throw new Error("the snapshot should carry repos and summaries");

        await phone.rpc("send", { workspaceId: ws.id, text: "Reply with the single word pong." });
        const end = await phone.waitEvent((e) => e.workspaceId === ws.id && e.event.type === "turnCompleted", 240_000);
        if (end.event.isError) throw new Error(`the phone-sent turn failed: ${end.event.error}`);
        if (!phone.events.some((e) => e.workspaceId === ws.id && e.event.type === "userMessage")) throw new Error("the phone never received the user message event");
        if (!phone.events.some((e) => e.workspaceId === ws.id && e.event.type === "message")) throw new Error("the phone never received the assistant message");
        if (!phone.workspaces.has(ws.id)) throw new Error("the phone never received a workspace update");
        if (!(await events(ws.id)).some((e) => e.type === "userMessage" && /pong/.test(e.text))) throw new Error("the desktop did not record the phone's message");
        const since = await phone.rpc("events", { workspaceId: ws.id, sinceSeq: 0 });
        if (!since.length) throw new Error("events since 0 should not be empty");

        await invoke("remote_revoke", { id: ready.deviceId });
        await until("the revoked phone is disconnected", async () => phone.closed, 15_000, 200);
        const rejected = await phone.connect().then(() => null, (e) => e);
        if (!rejected || !/unknown_device/.test(rejected.message)) throw new Error(`a revoked device should be refused (unknown_device), got ${rejected?.message ?? "success"}`);
      });
    } finally {
      phone.close();
      if (ws) await archive(ws.id);
      await closeSettingsView().catch(() => {});
      await sleep(200);
    }
  });
}
