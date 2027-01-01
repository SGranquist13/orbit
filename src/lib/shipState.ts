/** What the Ship panel says about a pull request, and the one thing to do next. */
import type { PrStatus } from "./ipc";

export type ShipStep = "rebase" | "fix" | "ready" | "comments" | "review" | "merge";

/** GitHub refuses the merge until the review its rules ask for is in. */
const needsReview = (pr: PrStatus) => pr.reviewDecision === "REVIEW_REQUIRED";

export function canMerge(pr: PrStatus | null | undefined): boolean {
  return !!pr && pr.state === "OPEN" && !pr.isDraft && pr.mergeable !== "CONFLICTING"
    && pr.checks.failed === 0 && pr.checks.pending === 0 && !needsReview(pr);
}

/** Most blocking first. Nothing to press while checks run or someone is reviewing. */
export function shipStep(pr: PrStatus): { headline: string; next: ShipStep | null } {
  const { failed, pending } = pr.checks;
  const waiting = pr.reviewers.some((r) => r.state === "waiting");
  // GitHub gives no overall verdict where no rule asks for a review, so the people decide.
  const changes = pr.reviewDecision === "CHANGES_REQUESTED" || (pr.reviewDecision !== "APPROVED" && pr.reviewers.some((r) => r.state === "changes"));
  if (pr.state !== "OPEN") return { headline: pr.state === "MERGED" ? "Merged" : "Closed without merging", next: null };
  if (pr.mergeable === "CONFLICTING") return { headline: "Conflicts with the base branch", next: "rebase" };
  if (failed > 0) return { headline: failed === 1 ? "One check fails" : `${failed} checks fail`, next: "fix" };
  if (pending > 0) return { headline: "Checks are running", next: pr.isDraft ? "ready" : changes ? "comments" : needsReview(pr) && !waiting ? "review" : null };
  if (pr.isDraft) return { headline: "Still a draft", next: "ready" };
  if (changes) return { headline: "Changes requested", next: "comments" };
  if (waiting && pr.reviewDecision !== "APPROVED") return { headline: "Waiting for review", next: null };
  if (needsReview(pr)) return { headline: "Needs a review", next: "review" };
  return { headline: "Ready to merge", next: "merge" };
}

/** `https://github.com/acme/relay/pull/12` -> `acme/relay`. */
export const prRepo = (url: string) => /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1] ?? null;
