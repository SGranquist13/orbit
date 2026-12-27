# Orbit design

The target design for v1. Orbit should feel like a calm, premium development tool: clear at a glance, fast for experts, and never crowded. **Every visible element has to earn its place.**

Simplify how features are presented; don't remove them. A control that leaves the main surface must still be reachable from a menu, the command palette or Settings, with its shortcut intact.

## Principles

- **One thing in focus.** A sidebar and one centered column by default. Review, Ship and Code open beside the chat when asked for, then get out of the way.
- **Progressive disclosure.** Show the next likely action; put the rest one click away.
- **Dark, greyscale, compact.** No gradients, oversized cards, big radii or dashboard filler. Colour only carries meaning.
- **Real or absent.** No placeholder features, dead controls or invented progress.

## System

Use the tokens in `src/index.css`. Never put raw hex in a component.

| Thing | Rule |
|---|---|
| Surfaces | `bg` page, `panel` sidebar and side panels, `raised` composer, menus and dialogs, `hover` hover. Separate regions by surface before adding a border |
| Type | Inter. 13px body and controls, 12px secondary, 15px view titles, 20px only for the New chat heading. Weights 400, 500 and 600. JetBrains Mono only for literal code |
| Spacing | 4, 8, 12, 16, 24, 32 |
| Radii | 4px controls, 6px menus and dialogs, 10px composer |
| Icons | Lucide, 16px in navigation and toolbars, 14px inline. Icon-only buttons need a tooltip and an `aria-label` |
| Buttons | One primary per view (filled `accent`). Secondary is a quiet `hover` fill. Tertiary is text or an icon. Avoid outlined buttons |
| Shortcuts | In tooltips, menus and the palette, never as permanent badges |
| Dither | Only for brand art, running progress and What's cooking. Never as decoration in the chrome |
| Motion | 120 to 180 ms, for state changes only. Honour `prefers-reduced-motion` |

Build shared primitives once in `src/components/ui.tsx` (Button, IconButton, Tooltip, Menu, Popover, Dialog, Tabs, ListRow, EmptyState, ErrorState, Skeleton) and move every view onto them. Menus, popovers and dialogs trap and restore focus, close on Esc, and always fit the window.

Paper and Void use independently tuned neutral surfaces. Keep the dark core and light ring crossing in Paper. At sidebar sizes use the simplified silhouette.

## Sidebar

```
 orbit                    [collapse]
 + New chat
   Search
   Inbox                           3
   What's cooking                  5
   Plugins

 Pinned
   Fix onboarding crash
 Recents
   Billing webhooks
   Landing page copy
 Projects
 v relay
     Refactor auth               1/3
 > orbit-site

 [settings]  [theme]
```

- **New chat** opens the centered start screen. `Ctrl+N`.
- **Search** is one box for workspaces, commands and past conversations, combining the palette and transcript search.
- **Inbox** is what needs you, then a Library tab for finished and archived work.
- **What's cooking** is described below. `Alt+4`.
- **Plugins** is one page with Skills, MCP servers and Installed packs.
- **Pinned** is chosen by the user from a workspace's context menu. **Recents** is the last 8 by activity, leaving out pinned ones. **Projects** are the repositories, with their workspaces and split parts nested.
- Rows show a status mark, the name, and one quiet detail at most. Everything else is in the context menu and tooltip.
- Collapsed, the sidebar is an icon rail with the same order.

Issues, Review, Board, Routines and Memory leave the sidebar but keep their views, shortcuts and palette entries. Issues is also "Start from issue" in New chat, and Review opens from a workspace. No feature becomes unreachable.

## New chat

A centered column about 720px wide: the Orbit mark, one short line, and the composer. Under it, a quiet row for project, **Split into parts** and **Start from issue**. Name, template, role, where it runs, start after, attempts and goal live in an Options menu. Create and Start stay reachable at 960x600.

**Split into parts** proposes 2 to 6 editable parts, each with an agent and its dependencies. Start runs them, and they nest under the parent in the sidebar.

## Workspace header

One line: name, then project and branch in `dim`, then one status in plain words ("Working", "Needs you", "2 checks failing"). On the right: the view switch **Chat, Changes, Code**, then **Ship** as the primary once there is something to ship, then a menu with everything else (open in editor, preview, run script, Simplify, stack, share, archive).

## Composer

One rounded container on `raised`, anchored to the bottom, centered with the transcript. It grows with the text up to 40% of the window height, then scrolls.

```
 +----------------------------------------------------------+
 | Ask for a change...                                      |
 |                                                          |
 | [+] [mic]                    [Sonnet v] [Agent v] [send] |
 +----------------------------------------------------------+
   Context 34%   relay / you/refactor-auth
```

