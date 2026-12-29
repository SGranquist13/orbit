import { describe, expect, test } from "bun:test";
import { refusalPrompt } from "./archive";

describe("refusalPrompt", () => {
  test("offers to discard unsaved work", () => {
    expect(refusalPrompt("Uncommitted changes: a.txt", "task")).toEqual({ message: "Discard uncommitted changes in task?\n\nUncommitted changes: a.txt", confirm: "Discard" });
  });
  test("says plainly that the check failed, and why", () => {
    const p = refusalPrompt("Couldn't check for unsaved work: git status failed: index file corrupt", "task");
    expect(p?.confirm).toBe("Delete anyway");
    expect(p?.message).toContain("couldn't check task for unsaved work");
    expect(p?.message).toContain("index file corrupt");
  });
  test("leaves other errors alone", () => {
    expect(refusalPrompt("no such workspace", "task")).toBeNull();
  });
});
