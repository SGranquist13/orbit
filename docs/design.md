# Orbit design

The target design for v1. Orbit should feel like a calm, premium development tool: clear at a glance, fast for experts, and never crowded. **Every visible element has to earn its place.**

Simplify how features are presented; don't remove them. A control that leaves the main surface must still be reachable from a menu, the command palette or Settings, with its shortcut intact.

## Principles

- **Simple first.** A new user should know what a screen is for and what to do next without being told. When in doubt, take something away. Never overwhelm.
- **One thing in focus.** A sidebar and one centered column. Review, Ship and Code open when asked for, then get out of the way.
- **Plain words.** Say what happened and what it means as a person would: "Can I overwrite the branch on GitHub?", not "Needs approval: gitForce". The command, the log and the numbers are one click away, never first.
- **Progressive disclosure.** Show the one or two likely next actions; the rest goes in a menu. Every feature stays reachable from a menu, the palette or Settings, with its shortcut intact.
- **Space and size, not lines.** Group with room and surfaces. Add a border only where two things would otherwise run together. No boxes inside boxes.
- **Calm.** Greyscale, with three hues that mean one thing each. No yellow, no gradients, no dashboard filler.
- **Real or absent.** No placeholder features, dead controls or invented progress.

## System

Use the tokens in `src/index.css`. Never put raw hex in a component.

| Thing | Rule |
|---|---|
| Surfaces | `bg` page, `panel` sidebar, cards and notices, `raised` prompt box, chips, menus and dialogs, `hover` hover and quiet buttons. A card is a `panel` surface with 16px corners and no border |
| State colour | `run` blue: working. `ok` green: done. `bad` red: failed. What waits on the user is bright `fg` (a white dot or a filled white "Needs you" pill), not a colour. `warn` is that same neutral. Colour goes on a small mark or word, never on a border, a fill behind text or a whole sentence |
| Working | `WorkingMark`, the turning planet, everywhere something runs: 14px in rows, 34px on the live card. Nothing else spins or pulses |
| Notices | `Notice`: a sentence as its title, one muted line of why, then at most three buttons with the likely one first. For approvals, failures, questions and results alike |
| Type | Inter. 14px reading text, 13px controls and rows, 12px metadata, 15px view titles, 24px for a page's opening sentence. Weights 400, 500 and 600. Sentence case everywhere; no capitals as style. JetBrains Mono only for literal code |
| Spacing | 4, 8, 12, 16, 24, 32. Rows are 32 to 48px tall; leave 24 to 32px between groups |
| Radii | 8px controls and rows, 10px chips, 14px menus, 16px cards and dialogs, 20px prompt box, full circle for send and pills |
| Icons | Lucide, 16px. In a menu either every item has one or none has. Icon-only buttons need a tooltip and an `aria-label` |
| Agents | Claude and Codex appear with their own published logos (`AgentIcon`), never redrawn |
| Buttons | One primary per view (filled `accent`). Secondary is a quiet `hover` fill. Tertiary is text. No outlined buttons |
| Shortcuts | In tooltips, menus and the palette, never as permanent badges |
| Dither | Only for brand art and Mission control's live card |
| Motion | 120 to 180 ms, for state changes only. Honour `prefers-reduced-motion` |
| Pages | A full page opens with `PageTitle`: a sentence that says where things stand ("3 things need you"), or its name. Then one 760px column of rows or cards |
| Settings | One question per row: a plain label, a control, and a line of help only when the label can't carry it. Rare and technical settings sit under a folded "Advanced" |

Build shared primitives once in `src/components/ui.tsx` (Button, IconButton, Tooltip, Menu, Popover, Dialog, Tabs, ListRow, EmptyState, ErrorState, Skeleton) and move every view onto them. Menus, popovers and dialogs trap and restore focus, close on Esc, and always fit the window.

Paper and Void use independently tuned neutral surfaces. Keep the dark core and light ring crossing in Paper. At sidebar sizes use the simplified silhouette.

## Sidebar

Show New chat (Ctrl+N), Search, Inbox (Alt+1) and Mission control (Alt+4). Keep Plugins beside Settings and the theme switch in the footer. A neutral dot on Settings, named "Settings, update available", marks a waiting update; no popup. Search includes commands, workspaces and transcripts; before typing it shows recent chats and a few likely commands. Preserve shortcuts and palette routes to every view.

Switch between Recents and Projects. Recents shows pinned chats first, then up to eight recent unpinned chats. Projects shows the expandable tree with attempts and split parts. A workspace occurs only once on screen. Number shortcuts follow visible rows first. Use Ctrl+B for the compact sidebar.

Keep one quiet detail per row. Right-click for pinning and other actions. Inbox includes a Library for finished and archived work. Plugins includes Skills, MCP servers and Installed packs.

