import { expect, test } from "bun:test";
import { manifest } from "./update-manifest";

const exe = "Orbit_1.2.3_x64-setup.exe";

test("the manifest points at the tagged release's installer", () => {
  expect(manifest("1.2.3", "\uFEFF- Fixed things\n", exe, "c2lnbmF0dXJl\n", new Date(0))).toEqual({
    version: "1.2.3",
    notes: "- Fixed things",
    pub_date: "1970-01-01T00:00:00.000Z",
    platforms: {
      "windows-x86_64": {
        signature: "c2lnbmF0dXJl",
        url: "https://github.com/SGranquist13/orbit/releases/download/v1.2.3/" + exe,
      },
    },
  });
});

test("bad input writes nothing", () => {
  expect(() => manifest("v1.2.3", "", exe, "c2ln")).toThrow("x.y.z");
  expect(() => manifest("1.2.4", "", exe, "c2ln")).toThrow("installer file name");
  expect(() => manifest("1.2.3", "", "dir/" + exe, "c2ln")).toThrow("installer file name");
  expect(() => manifest("1.2.3", "", exe, "  ")).toThrow("sig");
});
