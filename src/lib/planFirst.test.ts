import { expect, test } from "bun:test";
import { planFirstNote } from "./planFirst";

test("only Codex needs the MCP warning on Plan first", () => {
  expect(planFirstNote("codex")).toContain("MCP servers");
  expect(planFirstNote("claude")).toBe("");
});
