// Writes THIRD_PARTY_LICENSES.txt: the licence and notice texts of everything compiled into or copied
// into the Windows build. Needs `bun install` and cargo; no timestamps or local paths, so the output
// depends only on the lockfiles. Components with no package (vendored or downloaded by the bundler)
// are covered by hand in THIRD_PARTY_NOTICES.md.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export const TARGET = "x86_64-pc-windows-msvc";
/** Dev dependencies whose code still ends up in the bundle (Tailwind's base CSS, the module runtime). */
const BUNDLED_DEV = ["tailwindcss", "rolldown"];

export interface Component { ecosystem: "cargo" | "npm"; name: string; version: string; license: string; dir: string; licenseFile?: string }

const LICENCE_NAME = /^(licen[cs]e|copying|copyright|notice|unlicense|third.?party.?notices)/i;
const SOURCE_EXT = /\.(rs|[cm]?[jt]sx?|c|cc|cpp|h|hpp|py|json|sh)$/i;
const SKIP_DIRS = new Set(["node_modules", "target", "test", "tests", "benches", "examples"]);

/** Licence and notice files, including those of vendored source (whisper.cpp inside whisper-rs-sys). */
export function licenceTexts(dir: string, extra?: string): { file: string; text: string }[] {
  const files: string[] = [];
  const walk = (at: string, depth: number) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, e.name);
      if (e.isFile() && LICENCE_NAME.test(e.name) && !SOURCE_EXT.test(e.name)) files.push(path);
      else if (e.isDirectory() && depth < 4 && !SKIP_DIRS.has(e.name)) walk(path, depth + 1);
    }
  };
  walk(dir, 0);
  if (extra && existsSync(join(dir, extra))) files.push(join(dir, extra));
  return [...new Set(files)]
    .map((path) => ({
      file: relative(dir, path).replaceAll("\\", "/"),
      text: readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim(),
    }))
    .sort((a, b) => compare(a.file, b.file));
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Crates linked into the app: normal dependencies only, without proc macros and what only they use. */
export function shippedCrates(meta: any): Component[] {
  const packages = new Map<string, any>(meta.packages.map((p: any) => [p.id, p]));
  const nodes = new Map<string, any>(meta.resolve.nodes.map((n: any) => [n.id, n]));
  const seen = new Set<string>();
  const queue: string[] = [meta.resolve.root];
  while (queue.length) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id).deps) {
      if (!dep.dep_kinds.some((k: any) => k.kind === null)) continue;
      if (!packages.get(dep.pkg).targets.some((t: any) => t.kind.includes("proc-macro"))) queue.push(dep.pkg);
    }
  }
  seen.delete(meta.resolve.root);
  return [...seen].map((id) => {
    const p = packages.get(id);
    return { ecosystem: "cargo", name: p.name, version: p.version, license: p.license ?? "see licence file",
      dir: dirname(p.manifest_path), licenseFile: p.license_file ?? undefined };
  });
}

function resolvePackage(name: string, from: string): string | null {
  for (let at = from; ; at = dirname(at)) {
    const dir = join(at, "node_modules", name);
    if (existsSync(join(dir, "package.json"))) return realpathSync(dir);
    if (dirname(at) === at) return null;
  }
}

/** package.json runtime dependencies and everything they pull in (type-only packages ship no code). */
export function shippedPackages(root: string): Component[] {
  const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const found = new Map<string, Component>();
  const seen = new Set<string>();
  const add = (name: string, from: string, optional: boolean, follow: boolean) => {
    if (name.startsWith("@types/")) return;
    const dir = resolvePackage(name, from);
    if (!dir) {
      if (optional) return;
      throw new Error(`${name} is not installed: run bun install`);
    }
    if (seen.has(dir)) return;
    seen.add(dir);
    const p = manifest(dir);
    found.set(`${p.name}@${p.version}`, { ecosystem: "npm", name: p.name, version: p.version, license: p.license ?? "not declared", dir });
    if (!follow) return;
    for (const dep of Object.keys(p.dependencies ?? {})) add(dep, dir, false, true);
    for (const dep of Object.keys(p.optionalDependencies ?? {})) add(dep, dir, true, true);
    for (const dep of Object.keys(p.peerDependencies ?? {})) add(dep, dir, !!p.peerDependenciesMeta?.[dep]?.optional, true);
  };
  for (const name of Object.keys(manifest(root).dependencies ?? {})) add(name, root, false, true);
  for (const name of BUNDLED_DEV) add(name, root, false, false);
  return [...found.values()];
}

