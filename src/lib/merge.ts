import type { MergeMethod } from "./ipc";

/** The merge button's words for the method in Settings > Git, which `merge_pr` uses. */
export function mergeLabel(method: MergeMethod | undefined): string {
  return method === "squash" ? "Squash & merge" : method === "rebase" ? "Rebase & merge" : method === "merge" ? "Merge commit" : "Merge";
}

export function mergeQuestion(method: MergeMethod | undefined, number: number): string {
  const verb = method === "squash" ? "Squash-merge" : method === "rebase" ? "Rebase-merge" : "Merge";
  return `${verb} #${number} into the base branch${method === "merge" ? " with a merge commit" : ""}?`;
}
