import { expect, test } from "bun:test";
import { previewAddress } from "./previewAddress";

test("preview rejects the development app's own origin without blocking other ports", () => {
  const dev = "http://localhost:1420";
  expect(previewAddress(1420, "/?test=1", dev)).toBeNull();
  expect(previewAddress(4200, "/project?demo=1#test", dev)).toBe("http://localhost:4200/project?demo=1#test");
  expect(previewAddress(1420, "/", "http://tauri.localhost")).toBe("http://localhost:1420/");
  expect(previewAddress(80, "/", "http://localhost")).toBeNull();
});

test("even a restored target must use a valid port and local path", () => {
  for (const path of ["//example.invalid", "/\\example.invalid", "/\r\nx", "@example.invalid", "", "/".repeat(2050)]) {
    expect(previewAddress(5000, path, "tauri://localhost")).toBeNull();
  }
  for (const port of [-1, 0, 3.5, Infinity, NaN, 65536]) {
    expect(previewAddress(port, "/", "tauri://localhost")).toBeNull();
  }
});
