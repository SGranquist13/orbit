// Stand-in for `codex app-server`: the JSON-RPC that src-tauri/src/agent/codex.rs speaks, over stdio.
// No model, account or network. A word in the prompt picks what a turn does (see `turn` below);
// an optional `fake-codex.json` in the working folder changes the rest: {"fail": "initialize" | "thread" | "turn"}
// refuses that step, {"stubborn": true} keeps running after its input closes.
// `{"script": "<folder>"}` answers from `<folder>/rules.json` instead: the first rule whose `match` is in the
// prompt (and has `times` left) may `write` files, `approve` (ask to run that command), `quit` cleanly, start a `child` (pid written to that file), `hang`, `deaf` (ignore an interrupt), `crash`, `fail`, `delay`,
// report `tokens` or `reply`. Prompts go to `<folder>/prompts.jsonl`.
// Everything received is appended to `codex-received.jsonl` there, and the process id to `codex-pid`.
import { appendFileSync, closeSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const options = existsSync("fake-codex.json") ? JSON.parse(readFileSync("fake-codex.json", "utf8") || "{}") : {};
appendFileSync("codex-pid", `${process.pid}\n`);

const out = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const notify = (method, params) => out({ method, params });
const AUTH = "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header";

let threadId;
let turnId;
let turns = 0;
let onReply; // the client's answer to our approval request
let tokens = 100;
let deaf; // a scripted turn that ignores being interrupted

const say = (text) => {
  notify("item/agentMessage/delta", { threadId, turnId, itemId: "msg", delta: text });
  notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: "msg", text } });
};
const item = (phase, value) => notify(`item/${phase}`, { threadId, turnId, item: value });
function complete(status = "completed", error = null) {
  const id = turnId;
  if (!id) return;
  turnId = undefined;
  const call = { inputTokens: tokens, cachedInputTokens: 40, outputTokens: 5, totalTokens: tokens + 5 };
  notify("thread/tokenUsage/updated", { threadId, turnId: id, tokenUsage: { last: call, total: call, modelContextWindow: 1000 } });
  notify("turn/completed", { threadId, turn: { id, status, error } });
}
function failTurn(message, codexErrorInfo) {
  const error = { message, codexErrorInfo, additionalDetails: null };
  notify("error", { threadId, turnId, error, willRetry: false });
  complete("failed", error);
}

let sandbox;
function scripted(prompt) {
  const at = (name) => join(options.script, name);
  appendFileSync(at("prompts.jsonl"), `${JSON.stringify({ prompt, sandbox, pid: process.pid })}\n`);
  const rules = JSON.parse(readFileSync(at("rules.json"), "utf8"));
  const used = (i) => (existsSync(at(`used-${i}`)) ? readFileSync(at(`used-${i}`), "utf8").length : 0);
  const i = rules.findIndex((r, i) => prompt.includes(r.match) && (r.times === undefined || used(i) < r.times));
  const rule = rules[i] ?? { reply: "No rule matched." };
  if (i >= 0) appendFileSync(at(`used-${i}`), "x");
  for (const [file, content] of Object.entries(rule.write ?? {})) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const finish = () => {
    if (rule.crash) return void process.exit(101);
    if (rule.fail) return failTurn(rule.fail, "other");
    say(rule.reply ?? "Done.");
    complete();
  };
  tokens = rule.tokens ?? 100;
  deaf = rule.deaf;
  // Asks to run a command first, and carries on once the client has answered.
  if (rule.approve) {
    onReply = (result) => {
      say(result?.decision === "accept" ? "Approved." : "Declined.");
      finish();
    };
    return void out({ id: "srv-3", method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId: "cmd-3", command: rule.approve, cwd: process.cwd() } });
  }
  // Starts a process of its own, as an agent running a command would, and notes its id there.
  if (rule.child) {
    const started = spawn("sleep", ["60"], { stdio: "ignore" });
    started.unref();
    writeFileSync(rule.child, `${started.pid}\n`);
  }
  if (rule.quit) return void setTimeout(() => process.exit(0), 100);
  if (rule.hang) return say("Working.");
  if (rule.delay) return void setTimeout(finish, rule.delay);
  finish();
}