## New chat

The prompt box is the page: the brand mark, "What should we work on?", the box, and three or four plain suggestions under it. The header holds two chips: project, and one model chip whose menu also picks the agent. The settings icon opens the options. Paper uses a sharp vector disk, ring and circular satellite. Void retains the original stippled artwork. Respect reduced motion.

Options starts with "How should it run?": Once, Until it's done (goal), In parts (split) and Compare (attempts), each showing only its own fields. Start, Run on, Role, Start from (template or issue) and Name follow as quiet rows. New chat's first action attaches an image, and it has Plan first, Goal, Skills and dictation; hands-free needs a chat, because it talks with an agent. A template blank is selected so typing replaces it, and Start says what is missing. Keep Start reachable at 960×600. Show selected overrides when Options closes.

In parts proposes two to six editable parts with agents and dependencies. After Start, they appear under their parent in Projects.

## First run

A welcome, a three-step tour with drawn pictures, then one setup page: the tools found on this PC with help beside each gap, how much agents may do ("Ask me first" is recommended and nothing less safe is preselected), and a project folder or a sample project. Skip is always visible, every step works from the keyboard, motion stops with reduced motion, and Settings > About or the palette replays it.

## Workspace header

Keep the name, a plain status, review, Code, Ship and workspace menu on one line. Chat returns from the open side panel. Show the project and branch under the composer. The menu contains the linked issue, attachments, external editor, preview, run script, Simplify, stack, share and archive. Keep goals compact with the next useful action visible. Always show blocked questions.

## Prompt box

The one part of Orbit people touch all day, so it is the one part with presence: a large, soft, rounded box with room to write, a header above it and a row of actions inside it. The chat composer and New chat are the same component. Every part does something real in Orbit.

```
  [* Claude Sonnet v] | [(o) Builder v]                 [settings] [history]     header bar
 .----------------------------------------------------------------------.
 |  [img x] [img x] [notes.md x]                                         |      attachments
 |  Ask Claude anything, / for skills, # for templates          [improve]|      text, improve
 |                                                                       |
 |  [+] | [plan] [goal] [skills]                    [hands-free] [mic] (^)|     actions, send
 '----------------------------------------------------------------------'
   [Fix a bug]  [Write tests]  [Explain this code]  [Review my changes]          suggestions
   Context 34%   relay / you/refactor-auth                      Full access     quiet line
```

| Part | What it is |
|---|---|
| Header bar | Two chips on `raised`: agent and model, then the role ("No role" when none). On the right, icon buttons for session settings and history |
| Model menu | The model chip reads "Opus 5.6 · High", or "Default (Opus 5.6)" when none is set. Its menu lists each model with a one-line description, "Other model…" for an exact ID, and an Effort row with only the levels that model takes. Picking a model keeps the menu open; picking an effort closes it. The list scrolls; the Effort row stays in view |
| History | A popover with this chat's earlier prompts, newest first, to put one back in the box, and what is scheduled or queued for this chat, each cancellable |
| Box | `raised`, 20px corners, 1px `line-strong` border and a 5px outer ring of `panel`. 15px text, 16 to 20px padding, at least 128px tall in a chat and 160px in New chat. It grows to 40% of the window, then scrolls. The ring turns to `line` on focus; there is no blue outline |
| Attachments | Inside the box, above the text. Images are 56px thumbnails with a round remove button on the corner; files are chips with name and size. Progress and errors show on the item |
| Improve | A wand in the top right corner. It rewrites the draft with the utility model, keeps the meaning, and offers Undo. Disabled when the box is empty. Never sends by itself |
| Completion | While typing at the end of the text, grey text offers the rest of an earlier prompt or template that starts the same way. Tab or Right accepts it. It is found on this PC; no model is called |
| Actions | Plus opens attach files, attach folder, schedule, pair mode and the pinned skills with their preview. After a thin divider, toggles with a real effect: Plan first (this message only plans, nothing is edited), Goal, and Skills (opens the `/` list). An active toggle is filled and named |
| Voice | Hands-free and Dictate sit left of Send |
| Send | A 36px round `accent` button with an arrow. Absent while there is nothing to send, except in New chat, where it carries its label (Start, Queue, Plan parts). While the agent works and the box is empty it is Stop, a rounded square |
| Working | The box sits in a `panel` tray whose lower edge says what the agent is doing now, with elapsed time and a small spinner. The empty box says "Working on it. Type to steer." The shimmer on that text uses `mute` and `fg`, and stops with reduced motion |
| Suggestions | Only in New chat and in a chat without messages: up to four plain text buttons from the user's templates, or four built in. One fills the box, replacing an untouched suggestion; it never sends |
| Quiet line | Context use and limits, project and branch, access. Clicking opens the detail. It turns `warn` only near a limit |

