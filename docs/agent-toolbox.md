# Agent Toolbox

Agent Toolbox turns a task into a plan you approve, then has agents implement it, run your tests and review the result until nothing serious is left open. You decide what happens to the finished work.

It is a preview. Read the diff before you ship it: a run with no findings is not proof that the change is correct or secure.

## Your first run

1. Add your repository and choose **Trust project**. Nothing from a project runs before that.
2. Open **Agent Toolbox** in the sidebar and choose **New run**.
3. Pick the project, describe the task and choose **Plan**. Orbit suggests a toolbox from what it finds in the repository: .NET, TypeScript or JavaScript, Rust, Python, or a generic one.
4. Read the plan. You can edit it. Nothing has been changed yet.
5. Choose **Implement plan**. The run works in its own copy of the repository (a git worktree), so you can keep working in yours. It starts from the project's base branch: uncommitted work and other branches are not included.
6. When it finishes, the card shows the changes, the test result and what the reviewers left open. Choose **Open draft PR**, **Commit on this computer**, fix what is left, or ask for a follow-up.

**Stop** ends the agents and everything they started. A run that was stopped, or cut off because Orbit closed, can be resumed from the stage it was in.

From a project chat, the same steps are:

```text
/toolbox plan [--profile=<toolbox name>] <task>
/toolbox implement [--run=<id>]
/toolbox stop
```

## What a run does

| Stage | What happens |
|---|---|
| Plan | A read-only agent reads the code and writes the plan. The run then waits for you. |
| Setup | Your setup commands run in the run's worktree. If one fails the run ends, and you can resume it once the cause is fixed. |
| Implement | An agent makes the change. |
| Tests | Your test commands run in order. If one fails, the reviewers are skipped and the failure goes back to the agent. |
| Review | One read-only reviewer for each lane, side by side. Each sees the plan and the diff, not the chat. |
| Fix | Findings above your threshold go back to the agent, then tests and review run again. |

The loop also ends when it reaches your limit for passes, time or tokens, or when it is going round in circles: the same problems twice in a row, or a change that returns to an earlier version. What happens then is your choice: keep the work and wait, put it on a `toolbox/wip-` branch, or roll the run's worktree back.

## How the test commands are found

A built-in toolbox reads the project's files to choose its setup and test commands. Nothing is run to find them, and the New run screen says where each one came from.

| Project | Commands |
|---|---|
| JavaScript and TypeScript | The `typecheck`, `type-check` or `check-types` script, or `tsc --noEmit` for a TypeScript project without one. Then the `test` or `test:unit` script, run once rather than watching. Without either, Vitest or Jest if installed, or `bun test` for test files in a bun project. With no tests at all, the `build` script. |
| Rust | `cargo test`, for a crate at the root or one folder down (such as `src-tauri`). For a Tauri app, whose first build is slow, the built-in toolbox allows 30 minutes a command and 60 a run. |
| Python | pytest if the project is set up for it, else `unittest`, when there are test files. Through `uv` or Poetry when their lock file is there. |
| Go, .NET | `go test ./...`, or `dotnet build` and `dotnet test`. |
| Java | `test` with Maven or Gradle, through the project's wrapper if it has one. |
| Anything else | `make test` if the Makefile has that target. |

When the root has no project of its own, folders one level down such as `frontend` and `backend` are read. If you set a check command for the project in Settings, a built-in toolbox runs it too. If nothing is found, type the command on the New run screen.

## Options for one run

The New run screen shows what the run will use, and you can change it for that run only:

- **Quick** is one pass with the correctness reviewer. **Standard** is the toolbox as it is. **Thorough** turns on every reviewer.
- Which reviewers run, plus one more in your own words under **Also check**.
- The most passes, tokens and minutes. Leave tokens or minutes empty for no limit.
- Which findings are worth another pass.
- The agent and model for planning and for the change.
- The test commands.
- **Use my connected apps**, for a Claude implementer.

**Save as a toolbox** keeps your choices for later runs. The worst case above the Plan button follows every change.

