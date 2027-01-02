# Changelog

## Unreleased

Tasks shows what every piece of work is for, what its agents are doing, what blocks it and what waits for you, and Antigravity and Grok Build run beside Claude and Codex.

- Tasks (Alt+4) replaces Mission control and Board. Each task shows its goal in your words, one state, what its agents are doing now and its pull requests. Queued work starts with a button instead of dragging.
- A task can hold several chats. Add a chat to a task, combine two tasks or separate them. Existing chats each become a task; the parts of a split and the attempts at one prompt share one.
- The Inbox is one queue: agents that stopped for an answer first, finished work to review second. A question waits until you answer or dismiss it, and a polite offer at the end of finished work no longer counts as one.
- A blocked task says what it waits for, and the task behind it says what it holds up. Tasks warns which two will conflict, in how many files and which to merge first. You can mark a task as waiting for another. This replaces the conflict list under Inbox > All chats.
- Each task sums up what happened since you last opened it.
- When five tasks wait for you, Orbit stops starting backlog tasks, routines and new split parts, and says why. Chats you start are never held. Change or switch off the limit in Settings > Inbox.
- Antigravity in New chat, attempts, goals, routines, templates and the backlog, once its CLI is installed and signed in. Pick it from the model menu.
- Grok Build works the same way. It is off until you turn it on in Settings > Agents, which also shows what SpaceXSI's terms say about competing products.
- Settings > Agents has a place for each of them: on or off, sign in, and how much it may do. By default they get no more access than Claude and Codex both have.
- Plan first, read-only roles, Agent Toolbox, splitting into parts, local models and remote targets stay with Claude and Codex, and Orbit says so when you pick another agent.

## 0.6.0 - 2027-01-02

The Ship panel shows who is reviewing a pull request and who approved it.

- Reviewers in the Ship panel. Request someone there or from the command palette, and see who is waiting, approved or asked for changes.
- Ship says "Waiting for review" and keeps merge off while GitHub still needs an approval. It used to say "Ready to merge".
- The Change record says who approved the pull request on GitHub, and when the change has moved since.
- Review comments you send to the agent show their code as code in the chat.
- A chat waiting for your answer no longer also shows "Thinking" or a working mark.
- Agent Toolbox names the reviewers still reading instead of repeating the last test line.
- Agent Toolbox and remote targets no longer carry a Preview label.

## 0.5.0 - 2026-12-30

Track active agents in Mission control, start tasks from New chat and decide what agents can do before the first run.