- **[+]** holds attach files, attach folder, skills, goal, schedule, pair mode and session settings, grouped.
- **Agent** holds role and access: full access, accept edits or read-only.
- **Send** becomes **Stop** while the agent works; typing still queues or steers as it does today.
- The skills toolbar goes. `/` still opens skills, pinned ones first, and `#` still opens templates.
- The line below is quiet: context use and location. Clicking it opens tokens, cost and plan limits. It turns `warn` only near a limit.

## Conversation

- The column is at most 760px wide. Your messages are the soft bubble; replies are plain text on the page.
- Consecutive tool calls fold into one line in plain words ("Edited 3 files, ran the tests"), which opens to the detail. Failures show without opening.
- While it works, show one live line with the current step and elapsed time.
- Tokens, cost and timings move to the turn's menu.
- An approval, a question or a failed check is a clear block with its actions, never a line of log.
- After a turn, offer at most three next actions, chosen from the state: Review changes, Ship, Fix checks.

## What's cooking

A live picture of everything Orbit is working on, so you can look once and know what is on the heat, what is ready and what needs you. It should be more useful than the board, and a pleasure to leave open. The kitchen is the layout and the art; the labels stay plain.

```
 What's cooking          [All projects v]        [Kitchen | Board]

 NEEDS YOU
 (dish) Migrate billing       (dish) Invite expiry
 Wants to force push          Tests failed
 [Allow] [Deny]               [Open]

 ON THE HEAT
 (pan, steam) Token rotation  (pot, 3 burners) Refactor auth
 Editing session.rs, 4m       1 of 3 parts done

 READY TO SERVE                          PREP
 (plate) Extract sessions  +42 -28       Paginate members
 [Review] [Ship]                         Upgrade Stripe SDK

 SERVED TODAY  CSV export, Landing copy
```

**One dish is one workspace.** A split task is one large pot with a burner for each part; clicking it shows the parts.

| Station | Shows | From |
|---|---|---|
| Prep | Backlog items, workspaces waiting on another, a split awaiting Start | backlog, `afterWorkspaceId`, orchestrations |
| On the heat | Agents working now | status `running`, running goals |
| Needs you | Question, approval, failure, failing checks, conflict | `attentionReason` |
| Ready to serve | Finished with changes, or an open PR with nothing wrong | summaries, changes, PR state |
| Served | Merged or archived in the last day | PR state, archived |

Derive stations in one pure, tested function beside `src/lib/board.ts`. Each workspace is in exactly one, and Needs you wins over the rest. `attentionReason` also reports plain "finished", which belongs in Ready to serve.

**What a dish shows:** name, project, agent, one line of what is happening now, and time at that station. Show progress only when it is real: the agent's own plan, a goal's checks, or parts merged. Never invent a percentage.

**The art:** original 1-bit dithered dishes, matching the Orbit mark, drawn as SVG or with `src/lib/dither.tsx`. Choose the dish from a hash of the workspace id so it never changes. Greyscale, with colour only for state: `run` heat under a working dish, `ok` for ready, `warn` for needs you, `bad` smoke for failed. Steam moves only while the agent is active, and slows when it goes quiet.

**Behaviour**
- Click or Enter opens the workspace. Hover or focus shows the last message, branch, diff size and checks.
- The main action is on the dish: Allow and Deny, Review, Ship, Start.
- A dish moves smoothly when its state changes. With reduced motion, nothing animates.
- Arrow keys move between dishes, and each has a full text label. The page must make sense read aloud with no art.
- Needs you is first and never scrolls out of reach. It works with 1 dish and with 50, and at 960x600.
- Empty: a clean stove, "Nothing cooking", and New chat.
- **Board** stays as the second tab with all it does today: drag to start or dismiss, multi-select and bulk actions, and the project filter. `Alt+8` opens it.

## Every other view

Inbox, Issues, Review, Routines, Memory, Plugins, Settings and all dialogs use the same header, list rows, spacing and primitives. Each has one purpose, one obvious primary action, and real empty, loading and error states. Drop headings and helper text that repeat what is already clear.

Settings groups its 20 sections into General, Agents, Projects and Git, Integrations, Appearance and shortcuts, and Data, with search. Every setting stays.

## Done means

- Checked at 960x600, 1440x900 and 2560x1440, in Void and Paper, with a mouse and with only a keyboard.
- No clipped labels, no control outside the window, visible focus everywhere, text contrast of at least 4.5:1.
- Shortcuts, palette entries and e2e selectors still work, or were updated in the same change.
