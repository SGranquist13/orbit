import { expect, test } from "bun:test";
import { clearCreatedTask, newChatStart, readNewChatDraft, writeNewChatDraft, MAX_DRAFT_CHARS, MAX_DRAFTS, appendDraft, clearSentDraft, forgetSession, pruneDrafts, readDraft, removeDraft, writeDraft, startOrKeep } from "./drafts";

class MemoryStorage {
  items = new Map<string, string>();
  broken = false;
  private check() { if (this.broken) throw new Error("storage unavailable"); }
  get length() { this.check(); return this.items.size; }
  key(i: number) { this.check(); return [...this.items.keys()][i] ?? null; }
  getItem(k: string) { this.check(); return this.items.get(k) ?? null; }
  setItem(k: string, v: string) { this.check(); this.items.set(k, v); }
  removeItem(k: string) { this.check(); this.items.delete(k); }
}
let local: MemoryStorage;
let old: MemoryStorage;
function fresh() {
  local = new MemoryStorage();
  old = new MemoryStorage();
  Object.assign(globalThis, { localStorage: local, sessionStorage: old });
  forgetSession();
}

test("a draft survives a restart, per workspace", () => {
  fresh();
  writeDraft("a", "one");
  writeDraft("b", "two");
  forgetSession();
  expect([readDraft("a"), readDraft("b"), readDraft("c")]).toEqual(["one", "two", ""]);
});

test("empty text and removal store nothing", () => {
  fresh();
  writeDraft("a", "one");
  writeDraft("a", "");
  expect(local.items.size).toBe(0);
  writeDraft("a", "one");
  removeDraft("a");
  forgetSession();
  expect(readDraft("a")).toBe("");
  expect(local.items.size).toBe(0);
});

test("sending keeps a draft that was edited meanwhile", () => {
  fresh();
  writeDraft("a", "one more");
  clearSentDraft("a", "one");
  expect(readDraft("a")).toBe("one more");
  clearSentDraft("a", "one more");
  expect(readDraft("a")).toBe("");
});

test("size and count are capped", () => {
  fresh();
  writeDraft("big", "x".repeat(MAX_DRAFT_CHARS + 5));
  expect(readDraft("big").length).toBe(MAX_DRAFT_CHARS + 5);
  forgetSession();
  expect(readDraft("big").length).toBe(MAX_DRAFT_CHARS);
  for (let i = 0; i < MAX_DRAFTS; i++) writeDraft(`w${i}`, "text");
  forgetSession();
  expect(readDraft("big")).toBe("");
  expect([...local.items.keys()].filter((k) => k.startsWith("draft:")).length).toBe(MAX_DRAFTS);
});

test("drafts of workspaces that are gone are pruned", () => {
  fresh();
  writeDraft("a", "one");
  writeDraft("b", "two");
  local.setItem("lastRepo", "r");
  pruneDrafts(["b"]);
  forgetSession();
  expect([readDraft("a"), readDraft("b"), local.getItem("lastRepo")]).toEqual(["", "two", "r"]);
});

test("an empty workspace list, as from a replaced database, prunes nothing", () => {
  fresh();
  writeDraft("a", "one");
  pruneDrafts([]);
  forgetSession();
  expect(readDraft("a")).toBe("one");
});

test("a sessionStorage draft is moved over once", () => {
  fresh();
  old.setItem("draft:a", "from before");
  expect(readDraft("a")).toBe("from before");
  expect(old.items.size).toBe(0);
  forgetSession();
  expect(readDraft("a")).toBe("from before");
});

test("failing storage never throws and keeps the text for the session", () => {
  fresh();
  local.broken = old.broken = true;
  expect(writeDraft("a", "one")).toBe(false);
  expect(appendDraft("a", "two")).toBe(false);
  expect(readDraft("a")).toBe("one two");
  expect(() => { pruneDrafts([]); removeDraft("a"); }).not.toThrow();
  expect(readDraft("a")).toBe("");
});

test("New chat survives a restart independently of workspace cleanup and remembers its project", () => {
  fresh();
  local.setItem("lastRepo", "old");
  expect(newChatStart()).toEqual({ repoId: "old", prompt: "" });
  expect(writeNewChatDraft("r", "fix this\n  exactly ")).toBe(true);
  pruneDrafts(["w"]);
  forgetSession();
  expect(newChatStart()).toEqual({ repoId: "r", prompt: "fix this\n  exactly " });
  expect(newChatStart({ repoId: "other", prompt: "" })).toEqual({ repoId: "other", prompt: "" });
  expect(newChatStart({ repoId: "r", prompt: "debug this" }).prompt).toBe("debug this");
  expect(newChatStart({ prompt: "another request" }).repoId).toBe("old");
  expect(clearCreatedTask("r", "debug this")).toBe(true);
  expect(newChatStart().prompt).toBe("fix this\n  exactly ");
});

test("New chat keeps edits made during creation and removes only the matching successful task", () => {
  fresh();
  writeNewChatDraft("r", "first");
  writeNewChatDraft("r", "changed");
  clearCreatedTask("r", "first");
  clearCreatedTask("other", "changed");
  writeNewChatDraft("other", "");
  forgetSession();
  expect(readNewChatDraft()?.prompt).toBe("changed");
  expect(clearCreatedTask("r", "changed")).toBe(true);
  forgetSession();
  expect(readNewChatDraft()).toBeNull();
  writeNewChatDraft("r", "clear me");
  writeNewChatDraft("r", "");
  expect(local.items.size).toBe(0);
});

test("a broken WebView store preserves New chat in memory and does not block creation", () => {
  fresh();
  local.setItem("orbit.newChatDraft", "{");
  expect(readNewChatDraft()).toBeNull();
  local.setItem("orbit.newChatDraft", '{"repoId":42,"prompt":"bad"}');
  expect(readNewChatDraft()).toBeNull();
  const long = "x".repeat(MAX_DRAFT_CHARS + 10);
  writeNewChatDraft("r", long);
  expect(newChatStart().prompt).toBe(long);
  forgetSession();
  expect(newChatStart().prompt.length).toBe(MAX_DRAFT_CHARS);
  local.broken = true;
  expect(writeNewChatDraft("r", "copied")).toBe(false);
  expect(newChatStart()).toEqual({ repoId: "r", prompt: "copied" });
  expect(clearCreatedTask("r", "copied")).toBe(false);
  expect(newChatStart()).toEqual({ repoId: "", prompt: "" });
});

test("a first task that fails to start waits in the new workspace's chat box", async () => {
  forgetSession();
  expect(await startOrKeep("new-ok", "task", async () => {})).toBeNull();
  expect(readDraft("new-ok")).toBe("");
  const unsent = await startOrKeep("new-bad", "task", async () => { throw "no"; });
  expect(unsent).toEqual({ failed: "no" });
  expect(readDraft("new-bad")).toBe("task");
});

test("dictation after New chat closed is added to its saved task", async () => {
  const { appendNewChatDraft, readNewChatDraft, writeNewChatDraft } = await import("./drafts");
  writeNewChatDraft("dictated", "fix");
  appendNewChatDraft("dictated", "the test");
  expect(readNewChatDraft()).toEqual({ repoId: "dictated", prompt: "fix the test" });
  writeNewChatDraft("dictated", "");
});
