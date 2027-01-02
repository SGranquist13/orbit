# Features & roadmap

What Orbit does today and where it's heading. For how features were designed, and ideas still being explored, see [PLANNING.md](PLANNING.md).

**Status**
- ✅ **Available**: shipped and verified end to end in the real app.
- 🧪 **Preview**: built and usable, still being validated before it's marked available.
- 🗺️ **Planned**: on the roadmap.
- 💭 **Exploring**: an idea we're considering.

## Roadmap

**Next**
- Linked pull requests across repositories (ship an attached project's changes alongside the main PR)
- Your installed Claude plugins in `/` autocomplete and as pinnable chips
- Archived workspaces mirrored to the phone app
- Public release of the iPhone companion app

**Later**
- Change the agent provider of an existing workspace
- Repo-local `.claude/skills` and `.claude/commands` in autocomplete
- Setup options (attach folders) in New chat

**Exploring**
- macOS and Linux builds

## Fleet & workspaces

| Feature | Status | Notes |
|---|---|---|
| **Tasks** (Alt+4): every task with its goal, state, what each agent is doing and its pull requests | 🧪 | Filter by project, start queued tasks, review or ship finished ones. Replaces Mission control and Board. |
| Tasks with several chats | 🧪 | Add a chat to a task, combine two tasks or separate them again. Parts of a split and attempts share one task. |
| What blocks what: a task says what it waits for or will conflict with, and how many tasks it holds up | 🧪 | Mark a task as waiting for another from its menu. Conflicts use `git merge-tree` and say which to merge first. |
| "Since you were last here" on each task | 🧪 | Finished and failed turns, and pull requests opened or merged |
| Limit on waiting tasks: Orbit stops starting backlog tasks, routines and split parts while too many tasks wait for you | 🧪 | Five by default, or no limit; Settings > Inbox. Never holds a chat you start. |
| One git worktree + branch per task | ✅ | Agents never touch your main checkout |
| **New chat** | 🧪 | Ctrl+N, then choose a project and agent. Open Options for the model, Split into parts and Start from issue. Ctrl+Enter submits. |
| First project setup | 🧪 | A welcome and short tour, then one page to check Git and the agent CLIs, choose an access level and open a folder or a sample project. Replay it from Settings > About or Search. Existing users retain their settings. |
| Project trust: a newly added repository runs nothing until you trust it | ✅ | Asked when adding; New chat and Settings > Project setup change it. Existing projects stay trusted. |
| Create a workspace without a task | 🧪 | Empty prompt = **Create** (idle worktree, composer focused); optional name |
| Open a workspace in VS Code, Cursor, Zed, Windsurf or JetBrains | 🧪 | Header button and palette; pick the editor in Settings > Editor |
| Per-repo setup and run scripts; `.env` and other ignored files are copied into new worktrees | 🧪 | Settings > Git > Worktree setup. The first message waits for setup; Run / Stop dev server in the chat menu |
| Many workspaces running in parallel, Claude and Codex side by side | ✅ | |
| Best of N: run one prompt as 2-4 attempts (different agents or models) and keep the best | 🧪 | Compare view with checks, diff size, cost and time per attempt; keep one, the rest are archived |
| **Agent Toolbox**: plan a task, approve the plan, then implement, test and review it in its own worktree within the limits you set | 🧪 | Sidebar, palette or `/toolbox` in a chat. Built-in templates, a stage editor and YAML import and export. Nothing changes before you approve. |
| Sidebar with Needs you, Working, Recent and Projects | 🧪 | Pinned chats lead their group. Right-click a workspace to pin it. Ctrl+B collapses the sidebar. |
| Inbox → Library | 🧪 | Search finished and archived work by project, name, branch or agent and restore archived workspaces. |
| Rename a workspace; right-click menu (rename, reveal in Explorer, archive) | 🧪 | |
| Unread marker when a background workspace finishes | ✅ | |
| OS notification when an agent finishes or fails | 🧪 | Only when the window is unfocused (configurable) |
| Search for commands, workspaces, skills and transcript matches | 🧪 | Ctrl+Shift+P or F1 opens Search. Prefix the query with `?` for conversations. |
| Ctrl+1–9 to jump to a workspace | ✅ | |
| Archive a workspace (removes the worktree, keeps the branch) and restore it later | ✅ | Restore recreates the worktree if needed |
| Add a repository with the folder picker | ✅ | |
| **Inbox** (Alt+1): one queue, with agents that stopped for an answer first and finished work to review second | ✅ | A question stays until you answer or dismiss it |
| Inbox suggestions: instant rule-based ones plus AI suggestions, sent with one click or a number key | ✅ | |
| Inbox that works like mail: open a chat beside the list and reply in its thread, dismiss (returns on new activity), snooze, j/k navigation | 🧪 | |
| Inbox "All" tab: every workspace and what it's doing | 🧪 | |
| Signed in-app updates | 🧪 | Off by default; Settings > About. Needs a build made with an update signing key. Nothing installs without your confirmation. |
| Clean up worktrees of merged branches (Settings > Data, with a dry run) | ✅ | |
| Bulk actions: Ctrl-click several workspaces (Tasks or sidebar) to message, sync, ship, archive or dismiss them at once | 🧪 | Progress and per-workspace failures shown |
| Task templates with blanks (`{{what}}`), from New chat → Options or `#` in the chat box | 🧪 | Settings > Templates; four starters included |
| Backlog per repo, started by Orbit when the fleet is idle and both plans have headroom | 🧪 | Off by default; Routines view > Backlog |
| Start a workspace after another one merges or finishes | 🧪 | New chat → Options → Start after |
| Live preview of the worktree's app beside the chat, with a screenshot after each turn | 🧪 | Ctrl+K P; needs a run script (Settings > Repos) |
| Search all chats, including archived ones | 🧪 | `?` in the palette or Ctrl+K Ctrl+F |
| Paste a stack trace or screenshot to start a Debugger, with the repo guessed | 🧪 | Palette "Debug from clipboard" |

## Agents & chat

| Feature | Status | Notes |
|---|---|---|
| Claude Code and Codex, streamed live (text, thinking, tool calls) | ✅ | Tool calls fold into expandable groups |
| Follow-ups, interrupt (Esc), resume after restart | ✅ | |
| **Images and file attachments**: paste, drop or attach images and files; images go to the agent natively, files as paths it reads with its own tools | ✅ | Thumbnails, file chips and a lightbox in the chat |
| **Voice**: dictate into the chat (mic button or hold Ctrl+Shift+Space), a hands-free mode that listens, sends and reads replies back as the agent writes them (talk over it to interrupt), a natural read-aloud voice, and an optional tidy-up into a clean prompt | 🧪 | Speech recognition (Whisper) and the natural voice (Kokoro) run on your computer; a one-time setup downloads both. Windows voices are the fallback |
| Antigravity and Grok Build through their own CLIs: chats, goals, attempts, routines | | Turn them on and set their access in Settings > Agents. Grok Build is off by default. Plan first, read-only roles, Toolbox and splitting stay with Claude and Codex |
| Images from the agent (a screenshot it reads, Codex image view / generation, markdown images) shown in the chat | 🧪 | |
| **Agent plan**: the agent's own todo list at the end of the chat with live progress (Claude TodoWrite, Codex plan updates), and a progress count in the sidebar | 🧪 | |
| Steer Codex mid-turn; Claude queues messages sent mid-turn | ✅ | |
| Choose a different model or effort for the next turn | 🧪 | Use the model chip in the prompt box when the agent is idle; "Other model…" takes an exact ID |
| Prompt box | 🧪 | Model and role above the box, session settings and history beside them. **+** holds attachments, scheduling, pair mode and pinned skills; Goal and Skills sit next to it |
| **How much to show**: just the answers, steps, or everything including thinking summaries and command output (Ctrl+O or the chat menu) | 🧪 | Thinking appears only when the agent sends a summary; not verified against the live APIs |
| **Plan first**: one message runs read-only, so the agent plans and edits no files. With Codex, MCP servers from your own Codex settings still load and are not limited | 🧪 | The lightbulb in the prompt box |
| Improve a draft with the utility model, with Undo | 🧪 | The wand. Choose its model, or turn it off, under Settings > Models |
| Grey completion from your earlier prompts in the project and your templates | 🧪 | Tab or Right accepts it. No model is called |
| Model lists from the agent CLIs | 🧪 | Claude Code and Codex catalogs with versions and effort levels, custom model ids; refresh in Settings > Agents or the palette |
| Workspace context in the agent's system prompt (branch, base, linked issue) | ✅ | |
| **Memory**: personal and per-repository notes that every Claude and Codex agent reads; after a substantial turn Orbit suggests new notes for you to approve | 🧪 | Plain Markdown you can edit; suggestions can be off, approved by you, or saved automatically |
| **Hand-off brief** on New session: the next session starts with the goal, decisions, what's done, files touched and what's left | 🧪 | Works for Claude and Codex; shown collapsed in the chat. The inbox suggests a fresh session when context is almost full (Settings > General) |
| **Profiles**: Builder, Debugger, Planner, Reviewer, Shipper, Ticket writer | ✅ | Switch mid-session; the agent is told its new role |
| Optional roles | 🧪 | Choose **+ Add role** under New chat → Options. Set a default under Settings → General or change roles through the role chip above the prompt box. |
| Read-only profiles enforced by the agent's sandbox and tool allowlist, not just by the prompt | ✅ | |
| "Build this plan" from the inbox when a Planner finishes | 🧪 | |
| Agents and the commands they start stop with Orbit, even after a crash | ✅ | |
| Context-window meter, per-turn tokens and cost, Usage report | ✅ | Codex shows tokens (plan billing) |
| Claude and Codex plan limits (5-hour and weekly) in Settings > Usage, with a quiet warning in the composer near the limit | 🧪 | |
| Compact context / New session | ✅ | |
| Safe launch from inside another Claude Code session (host environment scrubbed) | ✅ | |
| Test-first goals: the agent writes a failing test, Orbit checks it failed, then the agent implements until it passes | 🧪 | "Test first" on a goal; test file patterns in Settings > Git |
| **Pair mode**: a cheap model reads the agent's edits and leaves short warnings in the Code view margin and the chat | 🧪 | Open **+** in the composer |
| **Approvals inbox** | ✅ | Configure rules under Settings → Agents. When the CLI forwards a matching action, review it from Inbox or Tasks. |
| Limited access for Slack and automatic review comment tasks | 🧪 | Settings → Agents → Use normal access for automation can lift this limit. |
| Remote workspaces on an SSH host or in a Docker container: chat, changes and Ship | 🧪 | Settings > Remote; Code view, terminal and preview stay local |

## Skills

| Feature | Status | Notes |
|---|---|---|
| Bundled **shipkit** pack: ship, preflight, fix-ci, address-comments, rebase, write-ticket, start-issue | ✅ | |
| `/` autocomplete across enabled packs | ✅ | Tab to complete |
| **Plugins** | 🧪 | Open Skills, MCP servers and Installed packs from one sidebar entry. |
| Pinned skills | 🧪 | Pinned skills appear first in `/` suggestions. Find skill chips under **+**. |
| Skills in the command palette | ✅ | |
| Claude runs pack skills natively; Orbit inlines them for Codex | ✅ | |
| Install any skill pack by git URL; enable, disable, update, remove | ✅ | |
| Per-workspace skill pack toggles | 🧪 | Turn off globally enabled packs for a workspace; skills and profiles follow the workspace selection |
| **MCP servers** added once for Claude and Codex | 🧪 | Settings > MCP servers: stdio or HTTP, test, import from Claude; per-workspace toggles apply to new sessions |
| **Attach folders** to a workspace so agents can read related projects | ✅ | Read-only by default |
| Make an attached project editable (its own worktree and branch) | ✅ | Shipping it as a linked PR is on the roadmap |
| Related-project discovery (package.json, Cargo.toml, pyproject, go.mod) with one-click attach | ✅ | |
| Per-repo "always attach" folders | ✅ | |
| Your installed Claude plugins work inside Claude workspaces | 🧪 | e.g. `/codex:review` |

## Shipping & GitHub

| Feature | Status | Notes |
|---|---|---|
| Ship panel (Ctrl+Shift+G): PR state, checks, review decision | ✅ | Opens only when you ask for it |
| One-click Ship: commit, push, draft PR | ✅ | |
| Fix checks, Address comments, Rebase, Push updates | ✅ | Fix checks also one click from the inbox |
| Ready for review and merge, gated on green checks | ✅ | Merge method and branch deletion in Settings > Git |
| Reviewers in the Ship panel: request someone, see who is waiting, approved or asked for changes | 🧪 | Merge stays off while GitHub needs an approval |
| Live PR status while checks run | 🧪 | |
| **AI review after Ship**: a read-only Claude pass over the PR diff; findings in the Ship panel and inbox, sent to the agent or posted to the PR | 🧪 | Settings > Git > Review; off by default |
| GitHub Issues panel (Alt+5): search, labels, Start or Plan from an issue | ✅ | Branch `<n>-slug`, `Closes #n` in the PR |
| New ticket: rough notes → a well-formed GitHub issue | ✅ | |
| `#n` in Workspace actions opens the linked issue | ✅ | |
| **Preflight**: checks boundary changes against consumers in this repo and attached projects (Safe / Risky / Breaking) | ✅ | |
| Auto-address new PR review comments: the agent fixes them, replies on each thread and resolves what it fixed | 🧪 | Off / Suggest / Auto per repo (Settings > Git); at most 5 automatic rounds per PR |
| Split a large change into a stack of small PRs; Orbit restacks as lower PRs merge | 🧪 | "Split into stack" in the Ship panel |
| Release helper for your repos: version bump, changelog from merged PRs, tag, optional push and GitHub release | 🧪 | Right-click a repo > Release |
| Linear: browse, start and plan Linear issues; Orbit comments with the PR link | 🧪 | Settings > Integrations |
| Slack: mention Orbit with a task and it starts a workspace and replies in the thread | 🧪 | Settings > Integrations (Socket Mode) |

## Routines, git flow & simplify

| Feature | Status | Notes |
|---|---|---|
| **Routines** (Alt+3): a message on a schedule (once, hourly, daily, weekdays, weekly, or cron), in a fresh or standing workspace | ✅ | Run now, history; runs while Orbit is open, missed runs catch up once; no-op runs tidy themselves away |
| Weekly Simplify routine (opens a `refactor/` draft PR) | 🧪 | |
| Save points after every turn with changes, squashed before Ship; Undo last turn | ✅ | |
| Rewind a workspace to any earlier turn, or branch a new workspace from it (hover a message of yours) | 🧪 | Preview |
| Per-repo check command, auto-detected or set by you | ✅ | Timeout and one-time dependency install |
| Checks after each agent turn, with optional automatic fix retries | 🧪 | Opt in under Settings > Git; reports results in the transcript |
| **Goal mode**: give a workspace an objective and acceptance checks; it keeps going until they pass, within a turn, token and time budget, and stops when stuck or when it needs you | 🧪 | **+** → Goal or New chat → Options → Run as goal; goal card with pause, resume, stop and +5 turns; typing in the workspace takes over |
| **Orchestrator**: one prompt becomes a plan of parts that run on Claude and Codex in parallel worktrees, each reviewed by the other agent and merged into a lead workspace | 🧪 | New chat → Options → Split into parts; edit agents and models before Start; parts move to the other agent when one hits its plan limit (Settings > Agents) |
| Ship gate: checks run before Ship (Off / Warn / Block) with "Ship anyway" | ✅ | |
| After merge: archive, remove the worktree, delete the branch | ✅ | Each step is a setting |
| Auto-sync idle workspaces onto the latest base; conflicts land in the inbox | 🧪 | Never while an agent is running |
| Overlap detection between live workspaces | 🧪 | |
| **Simplify** button: find simplifications, apply them one at a time; Orbit runs the checks and commits or reverts each | ✅ | |
| AI-written save-point messages and PR descriptions | 🧪 | Settings > Models |

## Local models

| Feature | Status | Notes |
|---|---|---|
| Point Orbit's small utility calls (suggestions, names, commit messages, summaries, PR drafts) at Ollama or any OpenAI-compatible server | 🧪 | Per task, with automatic fallback to Claude |
| Settings > Models: connection status, installed models, Test, per-task choice | 🧪 | |
| Workspace names from the first prompt | 🧪 | Off by default |
| Run an agent on a local model (experimental) | 🧪 | Best with larger, tool-capable models |

## Code view: built-in editor

| Feature | Status | Notes |
|---|---|---|
| **Code view** (Alt+2): explorer, tabs, CodeMirror editor themed for Void and Paper, quick open (Ctrl+P), find/replace, go to line | ✅ | Opens any repo, workspace or folder |
| Integrated terminal (several tabs) | ✅ | Ctrl+` |
| Project search with regex, case, whole word and globs | ✅ | Ctrl+Shift+F |
| Git gutter and side-by-side diff (vs HEAD / vs base) | ✅ | |
| **Watch mode**: follow the agent as it edits, with change flashes, gutter marks and a per-turn activity timeline | ✅ | Read-only while the agent runs |
| Live typing: see the agent's edits stream in as they are written | 🧪 | |
| "Watch an agent" picker on any folder | 🧪 | |
| Manual mode: edit by hand; agent changes never overwrite unsaved work silently | 🧪 | Reload · Keep mine · Compare |
| Comment on diff lines (the + in the gutter, Shift-click for a range) and send them all to the agent as one message | 🧪 | Review bar under the diff, count in the chat composer |
| Ask about a selection (Ctrl+I) | ✅ | Sends the lines + your question to the workspace's agent |
| Open in Code from the chat menu, Ship panel and palette | ✅ | |
| Settings > Editor: font size, tabs, word wrap, autosave, follow the agent, terminal shell | 🧪 | |
| Time travel: step through a workspace's turns and see each file as it was after that turn | 🧪 | "History" beside the file tabs opens a scrubber above the editor |

## Review

| Feature | Status | Notes |
|---|---|---|
| **Review view** (Alt+6) | 🧪 | One queue for local workspaces with changes and GitHub pull requests waiting on you. |
| Review a workspace's changes against its base (commits, uncommitted and new files), file by file with viewed marks | ✅ | |
| Comment on any line, a range (Shift-click) or a removed line, then send everything to the agent as one message | 🧪 | Shares drafts with the Code view's diff comments |
| Mark reviewed: see when the agent changes a workspace again | 🧪 | |
| Review GitHub PRs: open by link, `owner/repo#12` or `#12` | 🧪 | Uses your `gh` login |
| Inline comments on either side, multi-line ranges and suggested changes | 🧪 | Add to your review, or post a single comment at once |
| Reply to and resolve threads; outdated comments kept above the file | 🧪 | |
| Mark files viewed (synced with GitHub) | 🧪 | |
| Submit Comment, Approve or Request changes, with a summary | 🧪 | Warns when new commits arrive while you review |
| Conversation tab: description, reviews and comments, with a comment box | 🧪 | |
| Unified and split diffs, syntax highlighting, word-level changes, collapsed unchanged lines | 🧪 | Settings > Review |
| Hide whitespace changes | 🧪 | W, or Settings > Review |
| Changes since your last review, or one commit at a time | 🧪 | Picker above the file list |
| Image diffs (side by side, swipe, onion skin); rendered Markdown and SVG | 🧪 | |
| Pending review saved on GitHub as you write it | 🧪 | Also visible to you on github.com; submit or discard from Orbit |
| Open in Code at the line you're reading | 🧪 | O, or Ctrl-click a line number; checks a PR out first |
| Check a PR out into a workspace | 🧪 | Same-repo PRs push back to the PR branch |
| Request or re-request reviewers, mark ready, merge | 🧪 | Merge method and branch deletion default to Settings > GitHub |

## Local data and recovery

| Feature | Status | Notes |
|---|---|---|
| Protected settings | ✅ | Windows DPAPI protects selected integration tokens, pairing keys and MCP secrets. Protect transcripts and generated files separately. |
| Database upgrades | ✅ | Up to three snapshots are retained. See [local storage and deletion](docs/security.md). |
| Sign in to Claude Code or Codex: told before a Toolbox run starts, with a button that opens the CLI's own login | 🧪 | Also on a failed run or chat turn and in Settings. Orbit never sees your credentials. The window opens on Windows; elsewhere the command is shown. |
| Diagnostics | 🧪 | Copy diagnostics from Settings. Review the output before sharing it. |
| Report a problem | 🧪 | From Settings > About, the command palette or a screen that failed. Shows the whole report before you copy or save it; Orbit sends nothing. |

## Look & feel

| Feature | Status | Notes |
|---|---|---|
| Void (dark) and Paper (light) | 🧪 | Independently tuned surfaces, text and logo artwork. Ctrl+K Ctrl+T switches themes. |
| Greyscale interface; colour only carries meaning (running, done, error, diff, PR state) | ✅ | |
| Inter for the interface, JetBrains Mono for code, bundled offline | ✅ | |
| Focus layout: Ship panel on demand, wide chat column | ✅ | |
| Focus mode: hide everything but the chat | ✅ | Ctrl+K Z |
| **VS Code keybindings everywhere**, rebindable in Settings > Keyboard shortcuts (record keys and chords, conflicts, reset) | 🧪 | |
| Black-hole brand mark and animated New chat screen | 🧪 | The sidebar uses a small silhouette. Paper uses a vector orbit. The animated satellite respects reduced motion. |

## Phone companion

| Feature | Status | Notes |
|---|---|---|
| Encrypted bridge to the iPhone app: pair with a QR code, follow every workspace live, send and stop from your phone | 🧪 | The phone app isn't publicly released yet |
| Settings > Mobile: allow connections, pairing, paired phones | 🧪 | |
| Push notification when a turn finishes (name and status only) | 🧪 | |

## Platform

| Feature | Status | Notes |
|---|---|---|
| Windows 10/11 desktop app (Tauri 2) with installer | ✅ | Latest: v0.6.0 ([changelog](CHANGELOG.md)) |
| Content-security-policy in every build | ✅ | |
| Continuous integration (licence checks, typecheck, Rust tests and lints) | ✅ | |
| Tested with an end-to-end suite that drives the real app with real agents and real GitHub | ✅ | |
| Outcomes: merge rate, turns and cost per merged PR by agent, model and role | 🧪 | Settings > Usage > Outcomes |
| "Why did this run go wrong?" postmortem, with lessons saved to repo memory | 🧪 | Palette |
| Weekly digest in the inbox: what merged, what's stuck, where tokens went | 🧪 | Off by default |
| Share a run as one self-contained HTML file, with secrets and home paths redacted | 🧪 | Palette "Share chat as HTML" |
| Change record: who asked, the approved plan, what Orbit tested and reviewed, approval requests and what is still open, saved as Markdown or copied for a pull request | 🧪 | Chat menu or palette "Change record" |
| Orbit as a local MCP server: other Claude sessions can list workspaces and send messages | 🧪 | Off by default; localhost only, token-protected |
