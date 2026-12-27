import { expect, test } from "bun:test";
import { matchesSettings, settingsGroups } from "./settingsNavigation";

test("settings navigation keeps all twenty deep links exactly once", () => {
  const ids = settingsGroups.flatMap((group) => [...group.ids]);
  expect(settingsGroups.length).toBe(6);
  expect(ids.sort().join(" ")).toBe("about agents data editor general git github inbox integrations mcp mobile models remote repos review shortcuts skills templates usage voice");
});

test("settings search accepts multiple words in labels and headings", () => {
  expect(matchesSettings("  WRAP  editor ", "Appearance and editor", "Word wrap")).toBe(true);
  expect(matchesSettings("editor fonts", "Appearance and editor", "Word wrap")).toBe(false);
  expect(matchesSettings("", "Defaults")).toBe(true);
});
