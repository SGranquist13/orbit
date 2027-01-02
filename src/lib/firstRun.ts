import type { AgentKind, EnvironmentInfo } from "./ipc";

const tools = [
  ["git", "Git", "Install Git from git-scm.com, then reopen Orbit."],
  ["claude", "Claude Code", "Install from claude.com/claude-code, then run claude to sign in."],
  ["codex", "Codex", "Run npm install -g @openai/codex, then codex login."],
  ["gh", "GitHub CLI", "For pull requests, install from cli.github.com and run gh auth login."],
] as const;

export function toolChecks(info: Pick<EnvironmentInfo, "git" | "gh" | "claude" | "codex">, preferred: AgentKind) {
  const rows = tools.map(([key, label, fix]) => ({
    key, label, fix, version: info[key].version, path: info[key].path,
  }));
  const agent = (preferred === "codex" ? ["codex", "claude"] as const : ["claude", "codex"] as const).find((a) => info[a].version) ?? null;
  return { rows, agent, canAdd: !!info.git.version };
}
