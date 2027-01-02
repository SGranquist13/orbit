// Stand-in for an Agent Client Protocol agent: the side src-tauri/src/agent/acp.rs talks to, over stdio.
// No model, account or network. A word in the prompt picks what a turn does (see `turn` below); an
// optional `fake-acp.json` in the working folder changes the rest: {"fail": "auth" | "session" | "silent"}
// refuses a session or never answers, {"old": true} offers no resume, {"load": true} replays history instead,
// {"auth": "cached_token"} names the sign-in it offers,
// {"mode": "auto"} starts in a mode that does not ask, {"noMode": true} refuses to leave it.
// Everything received is appended to `acp-received.jsonl` there, and the process id to `acp-pid`.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const options = existsSync("fake-acp.json") ? JSON.parse(readFileSync("fake-acp.json", "utf8") || "{}") : {};
appendFileSync("acp-pid", `${process.pid}\n`);

const out = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
let sessionId;
let prompting; // the id of the running prompt request
let onReply; // the client's answer to our permission request
let deaf = false;
const chosen = { model: "fast", mode: options.mode ?? "default", thought_level: "low" };

const update = (value) => out({ method: "session/update", params: { sessionId, update: value } });
const say = (text) => {
  // In two pieces, as a stream would.
  const half = Math.ceil(text.length / 2);
  for (const part of [text.slice(0, half), text.slice(half)]) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: part } });
};
const select = (id, name, values) => ({ id, name, category: id, type: "select", currentValue: chosen[id], options: values.map((value) => ({ value, name: value })) });
const configOptions = () => [
  select("mode", "Mode", ["default", "accept-edits", "auto"]),
  { ...select("model", "Model", []), options: [{ group: "g", name: "Models", options: [{ value: "fast", name: "Fast 1" }, { value: "Deep 2 (High)", name: "Deep 2", description: "Slower" }] }] },
  select("thought_level", "Thinking", ["low", "medium", "high", "extra"]),
];
function complete(stopReason = "end_turn", usage) {
  const id = prompting;
  if (id === undefined) return;
  prompting = undefined;
  update({ sessionUpdate: "usage_update", used: 1234, size: 100000, cost: { amount: 0.5, currency: "USD" } });
  out({ id, result: { stopReason, usage } });
}
const ONCE = [{ optionId: "no", name: "Deny", kind: "reject_once" }, { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "yes", name: "Allow", kind: "allow_once" }];
function ask(toolCall, done, choices = ONCE) {
  onReply = (result, error) => {
    onReply = undefined;
    done(error ? "error" : result.outcome.outcome === "selected" ? result.outcome.optionId : result.outcome.outcome);
  };
  out({ id: "perm-1", method: "session/request_permission", params: { sessionId, toolCall, options: choices } });
}
const answered = (what) => {
  say(`Answer: ${what}`);
  if (what !== "cancelled") complete();
};

