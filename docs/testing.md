# Testing

| Layer | Command | Needs |
|---|---|---|
| Types | `bunx tsc --noEmit` | nothing |
| UI unit | `bun test` | nothing |
| UI build | `bun run build` | nothing |
| Rust | `scripts\cargo.cmd test` (from bash: `cmd //c "scripts\\cargo.cmd test"`) | Windows, MSVC, CMake, LLVM |
| Lints | `bun run check:guards` | same as Rust |
| Real app | `bun run e2e` with `bun run dev` running | logged-in agents, model usage |
| Real GitHub | `bun run e2e:github` | `gh` login and a sandbox repo |

## Command and agent tests without the app

`src-tauri/src/agent_tests/` calls the real commands and `on_agent_event` on Tauri's mock runtime, so no window, account or model is needed. `codex.rs` runs whole turns against `scripts/fakes/codex-app-server.mjs` (needs `node`; without it those tests print `SKIPPED`), and `trust_gates.rs` checks that each way of running something refuses an untrusted project. A working folder holding `fake-codex.json` is what makes a test build start the fake instead of `codex`. `acp.rs` does the same for the agents that speak the Agent Client Protocol, with `scripts/fakes/acp-agent.mjs` and `fake-acp.json` in place of `agy` and `grok`. Import `AppHandle` from `crate`, not `tauri`, or the test build will not compile.

## Running part of the e2e suite

- `bun run e2e:list` lists every step with its tags.
- The `installer` label on a pull request builds a test installer, then `scripts/installer-check.mjs` installs the previous release and that build over it on GitHub's Windows machine. It checks that the window opens and that sample data survives the upgrade, without agents or accounts.
- `node scripts/e2e.mjs --group <tag>` runs one feature and what it depends on. `--group fake` covers Linear, Slack, local models, SSH, Docker and the phone with fakes from `scripts/fakes/`, no accounts needed.
- `node scripts/e2e.mjs --from <step>` resumes after a failure.
- `node scripts/e2e.mjs <step>` runs a single step.

Steps are catalogued in `scripts/e2e-steps.mjs` and `scripts/e2e-github-steps.mjs`; a new step needs a catalog entry with tags and explicit needs.

## Details

- `bun run e2e` — drives the **real** desktop app (debug build + `bun run dev` running) via WebView2 remote debugging, with real agents in a scratch repo under `<os tmpdir>/orbit-e2e` (isolated `ORBIT_HOME`; override with a path arg, which must be outside any git repo: the harness checks). Add a step to `scripts/e2e.mjs` for every user-facing feature. **Keep e2e cheap:** every Claude turn uses `model: "haiku"` (and any model setting a step touches, e.g. `simplifyModel`, is set to haiku for the step), prompts are one-line tasks with a one-word or one-sentence answer, and no step needs more than one or two agent turns. Run it as a background command and watch the log (a `Monitor` grep for `✗|steps passed|EXIT`): that costs no model use. A Haiku runner works for one-shot runs but is poor at waiting on a 20-minute job. Diagnose and fix separately; the e2e state db (`<tmp>/orbit-e2e/home/state.db`, table `events`) holds each workspace's events for post-mortems.
- `bun run e2e:github` — opt-in GitHub e2e (Ship, CI, merge, Fix checks, issues, write-ticket, preflight) against a private sandbox repo (`ORBIT_GH_SANDBOX`, required unless gh is logged in as the maintainer; the sandbox's CI fails if a `FAIL` file exists). Creates and closes real PRs/issues there.
- Live Rust tests against real agent CLIs: add `-- --include-ignored`.
