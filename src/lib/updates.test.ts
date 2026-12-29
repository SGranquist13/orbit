import { expect, test } from "bun:test";
import { unsavedFiles, unsavedMessage, unsavedWork, updateWaiting } from "./updates";

test("only dirty buffers block an update, named by their path in the project", () => {
  expect(unsavedFiles({ "C:/repo|src/a.ts": { dirty: true }, "C:/repo|b.ts": { dirty: false } })).toEqual(["src/a.ts"]);
  expect(unsavedFiles({})).toEqual([]);
});

test("the unsaved message stays short", () => {
  expect(unsavedMessage(["a"])).toBe("Save or discard your unsaved changes first: a.");
  expect(unsavedMessage(["a", "b", "c", "d", "e"])).toBe("Save or discard your unsaved changes first: a, b, c and 2 more.");
});

test("the Settings mark needs checks on and a found update", () => {
  const found = { version: "9.0.0", notes: null, date: null };
  const status = { currentVersion: "0.4.0", available: true, enabled: true, found, releasesUrl: "" };
  expect(updateWaiting(status, true)).toBe(true);
  expect(updateWaiting(status, false)).toBe(false);
  expect(updateWaiting({ ...status, found: null }, true)).toBe(false);
  expect(updateWaiting({ ...status, available: false }, true)).toBe(false);
  expect(updateWaiting(null, true)).toBe(false);
});

test("an unsaved toolbox blocks an update too", () => {
  expect(unsavedWork({}, null)).toEqual([]);
  expect(unsavedWork({ "C:/repo|a.ts": { dirty: true } }, "Mine")).toEqual(["a.ts", 'the toolbox "Mine"']);
});
