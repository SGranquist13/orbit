import { expect, test } from "bun:test";
import { readDraft } from "./drafts";
import { sendReply } from "./reply";

test("a reply that could not be sent is kept in the composer", async () => {
  const fail = async () => { throw new Error("agent missing"); };
  expect(await sendReply("reply-fail", "try this", fail).then(() => "", String)).toContain("agent missing");
  expect(readDraft("reply-fail")).toBe("try this");
});

test("a sent reply leaves no draft", async () => {
  await sendReply("reply-ok", "done", async () => {});
  expect(readDraft("reply-ok")).toBe("");
});
