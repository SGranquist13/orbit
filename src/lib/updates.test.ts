import { expect, test } from "bun:test";
import { unsavedFiles, unsavedMessage } from "./updates";

test("only dirty buffers block an update, named by their path in the project", () => {
  expect(unsavedFiles({ "C:/repo|src/a.ts": { dirty: true }, "C:/repo|b.ts": { dirty: false } })).toEqual(["src/a.ts"]);
  expect(unsavedFiles({})).toEqual([]);
});

test("the unsaved message stays short", () => {
  expect(unsavedMessage(["a"])).toBe("Save or discard your unsaved changes first: a.");
  expect(unsavedMessage(["a", "b", "c", "d", "e"])).toBe("Save or discard your unsaved changes first: a, b, c and 2 more.");
});
