// Project trust: the wording shared by the views and the mock, mirroring src-tauri/src/trust.rs.
import type { Repo, Workspace } from "./ipc";

export const TRUST_EXPLANATION =
  "Trusting lets agents, checks and scripts from this project run on this PC. Only trust code whose source you know.";

export const UNTRUSTED_NOTE = "This project isn’t trusted, so its agents, checks and scripts can’t run.";

export const blockedMessage = (what: string, repo: Pick<Repo, "name">) =>
  `Blocked ${what}: the project "${repo.name}" is not trusted. You can trust it from New chat or Settings.`;

/** Commands the backend refuses for an untrusted project, with what each one does. */
const GATED: Record<string, string> = {
  create_workspace: "creating a workspace",
  start_issue: "creating a workspace",
  start_linear_issue: "creating a workspace",
  branch_from_turn: "creating a workspace",
  pr_review_checkout: "creating a workspace",
  backlog_start_now: "creating a workspace",
  run_routine_now: "creating a workspace",
  orchestrate_plan: "creating a workspace",
  orchestrate_start: "starting the split",
  start_attempts: "starting attempts",
  send_message: "sending to the agent",
  run_skill: "sending to the agent",
  address_comments: "sending to the agent",
  send_findings_to_agent: "sending to the agent",
  compact_session: "compacting the session",
  goal_start: "sending to the agent",
  goal_resume: "sending to the agent",
  run_checks: "running checks",
  prepare_ship: "running checks",
  start_run: "running the project's run script",
  pty_open: "opening a terminal",
  simplify_find: "running Simplify",
  simplify_apply: "running Simplify",
  run_review: "reviewing with an agent",
  restore_workspace: "recreating the worktree",
};

export interface TrustLookup {
  repos: Repo[];
  workspaces: Pick<Workspace, "id" | "repoId" | "path">[];
  /** Repository of a record that only its own command names (backlog item, routine, goal, split). */
  owner?: (cmd: string, args: Record<string, unknown>) => string | undefined;
}

/** The refusal for `cmd`, or null when it may run. The mock applies it before every command. */
export function trustRefusal(cmd: string, args: Record<string, unknown>, lookup: TrustLookup): string | null {
  const what = GATED[cmd];
  if (!what) return null;
  const at = (path: unknown) => {
    if (typeof path !== "string") return undefined;
    const inside = (root: string) => path === root || path.startsWith(`${root.replace(/\/$/, "")}/`);
    return lookup.workspaces.find((w) => inside(w.path))?.repoId ?? lookup.repos.find((r) => inside(r.path))?.id;
  };
  const workspace = lookup.workspaces.find((w) => w.id === (args.workspaceId ?? args.id));
  const repoId = lookup.owner?.(cmd, args) ?? (args.repoId as string | undefined) ?? workspace?.repoId ?? at(args.cwd);
  const repo = lookup.repos.find((r) => r.id === repoId);
  return repo && !repo.trusted ? blockedMessage(what, repo) : null;
}
