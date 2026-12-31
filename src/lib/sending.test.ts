import { expect, test } from "bun:test";
import { markSending, useSending } from "./sending";

test("a send in flight is remembered per chat", () => {
  markSending("a", true);
  expect(useSending.getState().chats.a).toBe(true);
  expect(useSending.getState().chats.b).toBeFalsy();
  markSending("a", false);
  expect(useSending.getState().chats.a).toBe(false);
});
