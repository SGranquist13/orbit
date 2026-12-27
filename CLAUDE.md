@AGENTS.md

# Claude Code notes

The shared brief is AGENTS.md, imported above. Put anything every agent needs there; this file is only for what is specific to Claude Code.

- Use the `/release` skill whenever the maintainer asks to release, cut or ship a version.
- Run long suites as background commands and watch the log rather than waiting on them with a model.

## Working with Codex (second coding agent)

Claude orchestrates; Codex (through the Claude Code `codex` plugin) is a second pair of hands for fixes and features, on its own subscription, so it saves Claude usage.
- **Setup:** `npm install -g @openai/codex`, `codex login`, then `/codex:setup` in Claude Code (must report ready). The plugin needs `codex` on PATH; Orbit itself finds Codex elsewhere (see Known traps), so the app working does not mean the plugin will.
- **Hand off** with the `codex:codex-rescue` agent (or `/codex:rescue`): a self-contained brief naming files, the bug/feature, constraints from this file, and how to verify (`scripts\cargo.cmd test`, `bun run check:guards`, `bunx tsc --noEmit`). Ask for `--write` and always an explicit model:
  - `gpt-6.1-sol`, effort `medium`: default for fixes and features (`low` for small, fully specified fixes).
  - `gpt-6-luna`: mechanical edits only (renames, text, config).
  - `gpt-6-astra`: only for a genuinely hard bug. It is the default in `~/.codex/config.toml`, so leaving out `--model` silently uses it.
- **Codex cannot commit** (its sandbox can't write `.git/index.lock`): it leaves changes uncommitted; the orchestrator reviews the diff, commits it (no co-author trailers: commits carry only the maintainer's name), and runs the e2e.
- **Don't run Codex and another writer on the same files.** Use an isolated worktree for parallel work, and never junction `node_modules` from a worktree to the main checkout (force-removing that worktree deletes the real `node_modules`; repair with `bun install --force`).
- Good fits: well-specified bugs with a repro, Rust/TS fixes with unit tests, config/CI. Keep design calls, UI taste and e2e diagnosis with Claude.
