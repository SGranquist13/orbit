import { test, expect } from "bun:test";
import { recents, workspaceShortcutOrder } from "./recents";
test("Pinned items leave Recents without reordering projects", () => {
  const rows = Array.from({length:12}, (_,updatedAt) => ({ updatedAt, pinned: updatedAt === 10 }));
  expect(recents(rows).map(x => x.updatedAt)).toEqual([11,9,8,7,6,5,4,3]);
  expect(rows[0].updatedAt).toBe(0);
});

test("number keys start with the visible list and keep hidden workspaces reachable", () => {
  const project = Array.from({length: 10}, (_, i) => String(i));
  expect(workspaceShortcutOrder(["9","5","1"], project)).toEqual(["9","5","1","0","2","3","4","6","7","8"]);
  expect(workspaceShortcutOrder([], project)).toEqual(project);
  expect(workspaceShortcutOrder(project.slice(1, 9), project)[8]).toBe("0");
});
