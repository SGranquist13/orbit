import { expect, test } from "bun:test";
import { parseReviewMessage, reviewMessage } from "./review";

const comment = (over: object) => ({ id: "1", path: "src/a.ts", side: "new", startLine: 14, endLine: 14, excerpt: "  const a = 1;", text: "Why one?", ...over }) as Parameters<typeof reviewMessage>[0][number];

test("sent review comments read back as they were written", () => {
  const sent = reviewMessage([
    comment({}),
    comment({ path: "b.md", startLine: 2, endLine: 4, excerpt: "```ts\nx\n```", text: "Two parts:\n\n1. `x`\n```\ny\n```" }),
    comment({ side: "old", text: "Last" }),
  ]);
  const back = parseReviewMessage(sent)!;
  expect(back.map((c) => c.place)).toContain("b.md:2-4");
  expect(back[0]).toEqual({ place: "src/a.ts:14", excerpt: "  const a = 1;", text: "Why one?" });
  expect(back.at(-1)).toEqual({ place: "src/a.ts:14 (removed, base side)", excerpt: "  const a = 1;", text: "Last" });
  expect(back.find((c) => c.place.startsWith("b.md"))!.excerpt).toBe("```ts\nx\n```");
});

test("anything else is left alone", () => {
  expect(parseReviewMessage("Fix `a.ts`\n```\nx\n```")).toBeNull();
  expect(parseReviewMessage("Review comments on your changes:\n\nsee above")).toBeNull();
});
