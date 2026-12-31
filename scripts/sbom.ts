// Offline CycloneDX inventory of both lockfiles, including build and optional dependencies.
import { createHash } from "node:crypto";
import { basename, join } from "node:path";

export async function inventory() {
  const npm = Bun.JSONC.parse(await Bun.file("bun.lock").text()).packages;
  const cargo = Bun.TOML.parse(await Bun.file("src-tauri/Cargo.lock").text()).package;
  const version = (await Bun.file("package.json").json()).version;
  const components = new Map();
  function add(ecosystem: string, name: string, version: string) {
    if (!name || !version) throw new Error("Missing component identity");
    const purl = "pkg:" + ecosystem + "/" + name.replace(/^@/, "%40") + "@" + version;
    components.set(purl, { type: "library", name, version, purl, "bom-ref": purl });
  }
  for (const entry of Object.values(npm) as string[][]) {
    const id = entry[0], split = id.lastIndexOf("@");
    if (split <= 0) throw new Error("Unexpected Bun lock entry");
    add("npm", id.slice(0, split), id.slice(split + 1));
  }
  for (const item of cargo) if (item.source) add("cargo", item.name, item.version);
  if (![...components.keys()].some(k => k.startsWith("pkg:npm/vite@")) ||
      ![...components.keys()].some(k => k.startsWith("pkg:cargo/rustls@"))) throw new Error("Incomplete SBOM");
  return { bomFormat: "CycloneDX", specVersion: "1.5", version: 1,
    metadata: { component: { type: "application", name: "Orbit", version } },
    components: [...components.values()] };
}

if (import.meta.main) {
  const [installer, dir = ".", ...extra] = Bun.argv.slice(2);
  if (!installer) throw new Error("Pass the built installer path");
  const sbom = join(dir, "orbit.cdx.json");
  await Bun.write(sbom, JSON.stringify(await inventory(), null, 2));
  const sums = [];
  for (const path of [installer, sbom, ...extra]) {
    const hash = createHash("sha256");
    for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
    sums.push(hash.digest("hex") + "  " + basename(path));
  }
  await Bun.write(join(dir, "SHA256SUMS"), sums.join("\n") + "\n");
}
