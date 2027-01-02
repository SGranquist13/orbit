import { describe, expect, test } from "bun:test";
import { isAuthFailure, signedOutAgent, toolboxAgents } from "./signin";
import { mockTemplates } from "./toolbox/mock";

describe("sign in", () => {
  test("tells sign-in failures from others", () => {
    expect(isAuthFailure("Failed to authenticate: OAuth session expired and could not be refreshed")).toBe(true);
    expect(isAuthFailure("Not logged in · Please run /login")).toBe(true);
    expect(isAuthFailure("unexpected status 401 Unauthorized")).toBe(true);
    expect(isAuthFailure("error in src/auth/login.ts")).toBe(false);
    expect(isAuthFailure("Overloaded")).toBe(false);
    expect(isAuthFailure("MCP server github requires OAuth")).toBe(false);
    expect(isAuthFailure("could not authenticate with proxy")).toBe(false);
  });

  test("reads the agent out of a refusal", () => {
    expect(signedOutAgent("Codex is signed out. Sign in, then try again.")).toBe("codex");
    expect(signedOutAgent("Claude Code is signed out. Sign in, then try again.")).toBe("claude");
    expect(signedOutAgent("Grok Build is signed out. Sign in, then try again.")).toBe("grok");
    expect(isAuthFailure("Antigravity is signed out. Sign in, then try again.")).toBe(true);
    expect(signedOutAgent("Describe the task to plan.")).toBeNull();
    expect(signedOutAgent(undefined)).toBeNull();
  });

  test("lists each agent a toolbox uses once, without local models", () => {
    const toolbox = mockTemplates()[0];
    expect(toolboxAgents(toolbox)).toEqual(["claude"]);
    toolbox.implementer = { ...toolbox.implementer, agent: "codex" };
    expect(toolboxAgents(toolbox)).toEqual(["claude", "codex"]);
    toolbox.implementer = { ...toolbox.implementer, model: "local:qwen" };
    expect(toolboxAgents(toolbox)).toEqual(["claude"]);
  });
});
