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
| Page frame | `PageHeader` (name, tabs beside it, actions right; 56px high, 20px from the edges) then `PageColumn` (760px, centred). Titles, cards, lists and forms share the column's left and right edge; nothing starts a few pixels in or out. Beside a list pane the column is centred in the rest. Scrolling panes keep the scrollbar's room on both sides, so nothing shifts left; check with real scrollbars, which headless browsers hide |
| Logo | `OrbitHero`, the product art, wherever the logo stands on a page: Welcome, tour, New chat, first project. New chat and first project show it only in the dark theme. `OrbitMark`, the simplified shape, only at small sizes such as the sidebar corner; never enlarge it |
| Surfaces | `bg` page, `panel` sidebar, cards and notices, `raised` prompt box, chips, menus and dialogs, `hover` hover and quiet buttons. A card is a `panel` surface with 16px corners and no border |
| State colour | `run` blue: working. `ok` green: done. `bad` red: failed. What waits on the user is bright `fg` (a white dot or a filled white "Needs you" pill), not a colour. `warn` is that same neutral. Colour goes on a small mark or word, never on a border, a fill behind text or a whole sentence |
| Working | A card at the end of the chat says what the agent is doing in plain words, the elapsed time, and the plan step when its own plan has one. The box asks "Add something, or change direction" |
| Notices | `Notice`: a sentence as its title, one muted line of why, then at most three buttons with the likely one first. For approvals, failures, questions and results alike |
| Type | Inter. 14px reading text, 13px controls and rows, 12px metadata, 15px view titles, 24px for a page's opening sentence. Weights 400, 500 and 600. Sentence case everywhere; no capitals as style. JetBrains Mono only for literal code |
| Spacing | 4, 8, 12, 16, 24, 32. Rows are 32 to 48px tall; leave 24 to 32px between groups |
| Radii | 8px controls and rows, 10px chips, 14px menus, 16px cards and dialogs, 20px prompt box, full circle for send and pills |
| Icons | Lucide, 16px. In a menu either every item has one or none has. Icon-only buttons need a tooltip and an `aria-label` |
| Agents | Claude and Codex appear with their own published logos (`AgentIcon`), never redrawn. An agent without a logo file in the app shows its initial on a neutral tile |
| Buttons | One primary per view (filled `accent`). Secondary is a quiet `hover` fill. Tertiary is text. No outlined buttons |
| Shortcuts | In tooltips, menus and the palette, never as permanent badges |
| Dither | Only for brand art and Mission control's live card |
| Motion | 120 to 180 ms, for state changes only. Honour `prefers-reduced-motion` |
| Pages | A full page opens with `PageTitle`: a sentence that says where things stand ("3 things need you"), or its name. Then one 760px column of rows or cards |
| Settings | One question per row: a plain label, a control, and a line of help only when the label can't carry it. Rare and technical settings sit under a folded "Advanced" |

Build shared primitives once in `src/components/ui.tsx` (Button, IconButton, Tooltip, Menu, Popover, Dialog, Tabs, ListRow, EmptyState, ErrorState, Skeleton) and move every view onto them. Menus, popovers and dialogs trap and restore focus, close on Esc, and always fit the window.

Paper and Void use independently tuned neutral surfaces. Keep the dark core and light ring crossing in Paper. At sidebar sizes use the simplified silhouette.

## Sidebar

Show New chat (Ctrl+N), Search, Inbox (Alt+1), Mission control (Alt+4) and Agent Toolbox, with plain muted counts. The footer has Add project, then small icons for Plugins, Settings and the theme. A neutral dot on Settings, named "Settings, update available", marks a waiting update; no popup. Search includes commands, workspaces and transcripts; before typing it shows recent chats and a few likely commands. Preserve shortcuts and palette routes to every view.

Chats are listed under Needs you, Working and Recent. Each chat appears once, empty groups are hidden, and pinned chats lead their group. Needs you holds an approval, a question, a failure or a failing check: a white dot, or a red one when something broke. Inbox counts the same chats. Working rows show the planet and how long the turn has run. Recent holds pinned chats and up to eight others. Unread names are brighter. A small Projects switch shows the expandable tree with attempts and split parts. Number shortcuts follow visible rows first. Use Ctrl+B for the compact sidebar. Back and Forward sit at its top (and at the top of Settings) and bring a page back where it was left.

Keep one quiet detail per row. Right-click for pinning and other actions. Inbox includes a Library for finished and archived work. Plugins includes Skills, MCP servers and Installed packs.

## New chat

The prompt box is the page: the brand mark, "What should we work on?", the box, and three or four plain suggestions under it. The header holds two chips: project, and one model chip whose menu also picks the agent. The settings icon opens the options. Paper uses a sharp vector disk, ring and circular satellite. Void retains the original stippled artwork. Respect reduced motion.

Options starts with "How should it run?": Once, Until it's done (goal), In parts (split) and Compare (attempts), each showing only its own fields. Start, Run on, Role, Start from (template or issue) and Name follow as quiet rows. New chat's first action attaches an image, and it has Plan first, Goal, Skills and dictation; hands-free needs a chat, because it talks with an agent. A template blank is selected so typing replaces it, and Start says what is missing. Keep Start reachable at 960×600. Show selected overrides when Options closes.

In parts proposes two to six editable parts with agents and dependencies. After Start, they appear under their parent in Projects.

## First run

A welcome, a three-step tour with drawn pictures, then one setup page: the tools found on this PC with help beside each gap, how much agents may do ("Ask me first" is recommended and nothing less safe is preselected), and a project folder or a sample project. Skip is always visible, every step works from the keyboard, motion stops with reduced motion, and Settings > About or the palette replays it.

## Workspace header

