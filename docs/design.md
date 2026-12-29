# Orbit design

The target design for v1. Orbit should feel like a calm, premium development tool: clear at a glance, fast for experts, and never crowded. **Every visible element has to earn its place.**

Simplify how features are presented; don't remove them. A control that leaves the main surface must still be reachable from a menu, the command palette or Settings, with its shortcut intact.

## Principles

- **One thing in focus.** A sidebar and one centered column by default. Review, Ship and Code open beside the chat when asked for, then get out of the way.
- **Progressive disclosure.** Show the next likely action; put the rest one click away.
- **Dark, greyscale, compact.** No gradients, oversized cards or dashboard filler. Big radii belong to the prompt box alone. Colour only carries meaning.
- **Real or absent.** No placeholder features, dead controls or invented progress.

## System

Use the tokens in `src/index.css`. Never put raw hex in a component.

| Thing | Rule |
|---|---|
| Surfaces | `bg` page, `panel` sidebar and side panels, `raised` prompt box, menus and dialogs, `hover` hover. Separate regions by surface before adding a border |
| Type | Inter. 13px body and controls, 12px secondary, 15px view titles, 20px only for the New chat heading. Weights 400, 500 and 600. JetBrains Mono only for literal code |
| Spacing | 4, 8, 12, 16, 24, 32 |
| Radii | 4px controls, 6px menus and dialogs. The prompt box is the exception: 20px, with 10px chips and a round send button |
| Icons | Lucide, 16px in navigation and toolbars, 14px inline. Icon-only buttons need a tooltip and an `aria-label` |
| Buttons | One primary per view (filled `accent`). Secondary is a quiet `hover` fill. Tertiary is text or an icon. Avoid outlined buttons |
| Shortcuts | In tooltips, menus and the palette, never as permanent badges |
| Dither | Only for brand art, running progress and Mission control. Never as decoration in the chrome |
| Motion | 120 to 180 ms, for state changes only. Honour `prefers-reduced-motion` |

Build shared primitives once in `src/components/ui.tsx` (Button, IconButton, Tooltip, Menu, Popover, Dialog, Tabs, ListRow, EmptyState, ErrorState, Skeleton) and move every view onto them. Menus, popovers and dialogs trap and restore focus, close on Esc, and always fit the window.

Paper and Void use independently tuned neutral surfaces. Keep the dark core and light ring crossing in Paper. At sidebar sizes use the simplified silhouette.

## Sidebar

Show New chat (Ctrl+N), Search, Inbox (Alt+1) and Mission control (Alt+4). Keep Plugins beside Settings and the theme switch in the footer. A neutral dot on Settings, named "Settings, update available", marks a waiting update; no popup. Search includes commands, workspaces and transcripts. Preserve shortcuts and palette routes to every view.

Switch between Recents and Projects. Recents shows pinned chats first, then up to eight recent unpinned chats. Projects shows the expandable tree with attempts and split parts. A workspace occurs only once on screen. Number shortcuts follow visible rows first. Use Ctrl+B for the compact sidebar.

Keep one quiet detail per row. Right-click for pinning and other actions. Inbox includes a Library for finished and archived work. Plugins includes Skills, MCP servers and Installed packs.

## New chat

The prompt box is the page: the brand mark, one line of heading, the box, suggestions under it. The header bar holds project, agent and model, and role; the settings icon opens the options. Paper uses a sharp vector disk, ring and circular satellite. Void retains the original stippled artwork. Respect reduced motion. The role chip opens the options at the roles. Options holds Split into parts, Start from issue, name, template, role, execution target, start after, attempts and goal. New chat's first action attaches an image, and it has Plan first, Goal, Skills and dictation; hands-free needs a chat, because it talks with an agent. Keep Start reachable at 960×600. Show selected overrides when Options closes.

Split into parts proposes two to six editable parts with agents and dependencies. After Start, they appear under their parent in Projects.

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
| Suggestions | Only in New chat and in a chat without messages: up to four chips from the user's templates, or four built in. A chip fills the box; it never sends. Icons may use `run`, `ok`, `info` and `merged` |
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

Use a regular matrix of small dots in place of illustrations. Use compact 28–40 px signals in rows and 60–80 px strips on active cards. Amber breathes slowly for requests, red crosses for failures, lavender flows for active agents, green settles on completion and dim neutral dots indicate queued work. Activity can influence intensity. Pause motion outside the viewport and honor reduced motion throughout.

- Click or press Enter to open a workspace or inspect a split. Hover or focus for details. Arrow keys move between tasks. Each task has a complete accessible name.
- Keep Allow, Deny, Open, Review, Ship and Start next to the task they affect.
- Test empty, single, busy and 50-task projects down to 960×600. The empty view offers New chat in the selected project.
- Board (Alt+8) retains drag to start or dismiss, multi-select, bulk actions and the project filter.

## Every other view

Inbox, Issues, Review, Routines, Memory, Plugins, Settings and all dialogs use the same header, list rows, spacing and primitives. Each has one purpose, one obvious primary action, and real empty, loading and error states. Drop headings and helper text that repeat what is already clear.

Settings groups its 20 sections into General, Agents, Projects and Git, Integrations, Appearance and shortcuts, and Data, with search. Every setting stays.

## Done means

- Checked at 960x600, 1440x900 and 2560x1440, in Void and Paper, with a mouse and with only a keyboard.
- No clipped labels, no control outside the window, visible focus everywhere, text contrast of at least 4.5:1.
- Shortcuts, palette entries and e2e selectors still work, or were updated in the same change.
