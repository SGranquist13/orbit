import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, shippedCrates, shippedPackages, textsFor, upstreamNotices } from "./licenses";

test("only linked crates are listed", () => {
  const pkg = (id: string, kind = "lib") => ({ id, name: id, version: "1.0.0", license: "MIT", manifest_path: `/c/${id}/Cargo.toml`, targets: [{ kind: [kind] }] });
  const dep = (pkg: string, kind: string | null = null) => ({ pkg, dep_kinds: [{ kind }] });
  const found = shippedCrates({
    packages: [pkg("app"), pkg("linked"), pkg("deep"), pkg("macro", "proc-macro"), pkg("syn"), pkg("dev"), pkg("build")],
    resolve: { root: "app", nodes: [
      { id: "app", deps: [dep("linked"), dep("macro"), dep("dev", "dev"), dep("build", "build")] },
      { id: "linked", deps: [dep("deep")] },
      { id: "macro", deps: [dep("syn")] },
      ...["deep", "syn", "dev", "build"].map((id) => ({ id, deps: [] })),
    ] },
  });
  expect(found.map((c) => c.name).sort()).toEqual(["deep", "linked"]);
});

test("runtime npm packages are listed, build tools are not", () => {
  const names = shippedPackages(join(import.meta.dir, "..")).map((c) => c.name);
  for (const name of ["react", "scheduler", "onnxruntime-web", "tailwindcss"]) expect(names).toContain(name);
  for (const name of ["typescript", "vite", "@types/react"]) expect(names.includes(name)).toBe(false);
});

test("output is ordered, includes vendored texts and says when there is none", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbit-licenses-"));
  try {
    mkdirSync(join(dir, "a/vendor"), { recursive: true });
    mkdirSync(join(dir, "b"));
    writeFileSync(join(dir, "a/LICENSE"), "\uFEFFtop\r\ntext\r\n");
    writeFileSync(join(dir, "a/vendor/COPYING"), "vendored");
    writeFileSync(join(dir, "a/license.rs"), "not a licence");
    const one = { ecosystem: "cargo" as const, name: "alpha", version: "1.0.0", license: "MIT", dir: join(dir, "a") };
    const two = { ecosystem: "cargo" as const, name: "beta", version: "2.0.0", license: "Zlib", dir: join(dir, "b") };
    const out = render([two, one]);
    expect(out).toBe(render([one, two]));
    expect(out.indexOf("alpha") < out.indexOf("beta")).toBe(true);
    expect(out).toContain("top\ntext");
    expect(out).toContain("--- vendor/COPYING ---\nvendored");
    expect(out).toContain("Licence text not included in package. Licence: Zlib");
    expect(out.includes("not a licence") || out.includes(dir)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every npm package in the build has its licence text", () => {
  expect(shippedPackages(join(import.meta.dir, "..")).filter((c) => !textsFor(c).length).map((c) => c.name)).toEqual([]);
});

test("ONNX Runtime's own notices are included for the version shipped", () => {
  const text = upstreamNotices(join(import.meta.dir, ".."));
  expect(text).toContain("ThirdPartyNotices.txt");
  expect(text).toContain("protobuf");
});