## Your own toolbox

Open **Toolboxes**, start from a template and save a copy. You can import and export YAML there.

To share one with your team, commit it as `.toolbox/config.yaml`. [toolbox-example.yaml](toolbox-example.yaml) has every section with comments. Because that file decides which commands run on your computer, Orbit shows you its commands and instructions and asks before using it, and asks again whenever it changes.

If several apply, Orbit uses the first of these: the one you picked for the run, the project's `.toolbox/config.yaml`, the one you set for the project, the template for its language.

A misspelled or unknown key is reported, not silently skipped.

## Cost

Every pass is one coding turn plus one review for each lane that runs, on your own Claude or Codex plan. New toolboxes have four of the eight built-in lanes on: correctness, security, test coverage and codebase standards. Turn on the others where they earn their cost. After a fix, only the lanes with a finding above your threshold run again, and correctness when source files changed, unless you choose a full review.

### How many tokens

The New run screen and the plan give a range, not a promise, rounded to two figures. Tokens are counted the way a run counts them: input, output and cache writes. Opening a PR is left out, since the token limit does not cover it.

- **Low** is planning, one coding turn and one review from each reviewer.
- **High** is every pass allowed, each after the first with a fix and a new review. With a targeted re-review about half the reviewers are assumed to run again.
- On the plan screen, planning is already counted under **Used so far**, and the sizes of the files the plan names are added to **Still to come**.
- Once a project has 3 finished runs, the range comes from the middle half of what their planning, coding and reviewer calls used with the same agent. Until then it is a rough guess from built-in figures: one real run for the coding turn; planning and reviewing have not yet been measured on a real run. Dismissed runs are forgotten.

If the range reaches the token limit, Orbit says so and still lets you go ahead.

The token limit is checked between steps, so one agent turn can go past it.

While a run works, its Claude turns (writing, fixing, opening the PR) get the MCP servers set up in Orbit but not your own connectors or MCP servers, nor those that installed skill packs bring, which would add to every request. Tick **Use my connected apps** in the toolbox, or for one run, if the implementer needs them; the planner and reviewers never get them. When the run lets go of the chat, your own messages have them again. The setting does nothing for Codex: a Codex implementer always loads the MCP servers in its own configuration.

Reviewers get the diff with the content of lock files, `*.min.js`, `*.min.css` and `*.map` files left out: they are told how many lines changed and can read the file in the workspace. For lock files they also get the added lines that name a download location, up to 4 KB a file. The run's summary names the files whose content was not sent.

In the run monitor, **Where they went** splits the tokens into planning, writing and fixes, reviewing and opening the PR.

## How it differs from specification 1.1

These are deliberate. A file written for the specification still imports, and Orbit says which keys it did not use.

| Specification | Orbit | Why |
|---|---|---|
| `git.use_worktree`, `git.on_dirty_tree` | Always a separate worktree | Your checkout and unsaved work are never touched, so there is nothing to stash. Rollback affects only the run's worktree. |
| Runs saved in `.toolbox/runs/` | Saved in Orbit's own database. The plan can be copied or saved as Markdown | Files inside the repository would show up in the diff under review. |
| Seven lanes on by default | Four on, all eight available | Seven lanes over five passes can mean 35 reviews. |
| 5 passes, 250,000 tokens | 3 passes, 750,000 tokens by default. Your own values are used when set | A one-line change with four reviewers used about 360,000 tokens in a real run, so the lower limit can end an ordinary run early. |
| `command_denylist` as a safety check | Kept, but only as a guard against typos. `command_allowlist` is not used | A command can be written in many ways. The protection is trusting the project and approving its exact commands. |
| `mask_env_secrets: false` | Always masked | There is no good reason to show them. |
| `wip_branch_prefix` | Always `toolbox/wip-<run>` | |
| Repeats found by finding id | Compared by lane, file, title and severity | Reviewers start fresh each pass, so their ids change. |

For what is and isn't protected, see the [security guide](security.md#agent-toolbox-preview).
