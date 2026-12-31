// Fake local model server for e2e: Ollama (/api/version, /api/tags, /api/chat) and OpenAI-compatible
// (/v1/models, /v1/chat/completions) on one port. The canned JSON is chosen from the JSON schema the
// request carries (Orbit sends it as `format` for Ollama and `response_format.json_schema.schema` for
// OpenAI-compatible servers), so every utility task Orbit routes to a local model gets a valid reply.
//   GET /__log -> { requests: [{ api, task, model, system, promptHead }] }       POST /__reset
// Standalone: node scripts/fakes/llm.mjs [port]. ASCII only.
import { readJson, runStandalone, sendJson, serve } from "./lib.mjs";

export const CANNED = {
  name: "Canned Fake Name",
  subject: "Fake model commit subject",
  body: "Canned by the fake model.",
  memory: "Fake model remembers the build command",
  summary: "Fake model summary of the turn.",
  suggestion: "Fake suggestion: run the tests",
  pairText: "Fake pair note from the local model",
};

/** Which Orbit task a request is, from the properties its schema requires. */
export function taskOf(schema) {
  const required = new Set(schema?.required ?? Object.keys(schema?.properties ?? {}));
  const has = (k) => required.has(k);
  if (has("reply")) return "test";
  if (has("subject")) return "commit";
  if (has("entries")) return "memory";
  if (has("notes")) return "pair";
  if (has("suggestions")) return "suggestions";
  if (has("parts") && has("summary")) return "plan";
  if (has("summary") && has("nothingToDo")) return "routine";
  if (has("summary") && has("needsYou")) return "report";
  if (has("name")) return "name";
  if (has("title") && has("body")) return "pr";
  if (has("text")) return "voice";
  return "unknown";
}

/** The first file path and new-side line of a unified diff inside a prompt, for pair-review notes. */
export function firstDiffTarget(prompt) {
  const file = prompt.match(/^\+\+\+ b\/(\S+)/m)?.[1] ?? prompt.match(/^diff --git a\/(\S+) b\//m)?.[1] ?? prompt.match(/^(?:File|Path):\s*(\S+)/im)?.[1];
  const line = Number(prompt.match(/^@@ -\d+(?:,\d+)? \+(\d+)/m)?.[1] ?? 1);
  return file ? { path: file, line: Math.max(1, line) } : null;
}

export function cannedReply(task, prompt) {
  switch (task) {
    case "test": return { reply: "pong" };
    case "commit": return { subject: CANNED.subject, body: CANNED.body };
    case "memory": return { entries: [{ scope: "repo", text: CANNED.memory, reason: "canned by the fake model" }] };
    case "pair": {
      const t = firstDiffTarget(prompt);
      return { notes: t ? [{ path: t.path, line: t.line, severity: "info", text: CANNED.pairText }] : [] };
    }
    case "suggestions": return { suggestions: [CANNED.suggestion] };
    case "routine": return { summary: CANNED.summary, nothingToDo: false };
    case "report": {
      // Echo what the agent said (the prompt lists it after this marker) so a test can see its own word come back.
      const said = prompt.split("Their last message(s) this turn:\n")[1]?.trim();
      return { summary: said ? `${CANNED.summary} ${said.slice(0, 300)}` : CANNED.summary, needsYou: false };
    }
    case "plan": {
      // Two Claude parts; the second waits for the first. The first part's title carries the fail-hook marker.
      const marker = prompt.includes("[fail-first-part]") ? "orbfail " : "";
      return {
        summary: "Fake plan with two parts.",
        parts: [
          { title: `${marker}part one`, brief: "Create a.txt containing A. Reply with the single word done.", agent: "claude", dependsOn: [], files: ["a.txt"], checks: [], why: "fake plan" },
          { title: "part two", brief: "Create b.txt containing B. Reply with the single word done.", agent: "claude", dependsOn: [0], files: ["b.txt"], checks: [], why: "fake plan" },
        ],
      };
    }
    case "name": return { name: CANNED.name };
    case "pr": return { title: "feat: fake model title", body: "What\nCanned.\n\nChanges\n- canned" };
    case "voice": return { text: "canned voice text" };
    default: return {};
  }
}

export async function start({ port = 0, models = ["fake"] } = {}) {
  const requests = [];
  const record = (api, model, schema, system, prompt) => {
    const task = taskOf(schema);
    requests.push({ api, task, model, system: String(system).slice(0, 80), promptHead: String(prompt).slice(0, 80) });
    return task;
  };
  const handler = async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (req.method === "GET" && p === "/__log") return sendJson(res, 200, { requests });
    if (req.method === "POST" && p === "/__reset") { requests.length = 0; return sendJson(res, 200, { ok: true }); }
    if (req.method === "GET" && p === "/api/version") return sendJson(res, 200, { version: "0.0.0-fake" });
    if (req.method === "GET" && p === "/api/tags") {
      return sendJson(res, 200, { models: models.map((name) => ({ name, model: name, size: 1_000_000, details: { family: "fake", parameter_size: "1B", quantization_level: "Q4" } })) });
    }
    if (req.method === "GET" && p === "/v1/models") return sendJson(res, 200, { object: "list", data: models.map((id) => ({ id, object: "model" })) });
    if (req.method === "POST" && p === "/api/chat") {
      const body = await readJson(req);
      const messages = body.messages ?? [];
      const system = messages.find((m) => m.role === "system")?.content ?? "";
      const prompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      const task = record("ollama", body.model, body.format, system, prompt);
      return sendJson(res, 200, { model: body.model, message: { role: "assistant", content: JSON.stringify(cannedReply(task, prompt)) }, done: true });
    }
    if (req.method === "POST" && p === "/v1/chat/completions") {
      const body = await readJson(req);
      const messages = body.messages ?? [];
      const system = messages.find((m) => m.role === "system")?.content ?? "";
      const prompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      const task = record("openai", body.model, body.response_format?.json_schema?.schema, system, prompt);
      return sendJson(res, 200, { id: "fake", object: "chat.completion", model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(cannedReply(task, prompt)) } }] });
    }
    return sendJson(res, 404, { error: "not found" });
  };
  const s = await serve(handler, port);
  return { ...s, requests };
}

await runStandalone(import.meta.url, start);
