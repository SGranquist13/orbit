import { expect, test } from "bun:test";
import { MAX_DRAFT_CHARS, MAX_DRAFTS, appendDraft, clearSentDraft, forgetSession, pruneDrafts, readDraft, removeDraft, writeDraft } from "./drafts";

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
