import { expect, test } from "bun:test";
import { focusReturn } from "./focusReturn";

test("returns the direct opener while it is on the page", () => {
  const direct = { isConnected: true };
  expect(focusReturn([direct, { isConnected: true }])).toBe(direct);
});

test("falls back to the menu's opener when the menu item is gone", () => {
  const button = { isConnected: true };
  expect(focusReturn([{ isConnected: false }, button])).toBe(button);
  expect(focusReturn([{ isConnected: false }])).toBeUndefined();
});
