import { expect, test } from "bun:test";
import { reviewApi, type FileChange, type LocalReview, type Workspace } from "../lib/ipc";
import { useApp } from "./app";
import { usePrReview } from "./prReview";

const files = (stamp: string): FileChange[] => [{ path: "a.ts", additions: 1, deletions: 1, untracked: false, stamp }];
const review = (stamp: string): LocalReview => ({ workspaceId: "w", root: "/w", baseSha: "b", headSha: "h", dirty: true, files: files(stamp) });

test("a file rewritten under an open review is never marked reviewed or viewed", async () => {
  const real = reviewApi.local;
  let disk = "1";
  reviewApi.local = async () => review(disk);
  try {
    await usePrReview.getState().open({ kind: "local", workspaceId: "w" });
    usePrReview.getState().setViewed("a.ts", true);
    expect(await usePrReview.getState().checkFresh()).toBe(true);

    disk = "2";
    await usePrReview.getState().markReviewed();
    expect(usePrReview.getState().stale).toBe(true);
    expect(usePrReview.getState().reviewed.w).toBe(undefined);

    // Going back does not clear it: a file may have been read in between.
    disk = "1";
    expect(await usePrReview.getState().checkFresh()).toBe(false);

    disk = "2";
    await usePrReview.getState().reload();
    expect(usePrReview.getState().stale).toBe(false);
    expect(usePrReview.getState().opened?.files[0].viewed).toBe(false);
    await usePrReview.getState().markReviewed();
    expect(usePrReview.getState().reviewed.w).toBe("a.ts:1/1/2");
  } finally {
    reviewApi.local = real;
    usePrReview.getState().close();
  }
});

test("merging a PR with a local workspace passes it on and drops it once archived", async () => {
  const real = reviewApi.merge;
  const realWindow = globalThis.window;
  const workspaces = useApp.getState().workspaces;
  let passed: string | null | undefined;
  const { reload, loadQueue } = usePrReview.getState();
  usePrReview.setState({ reload: async () => {}, loadQueue: async () => {} });
  reviewApi.merge = async (_repo, _number, _method, _delete, workspaceId) => { passed = workspaceId; return { archived: true }; };
  globalThis.window = { confirm: () => true } as unknown as Window & typeof globalThis;
  try {
    useApp.setState({ workspaces: [{ id: "w9" } as Workspace] });
    usePrReview.setState({ opened: { pr: { repo: "a/b", number: 1, baseRef: "main", workspaceId: "w9" } } as never });
    expect(await usePrReview.getState().merge("squash", false)).toBe(true);
    expect(passed).toBe("w9");
    expect(useApp.getState().workspaces).toEqual([]);
  } finally {
    reviewApi.merge = real;
    globalThis.window = realWindow;
    useApp.setState({ workspaces });
    usePrReview.setState({ opened: null, reload, loadQueue });
  }
});
