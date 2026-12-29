import { expect, test } from "bun:test";
import { chatTitle } from "./chatTitle";

test("a long task is cut after a whole word", () => {
  expect(chatTitle("  Add a line\n more")).toBe("Add a line");
  expect(chatTitle("Add one short sentence about the tests at the end of README.md so people know")).toBe("Add one short sentence about the tests at the…");
  const long = chatTitle("x".repeat(80));
  expect(long).toBe(`${"x".repeat(47)}…`);
});