At 960x600 the header chips truncate, the action names collapse to icons, suggestions wrap to one row that scrolls, and nothing leaves the window. Everything works with the keyboard, in reading order, with visible focus.

## Conversation

- The column is at most 760px wide. Your messages are the soft bubble; replies are plain text on the page.
- Consecutive tool calls fold into one line in plain words ("Edited 3 files, ran the tests"), which opens to the detail. Failures show without opening.
- While it works, show one live line with the current step and elapsed time.
- Tokens, cost and timings move to the turn's menu.
- An approval, a question or a failed check is a clear block with its actions, never a line of log.
- Keep review and Ship in the header. Offer Fix checks near the composer for a failure and Reply for a question.

## Mission control

Open the dashboard with Alt+4. Keep the title, clickable state counts, project filter and Live / Board switcher together. Put Needs you first in full-width rows with actions in reach. Use a responsive grid for Running. Place Ready for review and Backlog side by side when space allows and stack them at narrow widths. Show recent history under Done today.

Each task appears once. Expand a split to see its parts. A part that needs intervention gets its own actionable row.

| Group | Shows | From |
|---|---|---|
| Backlog | Backlog items, workspaces waiting on another, a split awaiting Start | backlog, `afterWorkspaceId`, orchestrations |
| Running | Agents working now | status `running`, running goals |
| Needs you | Question, approval, failure, failing checks, conflict | `attentionReason` |
| Ready for review | Finished with changes, or an open PR with nothing wrong | summaries, changes, PR state |
| Done today | Merged or archived in the last day | PR state, archived |

The names match the Board columns, so one word means one thing in both views. Derive stations in one pure, tested function beside `src/lib/board.ts`. Each workspace is in exactly one, and Needs you wins over the rest. `attentionReason` also reports plain "finished", which belongs in Ready for review.

Show the task, project, agent and status in text. Active cards add elapsed time when known, current activity and diff counts. Show progress only from the agent's plan, goal checks or merged parts. Omit it if the total is unknown.

Use a regular matrix of small dots in place of illustrations, kept quiet. Use compact 28–40 px signals in rows and 60–80 px strips on active cards. Neutral dots breathe slowly for requests, red crosses for failures, the working blue flows for active agents, green settles on completion and dim neutral dots indicate queued work. Never yellow. Activity can influence intensity. Pause motion outside the viewport and honor reduced motion throughout.

- Click or press Enter to open a workspace or inspect a split. Hover or focus for details. Arrow keys move between tasks. Each task has a complete accessible name.
- Keep Allow, Deny, Open, Review, Ship and Start next to the task they affect.
- Test empty, single, busy and 50-task projects down to 960×600. The empty view offers New chat in the selected project.
- Board (Alt+8) retains drag to start or dismiss, multi-select, bulk actions and the project filter.

## Inbox

The title says how many things need you. Each is one card with a plain sentence and one or two actions; reply, snooze and dismiss appear on hover, focus or in the menu. Finished work follows as quiet rows, and older work is behind Show finished work.

## Every other view

Inbox, Issues, Review, Routines, Memory, Plugins, Settings and all dialogs use the same header, list rows, spacing and primitives. Each has one purpose, one obvious primary action, and real empty, loading and error states. Drop headings and helper text that repeat what is already clear. Each page opens with a title that says something useful ("5 routines are on"), and an empty one offers one action. Plugins leads with what a skill or pack does; its command name comes second.

Settings shows one section at a time, grouped into App, Agents, Projects and Data. Search and links open the section, unfold the part that holds the control and scroll to it. Rare and technical settings sit under "Advanced" with a hint of what is inside. Permissions and approvals are option cards. Usage leads with plan limits in words; tables are folded.

- **Agent Toolbox.** New run is the project, the task and Plan, with Quick, Standard and Thorough as cards and everything else under "Customize". A run opens with one sentence on where it stands and what is needed; logs and token details are folded.
- **Review.** The header has the title, state and one main button; the rest, and the diff view options, are in menus.
- **Code.** The editor is the page. Agent activity and turn history open from their buttons.
- **Ship panel.** One sentence on readiness, the next step as the main button, then checks, review and changed files. Address comments, Push updates and Open on GitHub are in "Ship actions". Merge always asks first.

## Done means

- Checked at 960x600, 1440x900 and 2560x1440, in Void and Paper, with a mouse and with only a keyboard.
- No clipped labels, no control outside the window, visible focus everywhere, text contrast of at least 4.5:1.
- Shortcuts, palette entries and e2e selectors still work, or were updated in the same change.
