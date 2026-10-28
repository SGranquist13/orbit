import type { ReleaseBump, ReleaseInfo, ReleaseOptions } from "./ipc";

type Ver = [number, number, number];

/** `1.2.3` or `v1.2.3`; anything else (prereleases included) is not a release baseline. */
export function parseVer(s: string): Ver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** A version the user may type: `1.2.3` with an optional `-prerelease` / `+build`, no `v`. */
export function isValidVersion(s: string): boolean {
  return /^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$/.test(s);
}

export function bumpVersion(from: string, level: ReleaseBump): string {
  const [a, b, c] = parseVer(from) ?? [0, 0, 0];
  if (level === "major") return `${a + 1}.0.0`;
  if (level === "minor") return `${a}.${b + 1}.0`;
  return `${a}.${b}.${c + 1}`;
}

/** What the bump selector counts from: the last release tag, else the version in the files. */
export function baseline(info: Pick<ReleaseInfo, "lastTag" | "currentVersion">): string {
  return [info.lastTag, info.currentVersion].find((v) => v && parseVer(v)) ?? "0.0.0";
}

/** Which selector button a version corresponds to (custom when it matches none). */
export function levelOf(info: Pick<ReleaseInfo, "lastTag" | "currentVersion">, version: string): ReleaseBump | "custom" {
  const from = baseline(info);
  return (["patch", "minor", "major"] as const).find((l) => bumpVersion(from, l) === version) ?? "custom";
}

/** Why the release cannot start, or null. */
export function releaseProblem(info: ReleaseInfo, version: string, options: ReleaseOptions): string | null {
  if (!isValidVersion(version)) return "Enter a version like 1.2.3.";
  if (info.lastTag && info.lastTag.replace(/^v/, "") === version) return `${info.lastTag} is already released.`;
  if (!info.clean) return "The base checkout has uncommitted changes; commit or stash them first.";
  if (options.githubRelease && !options.push) return "A GitHub release needs the tag pushed first.";
  if ((options.push || options.githubRelease) && !info.hasRemote) return "This repository has no remote to push to.";
  return null;
}

/** The exact list of things the confirm dialog promises. */
export function confirmMessage(info: ReleaseInfo, version: string, options: ReleaseOptions): string {
  const tag = `v${version}`;
  const files = info.files.map((f) => f.path);
  const lock = info.files.some((f) => f.kind === "Cargo.toml") ? " (and Cargo.lock)" : "";
  const steps = [
    files.length ? `Set the version to ${version} in ${files.join(", ")}${lock}` : "Change no version file (tag-only release)",
    "Add the notes to CHANGELOG.md",
    `Commit "chore(release): ${tag}" on ${info.base}`,
    `Create the annotated tag ${tag}`,
    options.push ? `Push ${info.base} and ${tag} to origin` : null,
    options.githubRelease ? `Create ${options.draft ? "a draft " : "a "}GitHub release for ${tag}${options.draft ? "" : " (published immediately)"}` : null,
  ].filter((s): s is string => !!s);
  return `Release ${tag} of ${info.repoName}?\n\n${steps.map((s) => `- ${s}`).join("\n")}${options.push ? "" : "\n\nNothing is pushed."}`;
}
