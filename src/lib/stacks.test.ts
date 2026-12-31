import { expect, test } from "bun:test";
import type { Stack, StackLayer, StackPlanLayer } from "./ipc";
import { addLayer, checksTone, layerState, moveFile, moveLayer, planProblem, removeLayer, renameLayer, shouldSuggestStack, stackSummary } from "./stacks";

const L = (title: string, files: string[]): StackPlanLayer => ({ title, body: "", files });
const files = ["a", "b", "c"];

test("plan validation matches the backend rules", () => {
  expect(planProblem([L("x", ["a", "b"]), L("y", ["c"])], files)).toBeNull();
  expect(planProblem([L("x", files)], files)).toContain("2 to 6");
  expect(planProblem([L("x", ["a", "b"]), L("y", [])], files)).toContain("no files");
  expect(planProblem([L("x", ["a", "b"]), L("y", ["b", "c"])], files)).toContain("more than one");
  expect(planProblem([L("x", ["a"]), L("y", ["b"])], files)).toContain("not in any layer");
  expect(planProblem([L("x", ["a", "b"]), L("y", ["c", "z"])], files)).toContain("not part");
  expect(planProblem([L(" ", ["a", "b"]), L("y", ["c"])], files)).toContain("title");
});

test("moving files and layers keeps every file exactly once", () => {
  const plan = [L("x", ["a", "b"]), L("y", ["c"])];
  const moved = moveFile(plan, "b", 1);
  expect(moved.map((l) => l.files)).toEqual([["a"], ["c", "b"]]);
  expect(planProblem(moved, files)).toBeNull();
  expect(moveFile(plan, "a", 5)).toBe(plan);
  expect(planProblem(moveFile(plan, "c", 0), files)).toContain("no files");
  expect(moveLayer(plan, 0, 1).map((l) => l.title)).toEqual(["y", "x"]);
  expect(moveLayer(plan, 0, -1)).toBe(plan);
  expect(renameLayer(plan, 1, "z")[1].title).toBe("z");
});

const layer = (patch: Partial<StackLayer>): StackLayer => ({ branch: "b", title: "t", body: "", files: [], prNumber: 1, url: null, state: "OPEN", isDraft: false, checksPassed: 0, checksFailed: 0, checksPending: 0, reviewDecision: "", baseBranch: "main", tip: "", ...patch });

test("removing and adding layers", () => {
  const plan = [L("x", ["a"]), L("y", ["b"]), L("z", ["c"])];
  expect(removeLayer(plan, 1).map((l) => l.files)).toEqual([["a", "b"], ["c"]]);
  expect(removeLayer(plan, 0).map((l) => l.files)).toEqual([["a", "b"], ["c"]]);
  expect(removeLayer([L("x", ["a"])], 0)).toHaveLength(1);
  expect(planProblem(removeLayer(plan, 2), files)).toBeNull();
  const grown = addLayer(plan);
  expect(grown).toHaveLength(4);
  expect(planProblem(grown, files)).toContain("no files");
  expect(addLayer(Array.from({ length: 6 }, (_, i) => L(`l${i}`, [`f${i}`])))).toHaveLength(6);
});

test("stack view helpers", () => {
  const stack: Stack = { workspaceId: "w", base: "main", state: "ok", note: null, createdAt: 0, layers: [layer({ state: "MERGED" }), layer({}), layer({})] };
  expect(stackSummary(stack)).toBe("1 of 3 merged");
  expect(stackSummary({ ...stack, layers: [layer({ state: "MERGED" })] })).toBe("All 1 merged");
  expect(layerState(layer({ state: "MERGED" }))).toBe("merged");
  expect(layerState(layer({ isDraft: true }))).toBe("draft");
  expect(layerState(layer({ state: "" }))).toBe("pending");
  expect(checksTone(layer({ checksPassed: 3, checksFailed: 1 }))).toBe("bad");
  expect(checksTone(layer({ checksPassed: 3, checksPending: 1 }))).toBe("run");
  expect(checksTone(layer({ checksPassed: 3 }))).toBe("ok");
  expect(checksTone(layer({}))).toBe("none");
});

test("the Ship panel suggests a stack only for big changes without one", () => {
  expect(shouldSuggestStack(401, 400, false)).toBe(true);
  expect(shouldSuggestStack(400, 400, false)).toBe(false);
  expect(shouldSuggestStack(900, 400, true)).toBe(false);
  expect(shouldSuggestStack(900, 0, false)).toBe(false);
});
