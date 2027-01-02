<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="Orbit logo" />

# Orbit

**Run a fleet of coding agents in parallel, and ship what they build.**

Orbit is a desktop app for developers who work with Claude Code and Codex all day.<br/>
Every task gets its own git worktree, branch and agent. You get one inbox for all of them, and a straight line from diff to merged PR.

[![Latest release](https://img.shields.io/github/v/release/SGranquist13/orbit?label=release)](https://github.com/SGranquist13/orbit/releases/latest)
[![CI](https://github.com/SGranquist13/orbit/actions/workflows/ci.yml/badge.svg)](https://github.com/SGranquist13/orbit/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-blue)](#requirements)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[**Download**](https://github.com/SGranquist13/orbit/releases/latest) · [Quick start](#quick-start) · [Features](#features) · [FAQ](#faq) · [Changelog](CHANGELOG.md)

<!-- release:start (written by `bun run release`) -->
**New in [v0.6.0](https://github.com/SGranquist13/orbit/releases/tag/v0.6.0):** The Ship panel shows who is reviewing a pull request and who approved it.
<!-- release:end -->

<br/>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/dashboard-light.png" />
  <img src="docs/screenshot.png" alt="Tasks page showing two tasks that ask to run a command, two that failed, and a working task with its progress, its two chats and the task it holds up" width="1080" />
</picture>

*Shown with example projects. [Dark dashboard](docs/screenshot.png) · [Light dashboard](docs/dashboard-light.png) · [New chat](docs/new-chat-light.png) · [Workspace](docs/chat.png)*

</div>

## Why Orbit

Coding agents are good enough to work in parallel, but a terminal per agent doesn't scale. You lose track of which one is waiting on you, they trample each other's files, and every finished task still needs the same commit, push, PR, CI and merge routine.

- **Separate worktrees.** Each task has its own branch and working directory. You can compare two approaches while your checkout stays on the branch you're using.
- **Every task on one page.** See what each one is for, what its agents are doing now, and which task holds up another.
- **One queue.** The Inbox puts agents that stopped for an answer first and finished work to review second.
- **A path to a pull request.** Review the diff, run project checks, push a branch and follow CI from the Ship panel.

## How it works

1. **Start a task** from a prompt, a GitHub issue or a routine. Orbit uses your existing Claude Code or Codex CLI login.
2. **Keep track** in Tasks (`Alt+4`): what needs you, what is working, what is blocked and by what, and what is ready to review.
3. **Open a workspace** to read the conversation, inspect changes or steer the agent. Review (`Alt+6`) brings local changes and pull requests into one queue.
4. **Open Ship** to check the branch, create a draft pull request and follow checks, comments and merge status.

## Quick start

1. **Install the prerequisites:** [Claude Code](https://claude.com/claude-code) and/or the [Codex CLI](https://github.com/openai/codex), logged in, plus `git`. For the GitHub features, also install the [GitHub CLI](https://cli.github.com) (`gh auth login`).
2. **Download** the Windows installer from [Releases](https://github.com/SGranquist13/orbit/releases/latest). Check its origin before running it. Unsigned builds may trigger a Windows warning.
3. **Add a repository** from the sidebar. Press **Ctrl+N**, choose a project and agent, enter a task and press **Ctrl+Enter**.
4. **Open Inbox** with **Alt+1** to see which tasks need attention.

### First launch

On a new installation, choose **Ask before risky actions**, **Accept edits** or **Full access** before starting an agent. Orbit checks for Git and the agent tools. Existing installations keep their access settings. Check the access label under the message box before sending a task.

To explore with sample data first, run the [UI mock](#build-from-source). It needs no provider login.

## Features

### New chat and navigation (preview)

- **New chat** (`Ctrl+N`) starts with a project, agent and prompt. Open **Options** to choose a model, split a task, start from an issue, use a role or template, or set a goal or delayed start. Leave the prompt empty to create an idle workspace.
- Switch between **Recents** and **Projects** to browse your chats. Right-click a workspace to **pin** it above Recents. Open **Search** for commands and workspaces, or type `?` there to search conversations.
- **Tasks** (`Alt+4`) lists every task with its goal, its state and what its agents are doing. A task can hold several chats. It says what a task waits for, warns about merge conflicts before they happen, and sums up what happened since you were last there. Use the arrow keys to move between tasks.
- **A limit on waiting work.** When five tasks wait for you, Orbit stops starting backlog tasks, routines and new split parts until you catch up. Change the number in Settings > Inbox.
- **Inbox → Library** finds finished and archived workspaces. **Plugins** beside Settings brings skills, installed packs and MCP servers together.

![New chat in Paper with the new Orbit mark, a prompt, project and agent choices, Options and Create](docs/new-chat-light.png)

### Fleet of workspaces
- One **git worktree + branch per task**. Claude Code and Codex run side by side, with streaming chat, tool-call groups, interrupt, and resume after restart.
- **Images and files in chat:** paste, drop or attach them. Images go to Claude and Codex natively; files as paths the agent reads itself.
- Model lists come straight from the agent CLIs, plus any custom model id.
- **Profiles:** Builder, Debugger, Planner, Reviewer, Shipper, Ticket writer. Read-only roles are **enforced**, not just prompted.
- **Attach folders** (read-only or editable) and discover related projects (package.json, Cargo.toml, pyproject, go.mod), so agents can work across repos.
- **Context meter** per session, with Compact and New session; per-turn tokens and cost, and a usage report.

The message box puts attachments, goals, scheduling and skills under **+**. Use **Agent** to choose a role or open access settings. Change the model between turns, type `/` for skills or `#` for templates.

![A workspace with the chat, a paused goal, branch changes and a failing check in Ship](docs/chat.png)

### Attention inbox
- **Answer**, then **Review**: agents that stopped for you come first, the longest wait on top, then finished work. Chats of one task stay together.
- A question waits until you answer or dismiss it, also after you have read it.
- **Suggested replies**, from rules or a cheap AI pass, sent with a number key. Inline reply, dismiss, snooze, `j`/`k` navigation.

### Code view
- A built-in editor (CodeMirror 6): explorer, tabs, quick open, find and replace, project search, terminal, git gutter and side-by-side diffs.
- **Watch mode** follows the agent as it edits: change flashes, gutter marks and a per-turn activity timeline. Edits stream in as the agent writes them.
- Select some lines and **ask the agent about them** (Ctrl+I).

### Agent Toolbox (preview)
- **Plan, approve, then build.** Describe a task, read and edit the plan, and nothing changes until you press **Implement plan**. The run works in its own worktree, runs your tests and has read-only reviewers check the diff, within the limits you set.
- **Your way of working, saved.** Toolboxes hold guidance, commands, review lanes and limits. Start from a template, save a copy, or import and export YAML.
- **You decide the last step:** draft PR, local commit, fix what is left, or a follow-up. `/toolbox plan`, `implement` and `stop` work from any project chat. See [the guide](docs/agent-toolbox.md).

### Review (preview)
- **One queue** (`Alt+6`) for what your agents changed and the pull requests waiting on you. Open any PR by link or number.
- **Review an agent's work before it ships:** comment on any line, a range or a removed line, and send every note to the agent as one message.
- **Review GitHub PRs without the browser:** comment on either side, suggest changes, reply, resolve, mark files viewed, then Comment, Approve or Request changes. Your pending review is saved on GitHub as you write it.
- Unified or split diffs, hidden whitespace, only what changed since your last review, image and Markdown previews, and *Open in Code* at the line you're reading.

### Voice (preview)
- **Dictate** into any chat with the mic button, or hold `Ctrl+Shift+Space` to talk.
- **Hands-free:** talk, pause, and it sends. Replies are read aloud as the agent writes them, and talking over it stops it.
- A **natural voice** (Kokoro) reads replies aloud. Speech recognition (Whisper) and speech both run on your computer; a one-time setup downloads them.

### Ship to GitHub
- **Ship panel:** commit, push, draft PR, live checks, *Fix checks*, *Address comments*, *Ready for review*, *Merge* (squash, merge commit or rebase, as set in Settings).
- **Trunk-friendly git:** save-point commits after each turn (with *Undo last turn*), squashed before shipping, plus a ship gate that runs your project's check command first. Merged workspaces archive themselves.
- **Issues:** browse a repo's issues, start or plan a workspace from one (`Closes #n` included), and turn rough notes into a well-formed ticket.
- **Preflight:** before shipping, checks boundary changes against their consumers in this repo and attached folders.

### Skills
- Install **skill packs** from any git URL; they use the standard Claude plugin layout. `/` autocomplete, pinned skills, palette entries.
- Bundled **shipkit** pack: `ship`, `preflight`, `fix-ci`, `address-comments`, `rebase`, `write-ticket`, `start-issue`.
- Codex can run the same packs too: Orbit inlines the skill for it.

### Routines and Simplify
- **Routines:** scheduled agent runs ("every Monday at 9", "weekdays at 17:00", or cron). Runs that find nothing to do archive themselves quietly.
- **Simplify:** a read-only pass finds cleanups in your diff and applies the low-risk ones one at a time. Each lands in its own commit, and any that breaks your checks is reverted.

### Made for the keyboard
VS Code keybindings throughout, including the editor and `Ctrl+K` chords.

| Shortcut | Action | Shortcut | Action |
|---|---|---|---|
| `Ctrl+Shift+P` / `F1` | Command palette | `Ctrl+Shift+G` | Ship panel |
| `Ctrl+N` | New chat | `Ctrl+1…9` | Go to chat |
| `Alt+1` | Inbox | `Alt+2` | Code view |
| `Alt+3` | Routines | `Alt+5` | Issues |
| `Alt+4` | Tasks | `Alt+7` | Memory |
| `Ctrl+P` | Quick open file | `Alt+9` | Agent Toolbox |
| `Ctrl+K Ctrl+F` | Search transcripts | `Ctrl+,` | Settings |
| `Alt+←` | Back | `Alt+→` | Forward |
| `Ctrl+B` | Toggle sidebar | `Ctrl+K Z` | Focus mode |
| `Ctrl+K Ctrl+T` | Dark / light theme | `Esc` | Stop the running turn |
| `Ctrl+Shift+Space` | Dictate (hold to talk) | `Alt+6` | Review |

Every action is also in the command palette. Rebind any shortcut in Settings (`Ctrl+,`) > Keyboard shortcuts, where you can also adjust almost every other behaviour.

## Requirements

| To run Orbit | To build from source (additionally) |
|---|---|
| Windows 10 or 11 with WebView2 (built into current Windows) | [Bun](https://bun.sh) |
| Claude Code and/or Codex CLI, logged in | Rust (stable, MSVC target) |
| `git` | Visual Studio C++ build tools (Desktop development with C++, x64); VS 2022 is the tested version |
| GitHub CLI `gh`, logged in (Ship panel and Issues) | CMake and LLVM (`winget install Kitware.CMake LLVM.LLVM`), for on-device speech recognition |

macOS and Linux aren't supported yet. Tauri runs there, but Orbit hasn't been tested on them.

## Build from source

```bash
bun install
bun run app          # run the desktop app (dev mode)
bun run app:build    # build the Windows installer (NSIS)
bun run dev          # UI-only mock mode at http://localhost:1420: no agents, repos or accounts needed
```

With the UI mock running, open [the busy dashboard](http://localhost:1420/?dashboard=busy). Replace `busy` with `empty`, `single` or `long` to try the other examples. These examples are confined to the development mock.

`scripts/cargo.cmd` and `scripts/tauri.cmd` put the MSVC toolchain on PATH. They use `cl.exe` if it's already there; otherwise the `vcvars64.bat` named by `VCVARS`; otherwise they find Visual Studio with `vswhere`, preferring VS 2022.

## Privacy and security

- **Agent permissions.** A worktree separates Git changes. Full access lets a process run commands and change files outside the worktree. Review **Settings → Agents** and use a read-only role for inspection. Approval rules apply to actions forwarded by the CLI.
- **Storage.** Orbit normally keeps worktrees, messages and settings in `~/.orbit`. The development build uses Windows DPAPI for selected credentials and keeps up to three database snapshots during upgrades. Transcripts, attachments and generated configuration can still contain sensitive information.
- **Network activity.** Agent CLIs use your provider accounts. Git, GitHub, model servers, integrations, remote targets, voice model downloads and paired devices can send or receive data. Speech processing runs locally. Optional transcript cleanup uses the configured model.
- **Third-party code.** Inspect skill packs, project scripts and MCP servers before enabling them. See [the trust model and data handling guide](docs/security.md) and [private vulnerability reporting](SECURITY.md).

## FAQ

**Do I need API keys?** No. Orbit drives the Claude Code and Codex CLIs you already use, with their existing logins and subscriptions.

**Does it replace my editor?** It doesn't have to. The Code view is good for watching agents and quick edits, and every workspace is a normal folder on disk you can open in your own editor.

**Can agents change files outside their worktree?** Yes, depending on the permissions you grant. Check the access setting and any attached folders before you start.

**What does it cost?** Orbit is free and MIT-licensed. Agent usage is billed by Anthropic or OpenAI through your own accounts. The context meter and usage report show what each session spent.

**Can I use local models?** Utility tasks (suggestions, commit messages, PR drafts, summaries) can run on Ollama or any OpenAI-compatible server (Settings → Models). Running whole agent sessions on local models is experimental.

**How do I tell which features have been verified?** [FEATURES.md](FEATURES.md) distinguishes released features from previews that are still being tested. Browser screenshots use simulated projects and agents.

## Roadmap

Next up:
- Switch the agent provider of an existing workspace
- Your own Claude plugins and repo-local skills in `/` autocomplete
- Shipping linked PRs across repositories
- Signed installer, and macOS and Linux builds

The roadmap is in [FEATURES.md](FEATURES.md); ideas and design notes live in [PLANNING.md](PLANNING.md). The companion iPhone app (pair, follow and steer the fleet from your phone) is built but not publicly released yet.

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, mock mode and the checks to run. [AGENTS.md](AGENTS.md) is the project brief, with [architecture notes](docs/architecture.md); it's written for both humans and coding agents.

## License

[MIT](LICENSE) © SGranquist13. The Orbit name and black-hole artwork (`src/assets/orbit.png` and the app icons) are by SGranquist13. Bundled fonts and dependency licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
