// Ordered metadata for every scenario. Dependencies must precede their consumers.
export const githubSteps = {
  "ship-opens-draft-pr": {"tags": ["ship"], "needs": []},
  "checks-pass-in-panel": {"tags": ["ship"], "needs": ["ship-opens-draft-pr"]},
  "review-on-ship": {"tags": ["review"], "needs": ["ship-opens-draft-pr"]},
  "ready-and-merge": {"tags": ["ship"], "needs": ["checks-pass-in-panel"]},
  "fix-ci-from-inbox": {"tags": ["inbox"], "needs": []},
  "write-ticket": {"tags": ["intake"], "needs": ["fix-ci-from-inbox"]},
  "issues-start-and-plan": {"tags": ["intake"], "needs": []},
  "new-ticket-dialog": {"tags": ["intake"], "needs": []},
  "issue-chip": {"tags": ["intake"], "needs": []},
  "address-comments": {"tags": ["ship", "review"], "needs": []},
  "auto-address-comments": {"tags": ["ship", "review"], "needs": []},
  "preflight-flags-consumer": {"tags": ["ship"], "needs": []},
  "review-pr": {"tags": ["review"], "needs": []},
  "stacked-branches": {"tags": ["git", "ship"], "needs": []},
};
