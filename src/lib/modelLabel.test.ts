import { expect, test } from "bun:test";
import type { ModelInfo } from "./ipc";
import { chipLabel, effortsFor, validModelId } from "./settings";

const model = (id: string, label: string, isDefault: boolean, efforts: string[]): ModelInfo =>
  ({ id, label, isDefault, efforts, description: "", defaultEffort: null });
const lists = { claude: [model("opus", "Opus 5.6", true, ["low", "high", "xhigh"]), model("haiku", "Haiku 5.5", false, [])] };

test("the chip names the model and the effort that will be sent", () => {
  expect(chipLabel("claude", "opus", "high", lists)).toBe("Opus 5.6 · High");
  expect(chipLabel("claude", "opus", "", lists)).toBe("Opus 5.6");
  expect(chipLabel("claude", "", "xhigh", lists)).toBe("Default (Opus 5.6) · Extra high");
  expect(chipLabel("claude", "haiku", "high", lists)).toBe("Haiku 5.5");
  expect(chipLabel("claude", "opus", "max", lists)).toBe("Opus 5.6");
  expect(chipLabel("codex", "", "", lists)).toBe("Default");
  expect(chipLabel("claude", "claude-opus-5-5", "low", lists)).toBe("claude-opus-5-5 · Low");
  expect(chipLabel("claude", "local:qwen3:8b", "high", lists)).toBe("Local: qwen3:8b");
});

test("effort levels follow the model", () => {
  expect(effortsFor("claude", "haiku", lists)).toEqual([]);
  expect(effortsFor("claude", "typed-by-hand", lists)).toContain("max");
});

test("a typed model ID", () => {
  for (const ok of ["opus", "claude-opus-5-5", "opus[1m]", "local:qwen3:8b", "hf.co/a/b_c", "claude-opus-5-5@20261001"]) expect(validModelId(ok)).toBe(true);
  for (const bad of ["", "-x", "--model", "a b", "a;b", "a&b", 'a"b', "a\\b"]) expect(validModelId(bad)).toBe(false);
  expect(validModelId("Gemini 3 Pro (High)", "antigravity")).toBe(true);
  expect(validModelId(" ", "antigravity")).toBe(false);
});
