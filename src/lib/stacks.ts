import type { Stack, StackLayer, StackPlanLayer } from "./ipc";

export const MIN_LAYERS = 2;
export const MAX_LAYERS = 6;

/** Mirrors `validate_layers` in `stacks.rs`: the message to show, or null when the plan can be created. */
export function planProblem(layers: StackPlanLayer[], files: string[]): string | null {
  if (layers.length < MIN_LAYERS || layers.length > MAX_LAYERS) return `A stack needs ${MIN_LAYERS} to ${MAX_LAYERS} layers`;
  const known = new Set(files);
  const seen = new Set<string>();
  for (const [i, l] of layers.entries()) {
    if (!l.title.trim()) return `Layer ${i + 1} needs a title`;
    if (l.files.length === 0) return `Layer ${i + 1} has no files`;
    for (const f of l.files) {
      if (!known.has(f)) return `${f} is not part of this change`;
      if (seen.has(f)) return `${f} is in more than one layer`;
      seen.add(f);
    }
  }
  const missing = files.find((f) => !seen.has(f));
  return missing ? `${missing} is not in any layer` : null;
}

/** Moves `path` into layer `to` (appended). Layers left empty are kept so the editor can show why it is invalid. */
export function moveFile(layers: StackPlanLayer[], path: string, to: number): StackPlanLayer[] {
  if (to < 0 || to >= layers.length) return layers;
  return layers.map((l, i) => {
    const without = l.files.filter((f) => f !== path);
    return i === to ? { ...l, files: [...without, path] } : { ...l, files: without };
  });
}

/** Swaps layer `i` with its neighbour (`dir` -1 = earlier, +1 = later). */
export function moveLayer(layers: StackPlanLayer[], i: number, dir: -1 | 1): StackPlanLayer[] {
  const j = i + dir;
  if (i < 0 || j < 0 || i >= layers.length || j >= layers.length) return layers;
  const out = layers.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

export function renameLayer(layers: StackPlanLayer[], i: number, title: string): StackPlanLayer[] {
  return layers.map((l, k) => (k === i ? { ...l, title } : l));
}

/** The layers and the file counts a stack is made of, e.g. "3 layers" for the Ship panel line. */
export function stackSummary(stack: Stack): string {
  const merged = stack.layers.filter((l) => l.state === "MERGED").length;
  const n = stack.layers.length;
  return merged === n ? `All ${n} merged` : `${merged} of ${n} merged`;
}

/** One word for a layer's PR in the stack view. */
export function layerState(l: StackLayer): "merged" | "closed" | "draft" | "open" | "pending" {
  if (l.state === "MERGED") return "merged";
  if (l.state === "CLOSED") return "closed";
  if (!l.state) return "pending";
  return l.isDraft ? "draft" : "open";
}

/** The checks dot: bad when any failed, run while pending, ok when all passed, none without checks. */
export function checksTone(l: StackLayer): "bad" | "run" | "ok" | "none" {
  if (l.checksFailed > 0) return "bad";
  if (l.checksPending > 0) return "run";
  return l.checksPassed > 0 ? "ok" : "none";
}

/** Whether to offer "Split into stack" in the Ship panel without the palette. */
export function shouldSuggestStack(changedLines: number, threshold: number, hasStack: boolean): boolean {
  return !hasStack && threshold > 0 && changedLines > threshold;
}

/** Drops layer `i`, its files joining the layer below (or the one above for the first). */
export function removeLayer(layers: StackPlanLayer[], i: number): StackPlanLayer[] {
  if (layers.length <= 1 || i < 0 || i >= layers.length) return layers;
  const into = i > 0 ? i - 1 : 1;
  return layers.flatMap((l, k) => (k === i ? [] : k === into ? [{ ...l, files: i > 0 ? [...l.files, ...layers[i].files] : [...layers[i].files, ...l.files] }] : [l]));
}

/** Appends an empty layer (the editor flags it until a file is moved in). */
export function addLayer(layers: StackPlanLayer[]): StackPlanLayer[] {
  return layers.length >= MAX_LAYERS ? layers : [...layers, { title: `Part ${layers.length + 1}`, body: "", files: [] }];
}
