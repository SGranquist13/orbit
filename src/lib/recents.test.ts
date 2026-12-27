import { test, expect } from "bun:test";
import { recents } from "./recents";
test("Pinned items leave Recents without reordering projects", () => {
  const rows = Array.from({length:12}, (_,updatedAt) => ({ updatedAt, pinned: updatedAt === 10 }));
  expect(recents(rows).map(x => x.updatedAt)).toEqual([11,9,8,7,6,5,4,3]);
  expect(rows[0].updatedAt).toBe(0);
});
