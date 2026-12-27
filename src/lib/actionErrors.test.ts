import { expect, test } from "bun:test";
import { actionFailure, errorDetail, recoveryHint } from "./actionErrors";

test("failures include context and recovery without dumping command payloads or stacks", () => {
  expect(actionFailure("Couldn’t save.", new Error("Disk full"), "Free space and retry."))
    .toBe("Couldn’t save.\nDisk full\nFree space and retry.");
  expect(errorDetail({ message: "Error: no access", args: "sensitive input" })).toBe("no access");
  expect(errorDetail({ token: "sensitive input" })).toBe(errorDetail(null));
  expect(errorDetail("Error: ")).toBe(errorDetail(null));
});
test("recovery hints are specific and avoid duplicate directions", () => {
  expect(recoveryHint("Clipboard blocked")).toBe("Check clipboard access and try again.");
  expect(recoveryHint("ENOSPC")).toBe("Free some disk space, then try again.");
  expect(recoveryHint("Network timeout").includes("connection")).toBe(true);
  expect(recoveryHint("Access denied").includes("permissions")).toBe(true);
  expect(recoveryHint("Refresh failed. Reopen Settings.")).toBe("");
  expect(recoveryHint("Unknown status").includes("before trying again")).toBe(true);
});

test("a locked database says what to close", () => {
  expect(recoveryHint("database is locked: Error code 5")).toBe("Another program is using Orbit’s database. Close it, then try again.");
});
