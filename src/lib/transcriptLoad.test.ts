import { expect, test } from "bun:test";
import { transcriptLoader } from "./transcriptLoad";

test("keeps events that arrive while the history is being read, without duplicates", async () => {
  const loader = transcriptLoader<{ seq: number }>();
  let answer: (events: { seq: number }[]) => void = () => {};
  let applied: number[] = [];
  const done = loader.load("a", () => new Promise((resolve) => (answer = resolve)), (events) => (applied = events.map((e) => e.seq)));
  loader.received("a", { seq: 2 });
  loader.received("a", { seq: 3 });
  loader.received("b", { seq: 9 });
  answer([{ seq: 1 }, { seq: 2 }]);
  await done;
  expect(applied).toEqual([1, 2, 3]);
});

test("keeps an event that could not be stored and arrived while loading", async () => {
  const loader = transcriptLoader<{ seq: number }>();
  let answer: (events: { seq: number }[]) => void = () => {};
  let applied: number[] = [];
  const done = loader.load("a", () => new Promise((resolve) => (answer = resolve)), (events) => (applied = events.map((e) => e.seq)));
  loader.received("a", { seq: -1 });
  answer([{ seq: 1 }]);
  await done;
  expect(applied).toEqual([1, -1]);
});
