import { describe, expect, test } from "bun:test";
import { blockedMessage, trustRefusal, type TrustLookup } from "./trust";

const repo = (id: string, trusted: boolean) => ({ id, name: id, path: `C:/code/${id}`, baseBranch: "main", trusted });
const lookup: TrustLookup = {
  repos: [repo("ok", true), repo("new", false)],
  workspaces: [
    { id: "w1", repoId: "ok", path: "C:/work/one" },
    { id: "w2", repoId: "new", path: "C:/work/two" },
  ],
};

describe("trustRefusal", () => {
  test("refuses running code from an untrusted project", () => {
    expect(trustRefusal("create_workspace", { repoId: "new" }, lookup)).toBe(blockedMessage("creating a workspace", { name: "new" }));
    expect(trustRefusal("send_message", { id: "w2" }, lookup)).toContain("not trusted");
    expect(trustRefusal("run_checks", { workspaceId: "w2" }, lookup)).toContain("running checks");
    expect(trustRefusal("pty_open", { cwd: "C:/work/two/src" }, lookup)).toContain("opening a terminal");
    expect(trustRefusal("pty_open", { cwd: "C:/code/new" }, lookup)).toContain("opening a terminal");
  });

  test("allows trusted projects, reading, and folders of no project", () => {
    expect(trustRefusal("send_message", { id: "w1" }, lookup)).toBeNull();
    expect(trustRefusal("code_read_file", { root: "C:/work/two" }, lookup)).toBeNull();
    expect(trustRefusal("pty_open", { cwd: "C:/work/two-other" }, lookup)).toBeNull();
  });
});
