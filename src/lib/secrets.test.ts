import { describe, expect, test } from "bun:test";
import { MCP_STORED_VALUE, type McpServer, type Settings } from "./ipc";
import { optimisticSettings, patchSettings, publicSettings, redactMcp, resolveMcp } from "./secrets";

const saved = { localApiKey: "mock-key", localApiKeySet: false, notifications: true } as Settings;
const server: McpServer = { id: "a", name: "a", transport: "stdio", command: "npx", args: ["-y"], env: { TOKEN: "mock-value", EMPTY: "" }, url: null, headers: {}, enabled: true };

describe("saved local API key", () => {
  test("is blank outbound and survives a whole object sent back", () => {
    const out = publicSettings(saved);
    expect([out.localApiKey, out.localApiKeySet]).toEqual(["", true]);
    expect(patchSettings(saved, out).localApiKey).toBe("mock-key");
    expect(patchSettings(saved, { notifications: false }).localApiKey).toBe("mock-key");
    expect(patchSettings(saved, { localApiKey: "" }).localApiKey).toBe("");
  });

  test("does not follow a changed server", () => {
    const current = { ...saved, localProvider: "openai", localUrl: "http://box:8080" } as Settings;
    expect(() => patchSettings(current, { localUrl: "http://other:8080" })).toThrow("Re-enter or remove");
    expect(() => patchSettings(current, { localUrl: "" })).toThrow("Re-enter or remove");
    expect(patchSettings(current, { localUrl: "http://box:8080/v1" }).localUrl).toBe("http://box:8080/v1");
    expect(patchSettings(current, { localUrl: "http://other", localApiKey: "next" }).localApiKey).toBe("next");
    expect(patchSettings(current, { localUrl: "http://other", localApiKey: "" }).localApiKey).toBe("");
    const ollama = patchSettings(current, { localProvider: "ollama", localUrl: "http://other" });
    expect(() => patchSettings(ollama, { localProvider: "openai" })).toThrow();
    expect("localApiKeyOrigin" in publicSettings(ollama)).toBe(false);
  });

  test("never enters optimistic state", () => {
    const before = publicSettings(saved);
    expect(optimisticSettings(before, { notifications: false }).localApiKeySet).toBe(true);
    expect(optimisticSettings(before, before).localApiKeySet).toBe(true);
    expect(optimisticSettings(before, { localApiKey: "" }).localApiKeySet).toBe(false);
    const next = optimisticSettings(before, { localApiKey: "next" });
    expect([next.localApiKey, next.localApiKeySet]).toEqual(["", true]);
  });
});

describe("saved MCP values", () => {
  const shown = redactMcp(server);

  test("are replaced outbound and restored by id and key", () => {
    expect(shown.env).toEqual({ TOKEN: MCP_STORED_VALUE, EMPTY: "" });
    expect(resolveMcp(shown, [server])).toEqual(server);
    expect(resolveMcp({ ...shown, env: { TOKEN: "" } }, [server]).env).toEqual({ TOKEN: "" });
  });

  test("are refused for an unknown key or a changed destination", () => {
    expect(() => resolveMcp({ ...shown, env: { OTHER: MCP_STORED_VALUE } }, [server])).toThrow("OTHER");
    expect(() => resolveMcp({ ...shown, id: "" }, [server])).toThrow("TOKEN");
    expect(() => resolveMcp({ ...shown, command: "other" }, [server])).toThrow("command changed");
    expect(() => resolveMcp({ ...shown, args: [] }, [server])).toThrow("arguments changed");
    expect(() => resolveMcp({ ...shown, transport: "http", url: "https://example.com" }, [server])).toThrow("transport");
  });
});
