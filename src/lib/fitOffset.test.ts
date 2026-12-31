import { expect, test } from "bun:test";
import { fitOffset } from "./fitOffset";

test("floating surfaces stay in the viewport even at a corner", () => {
  for (const size of [600, 960, 900, 1440]) {
    for (const start of [-450, -1, 8, 100, size - 5]) {
      const end = start + 416;
      const shift = fitOffset(start, end, size);
      expect(start + shift >= 8 && end + shift <= size - 8).toBe(true);
    }
  }
});
