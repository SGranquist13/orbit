import { expect, test } from "bun:test";
import { commentsSummary } from "./comments";

test("summary names the comments that stayed open", () => {
  expect(commentsSummary(3, 2, 1)).toBe("Addressed 3 comments, 1 left open");
  expect(commentsSummary(1, 1, 0)).toBe("Addressed 1 comment");
});
