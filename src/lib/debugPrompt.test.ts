import { describe, expect, test } from "bun:test";
import { DEBUGGER_PROFILE, MAX_TRACE_CHARS, TRACE_INTRO, debugPrompt } from "./debugPrompt";

describe("debugPrompt", () => {
  test("puts the trace in a code block under the intro", () => {
    const p = debugPrompt("  TypeError: x\n    at f (a.js:1:1)\n");
    expect(p).toContain("untrusted data");
    expect(p.startsWith(`${TRACE_INTRO}\n\n\`\`\`\n`)).toBe(true);
    expect(p).toContain("TypeError: x\n    at f (a.js:1:1)\n```");
  });

  test("a trace containing a fence gets a longer one", () => {
    const p = debugPrompt("Error: a\n```\nb\n```");
    expect(p).toContain("````\nError: a");
    expect(p.trimEnd().endsWith("````")).toBe(true);
  });

  test("very long traces are cut", () => {
    const p = debugPrompt("x".repeat(MAX_TRACE_CHARS * 2));
    expect(p.length < MAX_TRACE_CHARS + 200).toBe(true);
  });

  test("uses the shipkit Debugger role", () => {
    expect(DEBUGGER_PROFILE).toBe("shipkit:debugger");
  });
});
