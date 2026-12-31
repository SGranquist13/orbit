import { expect, test } from "bun:test";
import { historyWindow, PAGE } from "./transcriptWindow";

const blocks = Array.from({ length: 5000 }, (_, i) => ({ key: String(2 * i + 1) }));
test("mount only recent history and keep the live tail open", () => {
  expect(historyWindow([])).toEqual({ start: 0, end: null });
  expect(historyWindow(blocks)).toEqual({ start: 5000 - PAGE, end: null });
  expect(historyWindow(blocks, 9999)).toEqual(historyWindow(blocks));
});
test("search renders a bounded window around an older or folded event", () => {
  expect(historyWindow(blocks, 1)).toEqual({ start: 0, end: PAGE });
  expect(historyWindow(blocks, 2002)).toEqual({ start: 1000 - PAGE / 2, end: 1000 + PAGE / 2 });
  const preview = [...blocks];
  preview.splice(2, 0, { key: "7000" });
  expect(historyWindow(preview, 7000)).toEqual({ start: 0, end: PAGE });
});
