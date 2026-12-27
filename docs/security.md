# Orbit security and data handling

## What you trust

Orbit runs as your Windows user. Treat the main window, checked-out repositories, agent CLIs, installed skills and MCP servers as trusted software. Code can edit files and launch a terminal. Setup scripts and check commands run locally. A worktree separates branches and files. It provides no operating system isolation. See [window permissions](../src-tauri/capabilities/default.json), [Code](../src-tauri/src/code/), [setup](../src-tauri/src/setup.rs), [checks](../src-tauri/src/checks.rs) and [session configuration](../src-tauri/src/lib.rs).

New installations require an access choice. Existing installations retain their settings. For company use, prefer read-only profiles for inspection and workspace write with approval rules for editing. Review rules, editable folders and tools before starting. Keep normal access for automation disabled. Rules cover requests the CLI forwards. Treat issue text, traces and reviewer messages as untrusted even with prompt labels. See [settings](../src-tauri/src/settings.rs), [approvals](../src-tauri/src/approvals.rs), [agent adapters](../src-tauri/src/agent/) and [session gates](../src-tauri/src/lib.rs).

## When data leaves the PC

- Agents receive task text, attachments, context and tool output. Their tools and providers can receive repository content. Utility tasks can send prompts to Claude or a configured endpoint. Check fallback behavior before assuming a local-only policy. See [adapters](../src-tauri/src/agent/), [utility models](../src-tauri/src/llm.rs) and [memory](../src-tauri/src/memory.rs).
- Git synchronization and GitHub operations contact configured remotes. Reviews, comments and shipping can publish content. Review remote destinations before use. See [trunk](../src-tauri/src/trunk.rs), [GitHub](../src-tauri/src/gh.rs), [reviews](../src-tauri/src/pr_review.rs) and [shipping skills](../src-tauri/shipkit/).
- Enabled [Slack](../src-tauri/src/slack.rs) and [Linear](../src-tauri/src/linear.rs) integrations read requests and can send reports or PR links back. [Voice downloads](../src-tauri/src/voice/models.rs) contact model hosts. [Avatars](../src-tauri/tauri.conf.json) may load from GitHub.
- Leave [phone access](../src-tauri/src/remote/mod.rs) and [Orbit MCP](../src-tauri/src/mcp_server.rs) off unless required. The phone service binds all IPv4 interfaces and paired devices can read events and send tasks. [Expo notifications](../src-tauri/src/remote/push.rs) can include workspace names and status. MCP listens on loopback and bearer holders can read data and start turns. [Configured MCP tools](../src-tauri/src/mcp.rs) and [execution targets](../src-tauri/src/targets.rs) have separate trust boundaries.

## Storage and removal

[Startup](../src-tauri/src/lib.rs) uses the Orbit home (normally ~/.orbit, overridable with ORBIT_HOME). [SQLite](../src-tauri/src/db.rs) retains conversations, settings and workspace history. Upgrades keep three snapshots. [DPAPI](../src-tauri/src/secrets.rs) protects selected settings under the current Windows account. Transcripts, [attachments](../src-tauri/src/images.rs), worktrees and [generated MCP configuration](../src-tauri/src/mcp.rs) can contain readable sensitive data. Protect the entire directory. [Diagnostics](../src-tauri/src/diagnostics.rs) keep fixed event labels and timestamps. Review [HTML exports](../src-tauri/src/run_export.rs) before sharing.

To remove local data, first preserve uncommitted work, revoke devices and tokens, stop agents and close Orbit. Remove managed worktrees through Git, then remove the verified Orbit home including backups and any separate exports. Clear WebView site storage for [local preferences](../src/lib/theme.ts). This leaves external repositories, provider records, CLI credentials and copies held elsewhere for separate removal. See [workspace lifecycle](../src-tauri/src/lib.rs), [Git operations](../src-tauri/src/git.rs) and [mobile revocation](../src-tauri/src/remote/mod.rs).

The [release workflow](../.github/workflows/release.yml) generates [a lockfile inventory and SHA-256 checksums](../scripts/sbom.ts). The inventory includes optional and build packages. Checksums alone cannot authenticate the publisher.