- The Inbox works like mail: one line per chat, bold until read. Click one to open its thread beside the list and reply there.
- The chips above the message box line up with the text in it, and the effort choices have room.
- Back and Forward at the top left, on Alt+Left and Alt+Right and on a mouse's side buttons. Each page comes back where you left it, and a chat at the message you were reading.
- Mission control has its counts bar, side-by-side lists and dot matrices.
- Drop-down lists are drawn by Orbit in its own style instead of the system one.
- Every page has the same header and one centred column, so titles and cards line up. Toolbox chats show as working, and a few cut-off or wordy spots are fixed.
- Easier to read: Settings is laid out like other pages, menus line up with their buttons, fields and notices share one style, long chat titles end on a whole word, and the palette and shortcuts say chat.
- Preview: Change record, in the chat menu, shows the approved plan, what Orbit tested and reviewed, approval requests and what is still open, to save or copy into a pull request.
- Dialogs keep their intended width; Report a problem no longer fills the window.
- Inbox cards open with More instead of when the pointer passes over them, so nothing moves under a click.
- An approval always shows the whole command, however long or padded; the palette opens a pending approval instead of allowing it unseen.
- Every "needs you" count and list follows one rule: the sidebar, Inbox, Mission control and Board agree. Finished chats sit under Review on the board, a failed chat waits until you dismiss it, and approvals ask the same question everywhere.
- Settings shows one section at a time, in four groups, with rare choices under Advanced.
- Agent Toolbox: a new run is the project, the task and Quick, Standard or Thorough, with the rest under Customize; live output starts closed.
- Review: the header keeps one main button; merge, reviewers, check out, reload and the diff view options are in menus.
- Ship panel: it says whether the pull request is ready, shows the next step as the main button and keeps Address comments, Push updates and Open on GitHub in a menu.
- Code: the agent activity list and turn history stay closed until you press Activity or History.
- A first launch now opens a welcome, a short tour and one setup page, with a sample project to try. New chat picks the agent in the model menu and the role in its options, and Search shows only recent chats and likely commands until you type.
- Chats: Ctrl+O sets how much a chat shows, up to the agent's thinking summaries and command output; the sidebar groups chats under Needs you, Working and Recent; approvals are plain questions; and the chat menu says which PC, branch and remote a chat runs on.
- New look across the app: simpler screens, plain wording, one calm style for questions, failures and results, no yellow, and the agents' own logos.
- Costs of Claude chats count each turn once. They added up Claude's running session total, so longer chats looked far more expensive than they were. Costs recorded before this update stay as they were.
- The limit warning under the prompt box names the plan and window it means ("Claude weekly limit 89%") and only covers the agent this chat uses.
- Pick the model and effort from one menu in the prompt box, New chat and Toolbox stages. Claude's list is read from Claude Code, so it shows the real versions, including Fable, and you can type any other model ID. Settings sets a default effort per agent.
- A failed command the agent worked past is now a quiet "1 failed" in the chat; one that stopped it shows the end of its output, where the reason is.
- Approvals: a force push or a write outside the worktree now asks even when an "Always allow" rule matches, unless the rule names the flag or the path. "Always allow" now proposes a rule for the command inside a shell or chain that asks, and is hidden when no rule would help. Force pushes through `git.exe` or inside `$(...)` ask, and comments or blocks no longer slip past an allow rule.
- Fixed: merging from Review now archives and syncs a local workspace, as merging from the Ship panel does.
- Voice model downloads can be cancelled.
- A scheduled message or routine whose chat was archived now says it runs in a new chat.
- New prompt box in chats and New chat: model and role above it, history of earlier prompts, grey completion, Plan first (one read-only message; with Codex, your own MCP servers are not limited), and a wand that improves a draft.
- New chat can attach any image, dictate and run a skill. With Best of N the image goes to every attempt, and Goal, Split and Start after now say they cannot send it.
- Fixed: a message still being sent can no longer be sent a second time after switching chats.
- Auto-address now stops after 5 automatic rounds on one PR and only suggests, so a review bot cannot keep an agent running.
- Fixed: while Simplify applies changes, messages from you, automations and review comments are held off, so a failed step can no longer undo their work.
- Fixed: when posting an AI review to the PR fails, the finished review is still shown.
- Fixed: "Sync now" says why when it could not bring a branch up to date, instead of doing nothing.
- Fixed: archiving a workspace now stops its dev server and closes the terminals inside its folder, which on Windows could keep the folder from being removed.
- Fixed: splitting into a stack now refuses a branch name that already exists on the remote, and a failed split no longer deletes remote branches it did not push.
- Fixed: the Ship panel no longer lets a second click merge or send review comments again while the first is still running.
- Fixed: a workspace on an unreachable SSH machine can be archived with "Delete anyway", and a stopped Docker sandbox is started before Orbit checks it for unsaved work.
- Fixed: a comment being typed in Review now survives switching file or tab, follows its text when a refresh moves it and says when that text changed, and Ctrl+Enter pressed twice no longer posts twice.
- Fixed: a reply from Inbox or a message to several chats is kept when it can't be sent, a second click no longer makes a second branch or sends a goal reply twice, and Backlog no longer offers to open an archived chat.
- Fixed: an "Always allow" rule no longer lets through whatever is chained, redirected or substituted after that command, or the other files in the same patch. Force pushes from folders with spaces in their name, and deletes after `cd ..`, are now asked about.
- Fixed: rewind and Undo last turn wait for a goal or split to stop, a check that was still running can no longer ask for a fix to code you took back, and what a rewind replaces stays in git under `refs/orbit/rewind`.
- Fixed: a goal's time limit no longer counts the time it was paused, waiting for your answer or with Orbit closed, and a goal that ran out of time can be given 30 more minutes.
- Fixed: a task set to start after another one finishes now waits for that chat's goal or split to finish, not for its first turn.
- Fixed: keeping or cancelling a Best of N now removes the discarded worktrees as it says, and a comparison interrupted by closing Orbit can be finished.
- Fixed: a suggested memory note that contains a key or token is dropped instead of saved.
- Fixed: when the GitHub CLI fails, Orbit shows a short reason, such as not signed in or no network, instead of the command it ran.
- Fixed: an open review of local changes now says when the files changed under it, and Refresh reloads it without losing the comment you are typing. "Mark reviewed" no longer records a state you haven't seen.
- Fixed: Agent Toolbox can implement a project's own toolbox when you change options for one run.
- Fixed: a wrong signed-out status no longer blocks a Toolbox run, which now offers Run anyway, and MCP or proxy errors are no longer taken for one. A Tauri project's built-in toolbox allows 60 minutes, and the run names generated files its reviewers were not sent.
- Fixed: a file marked viewed in Review is shown as unviewed again after any edit, including one that keeps the line counts.
- Fixed: archiving no longer deletes a worktree when git can't say whether it has unsaved work, for example with a damaged index or an unreachable remote target. Orbit says why and asks first. Untracked files now count even when git is set to hide them.
- Fixed: the Ship panel and command palette now name the merge method set in Settings, instead of always saying "Squash & merge".
- Fixed: when an "Always allow" rule can't be saved, for example at the 100 rule limit, Orbit allows that one call and tells you the rule was not saved and where to remove old ones.
- Fixed: a new chat whose first reply is still running no longer shows as idle, a one-off scheduled message waits for a busy chat instead of being dropped, Best of N no longer picks an attempt that changed nothing, and finished chats hidden behind New chat stay unread.
- Fixed: failed saves, a disconnected microphone, undelivered messages and refused integration sign-ins now say what happened and what to do next. A full disk no longer truncates notes, attachments or exported runs.
- Fixed: a phone notification that doesn't arrive now says why in Settings > Mobile, until the next one gets through.
- Fixed: one setting that can't be read no longer resets all of them to defaults, which could turn full agent access back on. Pairing a phone fails visibly if it can't be saved, number settings can be cleared and retyped, Settings > Review has the Hide whitespace switch, the MCP server shows as listening once started, and cleaning up merged worktrees stops each workspace's work first.
- Fixed: a stalled voice model download or SSH connection now ends with an error, an update no longer restarts over an unsaved toolbox, one address can't take every waiting phone connection, and review comments and attempt images are checked before use.
- Preview: Report a problem, in Settings > About and the command palette, builds a report without your names, paths or prompts for you to read, then copy or save. Orbit sends nothing.
- When update checks are on and a newer version is found, a dot on the sidebar's Settings button says so.
- Preview: Agent Toolbox. Orbit plans a task and waits for your approval, then writes the change in its own workspace, runs the tests and has read-only reviewers check the diff, fixing what they find until your limits are reached. You choose a draft PR, a local commit or a follow-up. Open it from Agent Toolbox in the sidebar, or type `/toolbox plan <task>` in a chat.
- Preview — Mission control (Alt+4) groups requests, failures, running tasks, work ready for review and the queue. Dot patterns show changes in activity and respect reduced motion. Switch to Board with Alt+8.
- Preview — Choose a project and agent in New chat. Open Options for model, issue and split controls. The sidebar shows Recents or Projects at a time. Pin frequent workspaces, search commands and chats together, find previous work in Inbox → Library and manage tools from Plugins.
- Preview — Paper and Void have separate surface and text colours. The composer shows the current access level and lets you change models between turns.
- Preview — New installations require an access choice. Existing installations keep their settings. Slack and automatic review comment tasks start with limited permissions unless explicitly allowed to use the normal access setting.
- Agent Toolbox now works out how a project is tested, including Rust beside a web app, folders such as frontend and backend, and your project's check command, and says where each command came from.
- Agent Toolbox: choose the reviewers, passes, limits, agents and test commands for one run where you start it, with Quick, Standard and Thorough presets. New toolboxes default to 3 passes, 750,000 tokens and 30 minutes.
- Releases carry a build attestation from GitHub, so anyone can check that an installer was built from this source. They can also be signed for Windows once a signing account is set up.
- Stop now waits until the programs an agent started are really gone, so a cleanup right after it cannot meet a locked file.
- Toolbox planning and reviews no longer load your other MCP servers and skills, which they never used.
- A signed-out Claude Code or Codex is now caught before an Agent Toolbox run starts, with a Sign in button there, on a failed run or chat turn and in Settings. Remote targets still sign in on their own.
- Agent Toolbox and Orbit's own Claude calls, such as naming chats, use fewer tokens. A run no longer loads your connected apps unless you choose "Use my connected apps", reviewers aren't sent the content of lock and minified files, and the run shows where its tokens went.
- Agent Toolbox gives a rough token range before you plan and again before you implement, learning from your finished runs, and says when your limit looks too low.
- Fixed: when Claude could not run, for example because its sign-in had expired, Agent Toolbox, Review and Simplify gave no reason. They now say why and what to do.
- A guide to Agent Toolbox with an example configuration, in `docs/agent-toolbox.md`.
- You can remove a project from Orbit: right-click it in the sidebar, or use Settings. The repository and its branches stay.
- Fixed: adding a folder inside a project no longer leaves git restricted there after the project is trusted.
- An internal error in one task no longer closes Orbit and every running agent with it, and a chat it happens in ends its turn with a reason. Diagnostics note where it happened, without any of your text.
- A screen that fails to display no longer takes the whole window with it: the rest keeps working and the screen offers to try again.
- Security: git in a project you have not trusted no longer runs programs named by that repository's own configuration.
- Security: the Orbit window stays on its own pages and opens no new windows, the live preview can no longer open pop-ups, dialogs or downloads, and links open only if they are web addresses.
- Security: projects and new attached folders are chosen in a system dialog. Buttons that used to open a file in another program now show it in Explorer.
- Security: in an untrusted project, git also ignores config-based hooks and signing commands, and is blocked when the repository has settings Orbit can't switch off. Sync now, push and making its folders editable need trust, and an attached subfolder follows its project.
- Security: testing an MCP server no longer follows redirects, which could send its headers to another host.
- Fixed: opening Orbit while it is already running no longer disturbs the running turns; it says Orbit is already open.
- Fixed: unsent messages are no longer removed when Orbit starts with an empty database, a task waiting for a merge starts once its project is trusted, an old session's late exit no longer fails a new turn, a Codex process that closed its output but kept logging is ended, and a chat started from a branch leaves no branch behind when its folder can't be created.
- Project trust: a newly added repository runs no agents, checks, scripts or terminals until you trust it. Projects you already had stay trusted.
- Preview: the Code view and terminals only open your projects, workspaces, attached folders and folders you pick with Open folder. A folder opened before this change may need to be picked again.
- Preview — Windows protects selected credentials with DPAPI. Database upgrades retain snapshots. Settings can copy local diagnostics.
- Preview: an unsent message is still there after Orbit restarts. It is removed when you send it or archive the workspace.
- Preview — Long conversations load in pages. Failed sends preserve drafts, and interrupted split tasks can recover after a restart.
- Preview: in-app updates, off by default, for builds made with an update signing key. Settings > About can check GitHub for a newer version and install it after you confirm.
- Preview — A saved local model API key and saved MCP environment and header values are no longer sent back to the interface; replace or remove them instead. Changing an MCP server's command, arguments or URL asks for its values again. Generated Claude MCP files are removed after each session.
- Preview: Codex chats are more dependable. A message sent as a turn finishes is no longer dropped, Stop works while a turn is starting, a session that can't start ends the turn with a reason, and sign-in and usage limit errors say what to do next.
- Removed: AI teammates, Chief and hand-off chips. Use roles on a workspace, or split a task into parts. A routine that belonged to a teammate is switched off so you can review it before turning it back on.
- Preview: memory. Your notes and each repository's notes reach every Claude and Codex agent; after a substantial turn Orbit suggests new notes for you to approve (Memory view, Alt+7).
- Preview: hand-off brief. New session starts the next agent with the goal, decisions, what's done and what's left, and the inbox suggests a fresh session when context is almost full.
- Preview: checks after every turn. Orbit runs your check command after a turn that changed files and can send failures back to the agent to fix (Settings > Git).
- Preview: goal mode. Give a workspace an objective and acceptance checks; it keeps going until they pass, within a turn, token and time budget, and stops when stuck or when it needs you.
- Preview: orchestrator. One prompt becomes parts that run on Claude and Codex in parallel, each reviewed by the other agent and merged into one lead workspace; parts move to the other agent when one hits its plan limit.
- Preview: test-first goals, pair mode (a cheap reviewer watching the agent's edits) and a live preview of the worktree's app with a screenshot after each turn.
- Preview: new PR review comments can be addressed automatically; split a large change into a stack of PRs; a release helper for your own repos.
- Preview: a board view (Alt+8), bulk actions, task templates, a backlog Orbit starts when the fleet is idle, a conflict forecast, and "start after" another workspace.
- Preview: Linear issues, Slack mentions that start workspaces, and paste a stack trace or screenshot to start a Debugger.
- Preview: an approvals inbox for risky agent actions (off by default) and remote workspaces on an SSH host or in a Docker container.
- Preview: search all transcripts, time travel through a workspace's turns, share a run as HTML, outcome analytics, postmortems, a weekly digest, and Orbit as a local MCP server.
- Preview: menus and dialogs hand keyboard focus back to where you were, including ones opened from search or another menu, and the dev server log is no longer cut off inside the workspace menu. The `/` list follows the arrow keys, Reply and Fix checks use the message box while goal settings are open, commands such as New from template work while New chat is already open, and placeholder text is easier to read in Paper.
- Fixed: a missing or unreadable project or worktree folder, a project with no commits, a missing base branch, a missing agent CLI, a port already in use and a locked database now say what is wrong and what to do next.
- Fixed: an agent failure appears once, and a failed save commit after a turn is reported in the chat.
- Fixed: a chat that can't be created no longer leaves a worktree or branch behind.
- Fixed: messages that arrive while a chat is still loading are no longer lost.
- Fixed: the live preview loads again once the run script's server is ready.
- Fixed: the chat says when closing Orbit cut a turn off, an old error goes away once the same action succeeds, and a template value is no longer required after you type over its blank. Long project, editor, skill and branch names stay inside the window, and the Ship panel shows the whole GitHub CLI error.

## 0.4.0 - 2026-10-26

Review your agents' work and your team's pull requests in one place, without leaving Orbit.

- Preview: the Review view (Alt+6). Read what each workspace's agent changed, file by file, comment on any line (or a range, or a removed line) and send all your comments to the agent as one message. Mark a workspace reviewed and Orbit shows when its agent changes things again.
- Preview: review GitHub pull requests in Orbit. Your review requests and your own PRs are listed for you, or open any PR by link or number. Comment inline, suggest changes, reply to and resolve threads, mark files viewed, and submit Comment, Approve or Request changes.
- Preview: unified or split diffs with syntax highlighting, word-level changes and collapsed unchanged lines; Settings > Review sets the defaults.
- Preview: hide whitespace changes (W), see only what changed since your last review or a single commit, and preview images (side by side, swipe, onion skin), Markdown and SVG.
- Preview: your pending review is saved on GitHub as you write it, so it's there on github.com too until you submit or discard it.
- Preview: check a pull request out into a workspace, open any file in the Code view at the line you're reading (O, or Ctrl-click a line number), request or re-request reviewers, mark a draft ready, and merge without leaving the review.

## 0.3.0 - 2026-10-22

Talk to your agents: dictate prompts, hear replies in a natural voice, or go hands-free, all on your own computer.

- Preview: voice. Dictate into the chat (mic button, or hold Ctrl+Shift+Space) and the words land at your cursor; Whisper recognises them on your computer.
- Preview: hands-free mode. Talk, pause, and it sends; replies are read aloud as the agent writes them, and you can talk over it to interrupt. Coughs and "um"s are ignored, and saying "stop" interrupts the agent.
- Preview: a natural read-aloud voice (Kokoro, eight voices to choose from), running on your computer, with Windows voices as a fallback.
- Preview: a one-time "Set up voice" dialog downloads speech recognition and the natural voice together.
- Preview: optional tidy-up turns dictated speech into a clean prompt (Settings > Models > Voice tidy-up).

## 0.2.1 - 2026-10-21

Nine new previews for running and steering agents: plans, limits, rewind, MCP servers, reviews, Best of N and more.

- Preview: comment on lines in the diff and send them to the agent as one message.
- Preview: open a workspace in VS Code, Cursor, Zed, Windsurf or JetBrains.
- Preview: Claude and Codex plan limits (5-hour and weekly) in Settings > Usage, with a warning near the limit.
- Preview: per-repo setup and run scripts; `.env` and other ignored files are copied into new worktrees.
- Preview: the agent's own plan pinned above the chat with live progress.
- Preview: add MCP servers once and both Claude and Codex get them, with per-workspace toggles.
- Preview: rewind a workspace to any earlier turn, or branch a new workspace from it.
- Preview: an AI review after Ship, shown in Orbit or posted to the PR, with findings you can send to the agent.
- Preview: Best of N: run one prompt as several attempts side by side and keep the best.
- Preview: roles are optional. New workspaces start with no role ("+ Add role" when you want one), Settings > General can set a default role, and "No role" in the chat footer removes one. Workspaces without a role no longer default to Builder.

## 0.2.0 - 2026-10-20

Two headline features: a built-in code editor that lets you watch agents work, and images and files in chat.

### Code view (Alt+2)
- A built-in editor on CodeMirror 6: explorer, tabs, quick open (Ctrl+P), find and replace, go to line, themed for Void and Paper. Opens any repo, workspace or folder.
- Integrated terminal with several tabs (Ctrl+\`), project search with regex, case, whole-word and glob filters (Ctrl+Shift+F), git gutter, and side-by-side diffs against HEAD or the base branch.
- **Watch mode** follows the agent as it edits, with change flashes, gutter marks and a per-turn activity timeline; the editor is read-only while the agent runs.
- Ask about a selection (Ctrl+I) sends the lines and your question to the workspace's agent; Open in Code from the chat header, Ship panel and palette.
- Preview: live typing (the agent's edits stream in as they are written), a "Watch an agent" picker on any folder, Manual mode that never overwrites unsaved work silently (Reload, Keep mine, Compare), and Settings > Editor.

### Images and files in chat
- Paste, drop or attach images and files in the composer. Images go to Claude and Codex natively; files are passed as paths the agent reads with its own tools. Thumbnails, file chips and a lightbox in the chat.
- Preview: images from the agent (screenshots it reads, Codex image view and generation, markdown images) shown in the chat.

### Agents and skills
- Model lists come from the agent CLIs (Codex's model catalog, Claude's aliases) plus custom model ids; refresh in Settings > Agents or the palette.
- Preview: per-workspace skill pack toggles.

### Look and feel
- Preview: VS Code keybindings everywhere (Ctrl+K chords included), rebindable in Settings > Keyboard shortcuts with key recording, conflict detection and reset.

### Fixes
- Cancelling "discard uncommitted changes" when archiving no longer shows an error.
- An agent's atomic file replace no longer shows up as a deleted file in the Code view.

## 0.1.0 - 2026-10-18

First public release. Windows 10/11, unsigned installer. Features below are the ones verified in the real app (see [FEATURES.md](FEATURES.md) for everything available, in preview and on the roadmap).

### Workspaces and agents
- One git worktree and branch per task; many workspaces running in parallel.
- Claude Code (stream-json) and Codex (app-server) with streaming text, collapsible tool-call groups, follow-ups, interrupt, and resume after restart.
- Workspace profiles (Builder, Debugger, Planner, Reviewer, Shipper, Ticket writer) with enforced read-only modes and a hand-over note when the role changes.
- Attached folders and related-project discovery.
- Command palette (Ctrl+K).

### Attention inbox
- Sessions that finished, failed, asked a question or have failing checks; rule-based and AI reply suggestions; inline reply, dismiss, snooze, keyboard navigation.

### Shipping and GitHub
- Ship panel: draft PR, checks, ready for review, squash and merge, Fix CI.
- Checks run by Orbit before shipping, save-point commits after each turn, and squashing of work-in-progress commits.
- Issues panel, start a workspace from an issue, `write-ticket` and `preflight` skills.

### Skills
- Bundled `shipkit` pack; install packs by git URL; `/` autocomplete; pinned skill chips; native Claude skill support.

### Teammates, routines, Simplify
- AI teammates with memory, Chief task planning, and hand-off chips between teammates.
- Routines (scheduled agent runs).
- Simplify: read-only find pass plus automatic application of low-risk cleanups.

### Look and platform
- Dark (Void) and light (Paper) greyscale themes with Inter and JetBrains Mono bundled offline.
- Tauri 2 desktop app with an NSIS installer; mock UI mode (`bun run dev`) for development without agents.

### Known limitations
- The installer is not code-signed; SmartScreen will warn.
- Local-model agents and the mobile bridge are experimental; the mobile companion app is not released.
