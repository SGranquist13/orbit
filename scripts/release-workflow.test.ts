import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      env: { ...process.env, GITHUB_ENV: join(dir, "env"), RUNNER_TEMP: dir, ...env },
    });
    const text = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
    return { ok: done.exitCode === 0, notes: existsSync(join(dir, "notes.md")), body: text("notes.md"), set: text("env"), signing: text("signing.conf.json"), output: String(done.stderr) + String(done.stdout) };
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
  expect(notes("## 1.2.3 - 2027-01-01\r\n\r\n- Fixed it\r\n")).toMatchObject({ ok: true, notes: true });
  expect(notes("## 1.2.3 - 2027-01-01\n\n## 1.2.2 - 2026-01-01\n\n- old\n")).toMatchObject({ ok: false, notes: false });
}, 60_000);

test.skipIf(!pwsh)("code signing is all or nothing", () => {
  const all = { ENDPOINT: "https://eus.codesigning.azure.net", ACCOUNT: "orbit", PROFILE_NAME: "public", HAS_TENANT: "true", HAS_CLIENT: "true", HAS_SECRET: "true" };
  const none = { ENDPOINT: "", ACCOUNT: "", PROFILE_NAME: "", HAS_TENANT: "false", HAS_CLIENT: "false", HAS_SECRET: "false" };
  const step = (env: Record<string, string>) => run("Windows code signing", env, {});
  const signed = step(all);
  expect([signed.ok, signed.set.includes("SIGN_CODE=true")]).toEqual([true, true]);
  expect(JSON.parse(signed.signing).bundle.windows.signCommand).toEqual({ cmd: "artifact-signing-cli", args: ["-e", all.ENDPOINT, "-a", "orbit", "-c", "public", "-d", "Orbit", "%1"] });
  const unsigned = step(none);
  expect([unsigned.ok, unsigned.set.includes("SIGN_CODE=false"), JSON.parse(unsigned.signing)]).toEqual([true, true, { bundle: {} }]);
  const partly = step({ ...all, HAS_SECRET: "false" });
  expect([partly.ok, partly.output.includes("AZURE_CLIENT_SECRET")]).toEqual([false, true]);
  expect(step({ ...all, ACCOUNT: "a b; calc" }).ok).toBe(false);
}, 60_000);

test.skipIf(!pwsh)("the notes warn about an unsigned installer only", () => {
  const notes = (SIGN_CODE: string) => run("Release notes from CHANGELOG.md", { VERSION: "1.2.3", SIGN_CODE }, { "CHANGELOG.md": "## 1.2.3 - 2027-01-01\n\n- Fixed it\n" }).body;
  expect([notes("false").includes("SmartScreen"), notes("true").includes("SmartScreen"), notes("true").includes("gh attestation verify Orbit_1.2.3_x64-setup.exe")]).toEqual([true, false, true]);
}, 60_000);
