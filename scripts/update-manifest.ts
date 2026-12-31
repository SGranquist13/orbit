// Writes latest.json, the file installed copies read to find a newer release (src-tauri/src/updates.rs).
//   bun scripts/update-manifest.ts <version> <notes file> <installer name> <.sig file> [output]
import { basename } from "node:path";

const DOWNLOADS = "https://github.com/SGranquist13/orbit/releases/download";

export function manifest(version: string, notes: string, installer: string, signature: string, now = new Date()) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Version must be x.y.z, got " + version);
  if (basename(installer) !== installer || !installer.endsWith(".exe") || !installer.includes(version))
    throw new Error("Expected the installer file name for " + version + ", got " + installer);
  const sig = signature.trim();
  if (!/^[A-Za-z0-9+/]+=*$/.test(sig)) throw new Error("The .sig file is empty or not base64");
  return {
    version,
    notes: notes.replace(/^\uFEFF/, "").trim(),
    pub_date: now.toISOString(),
    platforms: { "windows-x86_64": { signature: sig, url: `${DOWNLOADS}/v${version}/${installer}` } },
  };
}

if (import.meta.main) {
  const [version, notes, installer, sig, out = "latest.json"] = Bun.argv.slice(2);
  if (!sig) throw new Error("Usage: update-manifest.ts <version> <notes file> <installer name> <.sig file> [output]");
  const result = manifest(version, await Bun.file(notes).text(), installer, await Bun.file(sig).text());
  await Bun.write(out, JSON.stringify(result, null, 2) + "\n");
}
