// Fake Linear GraphQL API for e2e (Orbit reads ORBIT_TEST_LINEAR_URL). Answers the queries src-tauri/src/linear.rs
// sends: viewer + teams, issues (filter by state / assignee / team / number / title), issue by identifier,
// workflowStates, commentCreate and issueUpdate. Mutations are kept in memory: GET /__log, POST /__reset.
// Standalone: node scripts/fakes/linear.mjs [port]. ASCII only.
import { readJson, runStandalone, sendJson, serve } from "./lib.mjs";

const TEAMS = [
  { id: "team-eng", key: "ENG", name: "Engineering" },
  { id: "team-ops", key: "OPS", name: "Operations" },
];

function issue(n, team, title, extra = {}) {
  const key = team.key;
  return {
    id: `iss-${key.toLowerCase()}-${n}`,
    identifier: `${key}-${n}`,
    number: n,
    title,
    description: extra.description ?? `Description of ${key}-${n}.`,
    url: `https://linear.example/fake/issue/${key}-${n}`,
    priority: extra.priority ?? 2,
    priorityLabel: extra.priorityLabel ?? "High",
    updatedAt: extra.updatedAt ?? `2026-10-0${n}T10:00:00.000Z`,
    state: extra.state ?? { name: "Todo", type: "unstarted" },
    team,
    project: extra.project ?? null,
    labels: { nodes: (extra.labels ?? []).map((name) => ({ name })) },
    mine: extra.mine ?? false,
  };
}

const ISSUES = [
  issue(1, TEAMS[0], "Fix the login redirect", { mine: true, labels: ["bug"], updatedAt: "2026-10-09T10:00:00.000Z" }),
  issue(2, TEAMS[0], "Add retry to the sync loop", { updatedAt: "2026-10-08T10:00:00.000Z" }),
  issue(1, TEAMS[1], "Rotate the deploy keys", { updatedAt: "2026-10-07T10:00:00.000Z" }),
  issue(3, TEAMS[0], "Already shipped feature", { state: { name: "Done", type: "completed" }, updatedAt: "2026-10-06T10:00:00.000Z" }),
];

const STATES = [
  { id: "st-todo", name: "Todo", type: "unstarted", position: 1 },
  { id: "st-progress", name: "In Progress", type: "started", position: 2 },
  { id: "st-done", name: "Done", type: "completed", position: 3 },
  { id: "st-cancel", name: "Canceled", type: "canceled", position: 4 },
];

function nodeOf(i) {
  const { mine, number, ...rest } = i;
  return rest;
}

export function matches(i, filter = {}) {
  const f = filter ?? {};
  const nin = f.state?.type?.nin;
  if (Array.isArray(nin) && nin.includes(i.state.type)) return false;
  if (f.assignee?.isMe?.eq && !i.mine) return false;
  const team = f.team?.key?.eqIgnoreCase;
  if (team && i.team.key.toLowerCase() !== String(team).toLowerCase()) return false;
  if (f.number?.eq !== undefined && i.number !== Number(f.number.eq)) return false;
  const title = f.title?.containsIgnoreCase;
  if (title && !i.title.toLowerCase().includes(String(title).toLowerCase())) return false;
  return true;
}

export async function start({ port = 0 } = {}) {
  const mutations = [];
  const requests = [];
  const handler = async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/__log") return sendJson(res, 200, { mutations, requests });
    if (req.method === "POST" && url.pathname === "/__reset") { mutations.length = 0; requests.length = 0; return sendJson(res, 200, { ok: true }); }
    if (req.method !== "POST" || url.pathname !== "/graphql") return sendJson(res, 404, { errors: [{ message: "not found" }] });
    // A personal API key is sent as-is (no Bearer prefix).
    const auth = req.headers.authorization ?? "";
    if (!auth) return sendJson(res, 401, { errors: [{ message: "Authentication required" }] });
    const body = await readJson(req);
    const query = String(body.query ?? "");
    const v = body.variables ?? {};
    requests.push({ query: query.replace(/\s+/g, " ").slice(0, 120), variables: v, auth });
    if (query.includes("commentCreate")) {
      mutations.push({ kind: "commentCreate", issueId: v.input?.issueId, body: v.input?.body });
      return sendJson(res, 200, { data: { commentCreate: { success: true } } });
    }
    if (query.includes("issueUpdate")) {
      mutations.push({ kind: "issueUpdate", id: v.id, input: v.input });
      return sendJson(res, 200, { data: { issueUpdate: { success: true } } });
    }
    if (query.includes("workflowStates")) return sendJson(res, 200, { data: { workflowStates: { nodes: STATES } } });
    if (query.includes("viewer")) {
      return sendJson(res, 200, { data: { viewer: { id: "user-1", name: "Fake Viewer", email: "fake@example.com" }, teams: { nodes: TEAMS } } });
    }
    if (query.includes("issues(")) {
      const nodes = ISSUES.filter((i) => matches(i, v.filter)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(nodeOf);
      return sendJson(res, 200, { data: { issues: { nodes } } });
    }
    if (query.includes("issue(")) {
      const wanted = String(v.id ?? "").toLowerCase();
      const found = ISSUES.find((i) => i.identifier.toLowerCase() === wanted || i.id === v.id);
      return sendJson(res, 200, { data: { issue: found ? nodeOf(found) : null } });
    }
    return sendJson(res, 200, { errors: [{ message: "unsupported query in the fake" }] });
  };
  const s = await serve(handler, port);
  return { ...s, endpoint: `${s.url}/graphql`, mutations, requests };
}

await runStandalone(import.meta.url, start);
