import { expect, test } from "bun:test";
import { byAxis, plainLabel } from "./plainLabel";

test("report groups read as plain words", () => {
  expect(plainLabel("agent: claude").name).toBe("Claude");
  expect(plainLabel("profile: builder").name).toBe("Builder role");
  expect(plainLabel("orchestration: part").name).toBe("A part of a split");
  expect(plainLabel("repo: orbit")).toEqual({ axis: "repo", group: "Project", name: "orbit" });
  expect(plainLabel("model: haiku").name).toBe("haiku");
});

test("rows are kept together by what they group on", () => {
  const groups = byAxis([{ label: "mode: goal" }, { label: "agent: codex" }, { label: "agent: claude" }]);
  expect(groups.map((g) => g.group)).toEqual(["Agent", "How it ran"]);
  expect(groups[0].rows.map((r) => r.name)).toEqual(["Codex", "Claude"]);
});