function turn(prompt) {
  if (options.script) return scripted(prompt);
  const has = (word) => prompt.includes(`fake:${word}`);
  if (has("tools")) {
    item("started", { type: "commandExecution", id: "cmd-1", command: "cat a.txt" });
    item("completed", { type: "commandExecution", id: "cmd-1", command: "cat a.txt", aggregatedOutput: "hello\n", exitCode: 0, status: "completed" });
    const changes = [{ path: "b.txt", kind: { type: "add" }, diff: "bye\n" }];
    item("started", { type: "fileChange", id: "edit-1", changes, status: "inProgress" });
    notify("item/fileChange/patchUpdated", { threadId, turnId, itemId: "edit-1", changes });
    item("completed", { type: "fileChange", id: "edit-1", changes, status: "completed" });
    say("Done.");
    complete();
  } else if (has("steer") || has("hang")) {
    say("Working.");
  } else if (has("approval")) {
    item("started", { type: "commandExecution", id: "cmd-2", command: "git push --force origin main" });
    onReply = (result) => {
      const ok = result?.decision === "accept";
      item("completed", { type: "commandExecution", id: "cmd-2", command: "git push --force origin main", aggregatedOutput: ok ? "pushed" : "declined", exitCode: ok ? 0 : 1, status: ok ? "completed" : "declined" });
      say(ok ? "Pushed." : "I did not push.");
      complete();
    };
    // A real turn goes on for a moment after a refusal, long enough for the user's note to reach it.
    const answer = onReply;
    onReply = (result) => (result?.decision === "accept" ? answer(result) : setTimeout(() => turnId && answer(result), 500));
    out({ id: "srv-1", method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId: "cmd-2", command: "git push --force origin main", cwd: process.cwd() } });
  } else if (has("limit")) {
    failTurn("You've hit your usage limit. Try again in 2 hours.", "usageLimitExceeded");
  } else if (has("auth")) {
    failTurn(AUTH, "unauthorized");
  } else if (has("crash")) {
    say("Starting.");
    process.stderr.write("thread 'main' panicked at core/src/fake.rs: boom\n", () => process.exit(101));
  } else if (has("mute")) {
    // Closes its output but stays alive, still logging.
    say("Going quiet.");
    // On Windows libuv retains another handle to fd 1. Ask the test pipe to
    // close its write half after the last complete message.
    process.stdout.write(process.platform === "win32" ? "fake:end-of-stdout\n" : "", () => {
      closeSync(1);
      setInterval(() => process.stderr.write("still here\n"), 1000);
    });
  } else if (has("garbage")) {
    process.stdout.write("not json\n{\"method\":\n[1,2]\nnull\n\n");
    notify("some/unknown/notification", { anything: true });
    notify("item/started", { item: { type: "brandNewItem", id: "x" } });
    notify("item/completed", {});
    out({ id: 9999, result: {} });
    onReply = (result, error) => {
      say(error ? "Unknown request refused." : "Unknown request accepted.");
      complete();
    };
    out({ id: "srv-2", method: "item/somethingNew/request", params: {} });
  } else {
    say(`Reply to: ${prompt}`);
    complete();
  }
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    appendFileSync("codex-received.jsonl", `${line}\n`);
    const { id, method, params, result, error } = JSON.parse(line);
    if (!method) return void onReply?.(result, error);
    const reply = (value) => out({ id, result: value });
    const refuse = (message) => out({ id, error: { code: -32600, message } });
    const prompt = params?.input?.find((i) => i.type === "text")?.text ?? "";
    switch (method) {
      case "initialize":
        return options.fail === "initialize" ? refuse(AUTH) : reply({ userAgent: "fake-codex" });
      case "thread/start":
      case "thread/resume":
        if (options.fail === "thread") return refuse(AUTH);
        if (params.threadId === "gone") return refuse("no rollout found for thread id gone");
        threadId = params.threadId ?? `thread-${process.pid}`;
        sandbox = params.sandbox;
        return reply({ thread: { id: threadId }, model: params.model ?? "fake-default" });
      case "account/rateLimits/read":
        return reply({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: null } } });
      case "turn/start":
        if (options.fail === "turn") return refuse("You've hit your usage limit.");
        turnId = `turn-${++turns}`;
        reply({ turn: { id: turnId, status: "inProgress" } });
        notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
        return turn(prompt);
      case "turn/steer":
        if (prompt.includes("fake:late")) {
          // The turn ended while this message was on its way.
          complete();
          return refuse("no active turn to steer");
        }
        reply({ turnId });
        say(`Steered: ${prompt}`);
        return complete();
      case "turn/interrupt":
        reply({});
        return deaf ? undefined : complete("interrupted");
      case "thread/compact/start":
        return reply({});
      default:
        return refuse(`unknown method ${method}`);
    }
  })
  .on("close", () => {
    if (options.stubborn) setInterval(() => {}, 1000);
    else process.exit(0);
  });
