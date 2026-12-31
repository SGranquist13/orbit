import { expect, test } from "bun:test";
import { codePanels } from "./panels";

test("Activity goes below Explorer in a small window and both stay out of the editor", () => {
  for (const space of [680, 728, 840, 930, 931, 1000, 1208, 2328]) {
    const { width, stacked } = codePanels(space, 480, false, 280);
    expect(space - width - 3 - (stacked ? 0 : 280)).toBeGreaterThan(399);
  }
  expect(codePanels(728, 248, false, 280).stacked).toBe(true);
  expect(codePanels(1208, 480, false, 280).width).toBe(480);
});

test("a single panel stays beside the editor", () => {
  expect(codePanels(728, 248, true, 280).stacked).toBe(false);
  expect(codePanels(728, 248, false, 0).stacked).toBe(false);
});