/**
 * Notices copied from upstream for a package that ships none: ONNX Runtime's WebAssembly holds other
 * projects' code. Replace the file when the version changes (from the matching tag on GitHub).
 */
export function upstreamNotices(root: string): string {
  const shipped = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["onnxruntime-web"];
  const text = readFileSync(join(root, "licenses/onnxruntime.txt"), "utf8").replace(/\r\n?/g, "\n").trim();
  if (!text.startsWith(`ONNX Runtime ${shipped},`)) throw new Error(`licenses/onnxruntime.txt is not for onnxruntime-web ${shipped}`);
  return `\n${"=".repeat(78)}\n${text}\n`;
}

/** Licence texts copied by hand into licenses/upstream for packages that ship none, by package name. */
const UPSTREAM: Record<string, string> = {
  "@ricky0123/vad-web": "vad-web", "guid-typescript": "guid-typescript", "react-remove-scroll-bar": "react-remove-scroll-bar",
  "alloc-stdlib": "alloc-stdlib", "selectors": "selectors", "webview2-com": "webview2-com", "webview2-com-sys": "webview2-com",
  "onnxruntime-common": "../onnxruntime", "onnxruntime-web": "../onnxruntime",
};

/** What the package ships, or the text kept for it here. Empty when there is neither. */
export function textsFor(c: Component): { file: string; text: string }[] {
  const texts = licenceTexts(c.dir, c.licenseFile);
  const kept = UPSTREAM[c.name];
  if (texts.length || !kept) return texts;
  if (kept.startsWith("..")) return [{ file: "LICENSE", text: "See \"ONNX Runtime\" at the end of this file." }];
  return [{ file: "LICENSE", text: readFileSync(join(import.meta.dir, "../licenses/upstream", `${kept}.txt`), "utf8").replace(/\r\n?/g, "\n").trim() }];
}

export function render(components: Component[]): string {
  const sorted = [...components].sort((a, b) =>
    compare(a.ecosystem, b.ecosystem) || compare(a.name, b.name) || compare(a.version, b.version));
  const blocks = sorted.map((c) => {
    const texts = textsFor(c);
    const body = texts.length
      ? texts.map((t) => `--- ${t.file} ---\n${t.text}`).join("\n\n")
      : `Licence text not included in package. Licence: ${c.license}`;
    return `${"=".repeat(78)}\n${c.name} ${c.version} (${c.ecosystem})\nLicence: ${c.license}\n\n${body}\n`;
  });
  return "Third-party licences for Orbit's Windows build.\nSee also THIRD_PARTY_NOTICES.md.\n\n" + blocks.join("\n");
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const cargo = Bun.spawnSync(["cargo", "metadata", "--manifest-path", join(root, "src-tauri/Cargo.toml"),
    "--format-version", "1", "--filter-platform", TARGET, "--locked"], { stderr: "inherit" });
  if (cargo.exitCode !== 0) throw new Error("cargo metadata failed");
  const components = [...shippedCrates(JSON.parse(cargo.stdout.toString())), ...shippedPackages(root)];
  const out = Bun.argv[2] ?? join(root, "THIRD_PARTY_LICENSES.txt");
  await Bun.write(out, render(components) + upstreamNotices(root));
  const missing = components.filter((c) => !textsFor(c).length).map((c) => `${c.name} ${c.version}`);
  console.log(`${components.length} components written to ${out}`);
  if (missing.length) console.log(`No licence text in: ${missing.sort().join(", ")}`);
}
