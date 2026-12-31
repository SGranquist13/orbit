import { expect, test } from "bun:test";
import type { ReleaseInfo, ReleaseOptions } from "./ipc";
import { baseline, bumpVersion, confirmMessage, isValidVersion, levelOf, parseVer, releaseProblem } from "./release";

const info: ReleaseInfo = {
  repoId: "r1", repoName: "relay", base: "main", lastTag: "v1.2.0", currentVersion: "1.2.0",
  files: [{ path: "package.json", kind: "package.json", version: "1.2.0" }, { path: "Cargo.toml", kind: "Cargo.toml", version: "1.2.0" }],
  commits: 3, prs: 3, source: "prs", notes: "", bump: "minor", version: "1.3.0", clean: true, hasRemote: true,
};
const off: ReleaseOptions = { push: false, githubRelease: false, draft: true };

test("versions parse, validate and bump", () => {
  expect(parseVer("v1.2.3")).toEqual([1, 2, 3]);
  expect(parseVer("1.2")).toBeNull();
  expect(parseVer("1.2.3-rc1")).toBeNull();
  expect(isValidVersion("1.2.3") && isValidVersion("1.2.3-rc.1")).toBe(true);
  expect(isValidVersion("v1.2.3") || isValidVersion("1.2") || isValidVersion("")).toBe(false);
  expect(bumpVersion("v1.2.3", "major")).toBe("2.0.0");
  expect(bumpVersion("1.2.3", "minor")).toBe("1.3.0");
  expect(bumpVersion("1.2.3", "patch")).toBe("1.2.4");
  expect(bumpVersion("junk", "patch")).toBe("0.0.1");
});

test("the selector counts from the last tag, else the files", () => {
  expect(baseline(info)).toBe("v1.2.0");
  expect(baseline({ lastTag: null, currentVersion: "0.4.0" })).toBe("0.4.0");
  expect(baseline({ lastTag: null, currentVersion: null })).toBe("0.0.0");
  expect(levelOf(info, "1.3.0")).toBe("minor");
  expect(levelOf(info, "1.2.1")).toBe("patch");
  expect(levelOf(info, "3.0.0")).toBe("custom");
});

test("problems block the release", () => {
  expect(releaseProblem(info, "1.3.0", off)).toBeNull();
  expect(releaseProblem(info, "1.3", off)).toContain("like 1.2.3");
  expect(releaseProblem(info, "1.2.0", off)).toContain("already released");
  expect(releaseProblem({ ...info, clean: false }, "1.3.0", off)).toContain("uncommitted");
  expect(releaseProblem(info, "1.3.0", { ...off, githubRelease: true })).toContain("pushed first");
  expect(releaseProblem({ ...info, hasRemote: false }, "1.3.0", { ...off, push: true })).toContain("no remote");
});

test("the confirm text lists exactly what will happen", () => {
  const local = confirmMessage(info, "1.3.0", off);
  expect(local).toContain("package.json, Cargo.toml (and Cargo.lock)");
  expect(local).toContain('Commit "chore(release): v1.3.0" on main');
  expect(local).toContain("annotated tag v1.3.0");
  expect(local).toContain("Nothing is pushed.");
  expect(local).not.toContain("GitHub");
  const all = confirmMessage(info, "1.3.0", { push: true, githubRelease: true, draft: true });
  expect(all).toContain("Push main and v1.3.0 to origin");
  expect(all).toContain("a draft GitHub release for v1.3.0");
  expect(all).not.toContain("Nothing is pushed");
  expect(confirmMessage(info, "1.3.0", { push: true, githubRelease: true, draft: false })).toContain("published immediately");
  expect(confirmMessage({ ...info, files: [] }, "1.3.0", off)).toContain("tag-only release");
});
