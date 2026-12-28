import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Step = { name?: string; shell?: string; run?: string };
const file = join(import.meta.dir, "../.github/workflows/release.yml");
const steps: Step[] = (Bun.YAML.parse(await Bun.file(file).text()) as any).jobs.installer.steps;
const script = (name: string) => steps.find((s) => s.name === name)!.run!;

test("no script has an expression pasted into it", () => {
  // Values reach scripts through env, so a tag name can't become code.
  expect(steps.filter((s) => s.run?.includes("${{")).map((s) => s.name)).toEqual([]);
});

// GitHub's runners and most Windows machines have PowerShell 7; without it these are skipped.
const pwsh = Bun.which("pwsh");

function run(name: string, env: Record<string, string>, files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "orbit-release-"));
  try {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    writeFileSync(join(dir, "step.ps1"), `$ErrorActionPreference = 'stop'\n${script(name)}`);
    const done = Bun.spawnSync([pwsh!, "-NoProfile", "-NonInteractive", "-File", "step.ps1"], {
      cwd: dir,
      env: { ...process.env, GITHUB_ENV: join(dir, "env"), ...env },
    });
    return { ok: done.exitCode === 0, notes: existsSync(join(dir, "notes.md")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.skipIf(!pwsh)("the tag must name the app version", () => {
  const files = { "package.json": '{"version":"1.2.3"}' };
  expect(run("Tag matches the app version", { TAG: "v1.2.3" }, files).ok).toBe(true);
  expect(run("Tag matches the app version", { TAG: "v1.2.4" }, files).ok).toBe(false);
}, 60_000);

test.skipIf(!pwsh)("a version without release notes stops the release", () => {
  const notes = (changelog: string) => run("Release notes from CHANGELOG.md", { VERSION: "1.2.3" }, { "CHANGELOG.md": changelog });
  expect(notes("## 1.2.3 - 2027-01-01\r\n\r\n- Fixed it\r\n")).toEqual({ ok: true, notes: true });
  expect(notes("## 1.2.3 - 2027-01-01\n\n## 1.2.2 - 2026-01-01\n\n- old\n")).toEqual({ ok: false, notes: false });
}, 60_000);
