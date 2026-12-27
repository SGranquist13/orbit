import { expect, test } from "bun:test";
import { toolChecks } from "./firstRun";

const found = { path: "/bin/tool", version: "1.2.3" };
const all = { git: found, gh: { ...found, user: null, scopes: [] },
  claude: { ...found, ok: true }, codex: { ...found, loggedIn: false } };

for (const key of ["git", "gh", "claude", "codex"] as const) {
  test("first run explains missing " + key + " and picks an installed agent", () => {
    const result = toolChecks({ ...all, [key]: { ...all[key], version: null, path: null } }, "claude");
    expect(result.rows.filter(r => !r.version).map(r => r.key)).toEqual([key]);
    expect(/install/i.test(result.rows.find(r => r.key === key)?.fix ?? "")).toBe(true);
    expect(result.canAdd).toBe(key !== "git");
    expect(result.agent).toBe(key === "claude" ? "codex" : "claude");
  });
}
test("first run preserves the preferred agent and supports a project without a local agent", () => {
  expect(toolChecks(all, "codex").agent).toBe("codex");
  const missing = { ...all, codex: { ...all.codex, version: null }, claude: { ...all.claude, version: null } };
  const result = toolChecks(missing, "codex");
  expect(result.agent).toBe(null);
  expect(result.canAdd).toBe(true);
});
