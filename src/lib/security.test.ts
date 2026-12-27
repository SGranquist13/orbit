import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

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
    expect(JSON.parse(read("src-tauri/capabilities/default.json")).remote).toBeUndefined();
  });
});