One line: the title, a state pill only while Working (planet) or when it Needs you (filled white), then Changes with its numbers (opens Review), Ship and "…". Chat returns from the open side panel.

The "…" menu starts with "Where this runs": this PC or the target, branch, remote and linked issue. Then come the actions, each with an icon and plain words: Open in Code, the external editor, Run the app, Preview, Simplify, attachments, stack, share and archive, and last "How much to show".

## Prompt box

The one part of Orbit people touch all day, so it is the one part with presence: a large, soft, rounded box with room to write, a header above it and a row of actions inside it. The chat composer and New chat are the same component. Every part does something real in Orbit.

```
  [* Sonnet v]                                               [options] [history]  header bar
 .----------------------------------------------------------------------.
 |  [img x] [notes.md x]                                                 |      attachments
 |  Ask for a change, or type / for more                        [improve]|      text, improve
 |                                                                       |
 |  [+] | [plan] [goal]                                      [mic] (^)   |      actions, send
 '----------------------------------------------------------------------'
   branch · This PC                                  Asks before risky actions   quiet line
```

| Part | What it is |
|---|---|
| Header bar | The model chip, with the agent's logo, and the role chip only when a role is set. On the right, icon buttons for options (role, context, access, packs) and history |
| Model menu | The model chip reads "Opus 5.6 · High", or "Default (Opus 5.6)" when none is set. Its menu lists each model with a one-line description, "Other model…" for an exact ID, and an Effort row with only the levels that model takes. Picking a model keeps the menu open; picking an effort closes it. The list scrolls; the Effort row stays in view |
| History | A popover with this chat's earlier prompts, newest first, to put one back in the box, and what is scheduled or queued for this chat, each cancellable |
| Box | `raised`, 20px corners, one `line-strong` border that turns `mute` on focus. 15px text, growing to 40% of the window, then scrolling. While the agent works it glows |
| Attachments | Inside the box, above the text. Images are 56px thumbnails with a round remove button on the corner; files are chips with name and size. Progress and errors show on the item |
| Improve | A wand in the top right corner. It rewrites the draft with the utility model, keeps the meaning, and offers Undo. Disabled when the box is empty. Never sends by itself |
| Completion | While typing at the end of the text, grey text offers the rest of an earlier prompt or template that starts the same way. Tab or Right accepts it. It is found on this PC; no model is called |
| Actions | Plus opens attach files, attach folder, schedule, Skills, hands-free, pair mode and the pinned skills with their preview. After a thin divider, Plan first (this message only plans, nothing is edited) and Goal. Whatever else is on shows as a filled, named chip |
| Voice | Dictate sits left of Send. Hands-free starts from plus and is stopped from its chip |
| Send | A 36px round `accent` button with an arrow, dim while there is nothing to send. New chat shows its label (Start, Queue, Plan parts). While the agent works there is Stop, a rounded square |
| Working | The box sits in a `panel` tray whose lower edge says what the agent is doing now, with elapsed time and a small spinner. The empty box says "Working on it. Type to steer." The shimmer on that text uses `mute` and `fg`, and stops with reduced motion |
| Suggestions | Only in New chat and in a chat without messages: up to four plain text buttons from the user's templates, or four built in. One fills the box, replacing an untouched suggestion; it never sends |
| Quiet line | Branch and where it runs, and access. Context and plan limits appear only near a limit, in words |

At 960x600 the header chips truncate, the action names collapse to icons, suggestions wrap to one row that scrolls, and nothing leaves the window. Everything works with the keyboard, in reading order, with visible focus.

## Conversation

- The column is at most 760px wide. Your messages are the soft bubble; replies are plain text on the page.
- How much it shows has three levels, switched with Ctrl+O or the chat menu: Just the answers, Steps (the default), Everything (thinking summaries when the agent sends them, commands and their output). The chat says which one is on.
- Consecutive tool calls fold into one line in plain words ("Edited 3 files, ran tests"), which opens to the detail. A failure that stopped the agent shows without opening.
- While it works, a live card at the end says what it is doing now and for how long.
- A goal is one sentence in a strip above the prompt box. "Change" opens its limits in a popover.
- A split is a card in the column that folds to one line.
- Tokens, cost and timings show on hover.
- An approval, a question, a failure or a failed check is one calm block above the prompt box, never over the text. Approvals are a plain question with one line on the consequence, Allow, Don't allow and Always allow. The exact command is one click away, and shown at once unless the case is a plain force push or publish.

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

Use a regular matrix of small dots in place of illustrations, kept quiet. Use compact 28–40 px signals in rows and 60–80 px strips on active cards. Neutral dots breathe slowly for requests, red crosses for failures, violet flows for active agents, green settles on completion and dim dots indicate queued work. This page keeps its own layout and colors: the owner prefers them. Activity can influence intensity. Pause motion outside the viewport and honor reduced motion throughout.

- Click or press Enter to open a workspace or inspect a split. Hover or focus for details. Arrow keys move between tasks. Each task has a complete accessible name.
- Keep Allow, Deny, Open, Review, Ship and Start next to the task they affect.
- Test empty, single, busy and 50-task projects down to 960×600. The empty view offers New chat in the selected project.
- Board (Alt+8) retains drag to start or dismiss, multi-select, bulk actions and the project filter.

## Inbox

It reads like mail. The title says how many things need you; each chat is one line with its name, a plain sentence, one likely action and the time, bold until it is read. Pointing at a line offers Dismiss and Snooze. Clicking it opens the thread beside the list (over it below 820px): the real chat, with a few quick replies above the message box. A command is only allowed where it is shown, so an approval says Answer and opens its thread. A finished chat stays after it is read until it is dismissed, and putting one away opens the next. Keys: J and K move, Enter opens, R replies, E dismisses, S snoozes, Esc goes back to the list.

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
