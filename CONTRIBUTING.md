# Contributing

Thanks for looking. Orbit is a personal project that is now public; issues and focused pull requests are welcome.

## Prerequisites

- [Bun](https://bun.sh)
- Rust (stable, MSVC) and the Visual Studio C++ build tools (x64). Visual Studio 2022 is the tested version; `scripts/cargo.cmd` and `scripts/tauri.cmd` find it (or use `VCVARS` / an existing `cl.exe`).
- `git`, and for the Ship/Issues features `gh`. Claude Code and/or Codex only if you want to run real agents.

## Working on the UI without agents

```
bun install
bun run dev      # http://localhost:1420, fake backend in src/lib/mock.ts
```

Most UI work can be done and checked here. Run the real app with `bun run app`.

## Branches and releases

Open pull requests against **`next`**, the integration branch for the coming release. `main` only moves when a release is cut, so it always matches the latest download. If your change is user-facing, add a line under `## Unreleased` in [CHANGELOG.md](CHANGELOG.md).

## Checks before a pull request

```
bunx tsc --noEmit
scripts\cargo.cmd test        # or `cargo test` in src-tauri with the MSVC toolchain on PATH
bun run check:guards          # clippy, including the db-lock reentrancy lint
```

The e2e suites (`bun run e2e`, `bun run e2e:github`) use real agents and cost model usage; they are maintainer-only. If you change a user-facing feature, describe how you checked it.

## Using AI coding agents
If you use coding agents, [AGENTS.md](AGENTS.md) is the project brief written for them (rules, conventions, where to look), and the "Working with Codex" section of [CLAUDE.md](CLAUDE.md) explains how to hand work to Codex. Agents' changes go through the same checks and e2e as yours.

## Commits

Use conventional commit messages (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`), one logical change per commit.

## Conventions

- **Colour is reserved for function.** The chrome is greyscale (dark "Void", light "Paper"); hue only means something: working, done, error, warning, merged. No decorative colour.
- **All UI text is Inter.** JetBrains Mono only for literal code. Restrained weights, small radii, 1.5px borders.
- Use theme tokens (`bg-panel`, `text-mute`, `border-line-strong`, ...), never raw hex in components.
- Every new action gets a command palette entry; frequent ones get a shortcut.
- Every behaviour should be adjustable in Settings; no dead toggles.
- `src/lib/ipc.ts` mirrors the Rust types (serde camelCase); keep them in sync.
- Agent output is normalised into `AgentEvent` in Rust; the UI never sees agent-specific shapes. Parsers are tested against recorded fixtures in `src-tauri/tests/fixtures`: record a real stream first, then fix the parser.
- Never call a helper that locks `db()` while already holding it (`std::sync::Mutex` is not reentrant); `bun run check:guards` catches the common forms.
- Update [FEATURES.md](FEATURES.md) when you build or change a feature. Features have no per-feature status; the [README](README.md#experimental) says that Orbit as a whole is experimental.

More background is in [docs/architecture.md](docs/architecture.md) and [docs/traps.md](docs/traps.md).
