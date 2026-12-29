import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { webUrl } from "./openExternal";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("live preview frame", () => {
  test("cannot leave its frame, open windows, block the app or download", () => {
    const sandbox = read("src/components/PreviewPanel.tsx").match(/sandbox="([^"]*)"/)![1].split(" ").sort();
    expect(sandbox).toEqual(["allow-forms", "allow-same-origin", "allow-scripts"]);
  });

  test("the main window is built by the backend, with its navigation guards", () => {
    expect(JSON.parse(read("src-tauri/tauri.conf.json")).app.windows[0].create).toBe(false);
    expect(read("src-tauri/src/lib.rs")).toContain(".on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)");
  });

  test("no capability lets a remote page call the app", () => {
    expect("remote" in JSON.parse(read("src-tauri/capabilities/default.json"))).toBe(false);
  });
});

describe("links and paths", () => {
  test("only http and https reach the browser", () => {
    expect(webUrl("https://github.com/a/b/pull/1")).toBe("https://github.com/a/b/pull/1");
    expect(webUrl("HTTP://localhost:3000")).toBe("http://localhost:3000/");
    for (const url of ["file:///C:/x.exe", "javascript:alert(1)", "vscode://file/x", "ms-msdt:/id", "mailto:a@b.c", "\\\\server\\share\\x.exe", "//server/share", "C:\\x.exe", "docs/readme.md", ""]) {
      expect(webUrl(url)).toBeNull();
    }
  });

  test("the window may open web addresses and reveal files, never open a path", () => {
    const permissions = JSON.parse(read("src-tauri/capabilities/default.json")).permissions;
    const opener = permissions.filter((p: string | { identifier: string }) => (typeof p === "string" ? p : p.identifier).startsWith("opener:"));
    expect(opener).toEqual([{ identifier: "opener:allow-open-url", allow: [{ url: "http://*" }, { url: "https://*" }] }, "opener:allow-reveal-item-in-dir"]);
  });

  test("opening goes through the checked helper", () => {
    const sources = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync(root)].map(p => p.replaceAll("\\", "/"));
    const direct = sources.filter(p => p !== "src/lib/openExternal.ts" && !p.endsWith(".test.ts") && /\b(openUrl|openPath)\b.*plugin-opener|window\.open\(/.test(read(p)));
    expect(direct).toEqual([]);
  });
});

describe("approved folders", () => {
  test("the window has no way to send a new folder path", () => {
    const ipc = read("src/lib/ipc.ts");
    expect(ipc).toContain('invoke<Repo | null>("pick_repo")');
    expect(ipc.includes('"add_repo"')).toBe(false);
    expect(read("src/components/Chat.tsx").includes("plugin-dialog")).toBe(false);
    expect(read("src/components/prompt/Composer.tsx").includes("plugin-dialog")).toBe(false);
    expect(read("src/components/Sidebar.tsx").includes("plugin-dialog")).toBe(false);
  });
});