function turn(prompt) {
  const has = (word) => prompt.includes(`fake:${word}`);
  if (has("tools")) {
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Let me look." } });
    update({ sessionUpdate: "plan", entries: [{ content: "Look", priority: "high", status: "completed" }, { content: "Write", priority: "high", status: "in_progress" }] });
    say("Looking.");
    update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "cat a.txt", kind: "execute", status: "pending" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress", rawInput: { command: "cat a.txt" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "hello" } }] });
    update({ sessionUpdate: "tool_call", toolCallId: "t2", title: "Edit b.txt", kind: "edit", status: "in_progress", locations: [{ path: join(process.cwd(), "b.txt") }] });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", content: [{ type: "diff", path: join(process.cwd(), "b.txt"), oldText: null, newText: "bye\n" }] });
    update({ sessionUpdate: "tool_call", toolCallId: "t3", title: "Left open", kind: "read", status: "in_progress", rawInput: { path: "c.txt" } });
    say("Done.");
    return complete("end_turn", { inputTokens: 60, outputTokens: 5, cachedReadTokens: 40, totalTokens: 105 });
  }
  const call = (extra) => ({ toolCallId: "p1", status: "pending", ...extra });
  if (has("push")) return ask(call({ title: "git push", kind: "execute", rawInput: { command: "git push --force origin main" } }), answered);
  if (has("vague")) return ask(call({ title: "Run something", kind: "execute" }), answered);
  if (has("edit-in")) return ask(call({ title: "Edit", kind: "edit", locations: [{ path: join(process.cwd(), "x.txt") }] }), answered);
  if (has("edit-out")) return ask(call({ title: "Edit", kind: "edit", locations: [{ path: join(process.cwd(), "x.txt") }, { path: join(process.cwd(), "../../out.txt") }] }), answered);
  if (has("edit-git")) return ask(call({ title: "Edit", kind: "edit", locations: [{ path: join(process.cwd(), ".git") }] }), answered);
  if (has("always")) return ask(call({ title: "ls", kind: "execute", rawInput: { command: "ls" } }), answered, [ONCE[1], ONCE[0]]);
  if (has("unreadable")) return ask({ title: "no id" }, answered);
  if (has("wait")) return say("Working.");
  if (has("slow")) {
    say("Working.");
    return void setTimeout(complete, 700);
  }
  if (has("deaf")) {
    deaf = true;
    return say("Not listening.");
  }
  if (has("quota")) {
    const id = prompting;
    prompting = undefined;
    return out({ id, error: { code: -32603, message: "Internal error", data: { details: "Quota exceeded for this model" } } });
  }
  if (has("expired")) {
    const id = prompting;
    prompting = undefined;
    return out({ id, error: { code: -32000, message: "Authentication required" } });
  }
  if (has("refuse")) return complete("refusal");
  if (has("crash")) {
    say("Starting.");
    return process.stderr.write("fatal: boom\n", () => process.exit(7));
  }
  if (has("garbage")) {
    process.stdout.write("not json\n{\"method\":\n[1,2]\nnull\n\n");
    out({ method: "session/update", params: { sessionId, update: { sessionUpdate: "brand_new", x: 1 } } });
    out({ method: "session/update", params: { sessionId: "someone-else", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "WRONG SESSION" } } } });
    out({ method: "session/update", params: {} });
    update({ sessionUpdate: "tool_call" });
    out({ id: 9999, result: {} });
    onReply = (result, error) => {
      onReply = undefined;
      say(error ? "Unknown request refused." : "Unknown request accepted.");
      complete();
    };
    return out({ id: "srv-2", method: "fs/write_text_file", params: { sessionId, path: "x", content: "y" } });
  }
  say(`Reply to: ${prompt}`);
  complete();
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    appendFileSync("acp-received.jsonl", `${line}\n`);
    const { id, method, params, result, error } = JSON.parse(line);
    if (!method) return void onReply?.(result, error);
    const reply = (value) => out({ id, result: value });
    const refuse = (code, message) => out({ id, error: { code, message } });
    const started = (own) => {
      if (options.fail === "silent") return;
      if (options.fail === "auth") return refuse(-32000, "Authentication required");
      if (options.fail === "session") return refuse(-32603, "Internal error");
      sessionId = own ?? `session-${process.pid}`;
      if (method === "session/load") say("OLD HISTORY");
      reply({ ...(own ? {} : { sessionId }), configOptions: configOptions() });
      update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "" }] });
    };
    switch (method) {
      case "initialize":
        return reply({
          protocolVersion: 1,
          agentInfo: { name: "fake-acp", version: "1" },
          authMethods: [{ id: options.auth ?? "oauth-personal", name: "Sign in" }],
          agentCapabilities: { loadSession: !!options.load, promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: options.old || options.load ? {} : { resume: {}, close: {} } },
        });
      case "authenticate":
        return reply({});
      case "session/new":
        return started();
      case "session/resume":
      case "session/load":
        return params.sessionId === "gone" ? refuse(-32002, "Resource not found") : started(params.sessionId);
      case "session/set_config_option":
        if (params.configId === "mode" && options.noMode) return refuse(-32602, "mode is locked");
        if (params.value === "missing") return refuse(-32602, "unknown model");
        chosen[params.configId] = params.value;
        return reply({ configOptions: configOptions() });
      case "session/prompt":
        prompting = id;
        return turn(params.prompt.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
      case "session/cancel":
        return deaf ? undefined : complete("cancelled");
      case "session/close":
        return reply({});
      default:
        return refuse(-32601, `unknown method ${method}`);
    }
  })
  .on("close", () => process.exit(0));
