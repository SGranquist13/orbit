import { expect, test } from "bun:test";
import { agentPrefsPatch, agentProblem, fullAccess, offeredAgents } from "./agents";
import type { AgentEntry, Settings } from "./ipc";

const entry = (id: "antigravity" | "grok", enabled: boolean, path: string | null) => ({ id, enabled, path }) as AgentEntry;

test("another agent is offered only when it is installed and turned on, or already chosen", () => {
  expect(offeredAgents([])).toEqual(["claude", "codex"]);
  expect(offeredAgents([entry("antigravity", true, null), entry("grok", false, "grok.exe")])).toEqual(["claude", "codex"]);
  expect(offeredAgents([entry("antigravity", true, "agy.exe")])).toEqual(["claude", "codex", "antigravity"]);
  expect(offeredAgents([], "grok")).toEqual(["claude", "codex", "grok"]);
});

test("read-only roles and remote targets stay with Claude and Codex", () => {
  expect(agentProblem("codex", { readOnly: true, remote: true })).toBe("");
  expect(agentProblem("antigravity", { readOnly: true })).toContain("read-only");
  expect(agentProblem("grok", { remote: true })).toContain("only runs on this PC");
  expect(agentProblem("grok", {})).toBe("");
});

test("a new agent has full access only when both Claude and Codex do, or when told so", () => {
  const settings = (claude: string, access: string) =>
    ({ claudePermissionMode: claude, codexSandbox: "danger-full-access", agentPrefs: { grok: { access } } }) as unknown as Settings;
  expect(fullAccess("grok", settings("bypassPermissions", ""))).toBe(true);
  expect(fullAccess("grok", settings("acceptEdits", ""))).toBe(false);
  expect(fullAccess("grok", settings("acceptEdits", "full"))).toBe(true);
  expect(fullAccess("codex", settings("acceptEdits", ""))).toBe(true);
});

test("changing one agent's settings keeps the others", () => {
  const settings = { agentPrefs: { grok: { enabled: true, model: "a", effort: "", extraModels: [], access: "" } } } as unknown as Settings;
  const { agentPrefs } = agentPrefsPatch(settings, "antigravity", { enabled: false });
  expect(agentPrefs.grok.model).toBe("a");
  expect(agentPrefs.antigravity).toMatchObject({ enabled: false, model: "" });
});
