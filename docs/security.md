# Orbit security and data handling

## What you trust

Orbit runs as your Windows user. Treat the main window, checked-out repositories, agent CLIs, installed skills and MCP servers as trusted software. Code can edit files and launch a terminal. Setup scripts and check commands run locally. A worktree separates branches and files. It provides no operating system isolation. See [window permissions](../src-tauri/capabilities/default.json), [Code](../src-tauri/src/code/), [setup](../src-tauri/src/setup.rs), [checks](../src-tauri/src/checks.rs) and [session configuration](../src-tauri/src/lib.rs).

A newly added project is untrusted until you choose **Trust project**. Until then Orbit refuses to start an agent, one-shot review or Simplify analysis in it, create or restore its worktrees, run its checks, dependency install, setup or run scripts, open a terminal in it, run Sync now, or make an attached folder inside it editable. A folder inside it follows its trust wherever it is attached. Automatic sync does not rebase its workspaces and no save points are committed. Reading and editing its files and reading Git status stay allowed. Projects added before this change are trusted. Settings > Project setup can withdraw trust, which also stops that project's agent sessions, setup and run scripts and terminals; a check already running finishes. See [trust](../src-tauri/src/trust.rs).

Code and terminals accept only folders Orbit knows: added projects, workspace worktrees, attached folders and folders picked with **Open folder**, whose native dialog is opened by Rust. The root is canonicalised and compared component by component, and paths under it may not leave it through links. This limits the Code and terminal commands, not what an agent or a shell can reach once running. Adding a project and attaching a new folder use native dialogs opened by Rust. From the window, Orbit attaches by path only a folder it already has (a project, an attached or always-attached folder, a picked folder) or one it suggested as a related project; suggestions come from the manifests of the project's sibling folders. Debug builds started with `ORBIT_HOME` also accept paths, for the end-to-end scripts.

Git reads a repository's own `.git/config`, which can name programs; a normal clone does not bring such configuration, a copied folder can. While a project is untrusted, and while it is being added, [Orbit's git calls](../src-tauri/src/git.rs) in its folders override the hooks path, config-based hooks (`hook.<name>.*`), the file system monitor, filter and merge drivers, the SSH command, credential helpers, ask-pass, editor, upload and receive pack and GPG programs and the signing key command when the repository sets them, always turn off commit, tag and push signing, refuse the `ext` and `git` protocols, do not descend into submodules, and diff without external diff or text conversion programs. Git is blocked, apart from reading refs and paths, when the repository's configuration has `include.path`, `includeIf`, `remote.<name>.vcs`, git-lfs transfer or extension programs, or another setting ending in `command`, `cmd`, `program` or `hook` that Orbit does not recognise, and when Git can't apply these overrides (older than 2.31). `git push` is refused. Your global and system settings still apply, including filters they define (for example Git LFS) that the repository's attributes select. Trusted projects run git unchanged.

What stays possible:

- Folders that belong to no project (picked with Open folder, or attached and not added as a project) have no trust decision, and git runs their configuration.
- Configuration written between Orbit reading it and running the command is not overridden. Submodules' own configuration is not examined by commands you start that enter them.
- Trust does not limit what other programs do: opening a project in an external editor follows that editor's trust rules.

Attached folders have no trust decision of their own. Changing a project's trust is a request from the Orbit window, so trust does not protect against a compromised window.

The app window is limited to its own pages: the backend refuses navigation elsewhere (`http://localhost:1420` is also the app in debug builds) and every new window, and the content security policy allows frames from `localhost` and `127.0.0.1` only. The live preview is such a frame, sandboxed to scripts, forms and its own origin, so a previewed page cannot navigate the Orbit window, open windows or dialogs, or start downloads. WebView2 can inject Tauri's JavaScript into child frames. The [capability](../src-tauri/capabilities/default.json) grants no remote origins access to Orbit commands. Keep the [preview address](../src/lib/previewAddress.ts) separate from Orbit's origin. The [development server](../vite.config.ts) also rejects framing, including after redirects. See [window setup](../src-tauri/src/lib.rs) and [preview](../src/components/PreviewPanel.tsx).

Links open only as `http` or `https`, through [one helper](../src/lib/openExternal.ts) used for agent output, PR text and terminals; the [capability](../src-tauri/capabilities/default.json) allows the window to open those addresses and to reveal a file in Explorer, not to open a file or another scheme. **Open in editor** accepts a listed editor from the window; a custom command comes from the saved setting, which the window can change.

New installations require an access choice. Existing installations retain their settings. For company use, prefer read-only profiles for inspection and workspace write with approval rules for editing. Review rules, editable folders and tools before starting. Keep normal access for automation disabled. Rules cover requests the CLI forwards. Treat issue text, traces and reviewer messages as untrusted even with prompt labels. See [settings](../src-tauri/src/settings.rs), [approvals](../src-tauri/src/approvals.rs), [agent adapters](../src-tauri/src/agent/) and [session gates](../src-tauri/src/lib.rs).

## Agent Toolbox (Preview)

A [Toolbox run](../src-tauri/src/toolbox/) starts only in a trusted project with an access choice made. It works in its own worktree, not in your checkout.

- A project's `.toolbox/config.yaml` steers the agents and can name setup, test and teardown commands that run as your Windows user. Orbit will not run it until you approve the whole parsed toolbox (guidance, instructions, review lanes, limits and commands) by hash, and asks again when any of it changes. Planning reads its guidance in the read-only planner before that approval. Commands in built-in templates and in toolboxes you saved count as yours. The command denylist only catches typos; it is not a security boundary.
- The planner and review lanes get read-only tools (Claude) or a read-only sandbox (Codex), and if files change while they read, the run fails and the worktree is put back; the changes, yours included, are first kept under `refs/orbit/toolbox-discarded/`. This does not cover permissions set in the agent's own configuration, or MCP servers set in Codex's; Claude's planner and reviewers load no MCP servers. A run's Claude writing turns get only the MCP servers set up in Orbit unless the toolbox turns on your connected apps, which the approval dialog says for a project's file; that also leaves out MCP servers that installed skill packs bring. A Codex implementer still loads the servers in its own configuration.
- Values from the worktree's `.env` files and from secret-looking environment variables (six characters or more) are masked (also in their JSON-escaped form) in command output, in what Orbit stores for the run and in the prompts Orbit builds. A `.env` entry whose name does not look secret (no `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `AUTH` and the like) is left readable when its value is only letters, a number, `true` or `false`, or a `localhost` address without a user, password or query: a secret of that shape under an ordinary name is not masked. An agent can still read a secret file itself and send its content to its provider, and the agent's own session files and your later messages are not masked.
- Repository text and lane replies are passed to agents labelled as data. That lowers the risk of prompt injection; it does not remove it. Review the diff before you ship it. A run with no findings is not proof that the change is secure.
- The token budget is checked between stages and stops a turn that reports usage past it while running. Claude and Codex sessions currently report usage when a turn ends, so a run can overshoot by a whole turn; planner and review calls also report at the end.
- Draft PR uses the normal Ship path. Commit on this computer publishes nothing.
- While you approve a plan, its summary, files, steps and risks are drawn as plain text, so nothing in them is hidden by formatting. If the markdown the implementer reads says something else than those fields, its raw source is shown too. Characters that draw nothing or reorder text are shown by their code in the plan and the approval dialog, and a toolbox command that contains one is refused. The joiners and selectors that emoji and scripts such as Arabic or Devanagari need are left alone in those places, so they can also be present, unmarked, between such characters.
- While a run is working in a chat, opening its draft PR included, messages from you or from automations, starting a new session and Ship are refused until you choose to take the run over. Automations skip or report the refusal instead of taking over. After a run is told to stop, these are refused until it has finished stopping, because stopping can end the agent and roll the worktree back.
- `/toolbox` text is a command for Orbit, not a message: sending, scheduling or queueing it for an agent is refused.
- Importing a toolbox file reads only the `.yaml` or `.yml` file you pick in the system dialog, up to 64 KB of UTF-8, into the import box. Nothing is saved until you choose Import.

## Files Orbit writes

Saving from the Code view, saving or exporting to a file you choose and storing attachments write a new `.orbit-write-*` file and rename it into place. A symbolic link is followed and its target written; the Code view still refuses links that lead outside its folder. If the rename is refused but the file itself is writable, it is overwritten in place, where a failure can leave it partly written. In a Git repository Orbit adds `.orbit-write-*` to the local `.git/info/exclude`, so a file left by a crash does not reach a commit or a diff.

## When data leaves the PC

- Agents receive task text, attachments, context and tool output. Their tools and providers can receive repository content. Utility tasks can send prompts to Claude or a configured endpoint. Check fallback behavior before assuming a local-only policy. See [adapters](../src-tauri/src/agent/), [utility models](../src-tauri/src/llm.rs) and [memory](../src-tauri/src/memory.rs).
- Git synchronization and GitHub operations contact configured remotes. Reviews, comments and shipping can publish content. Review remote destinations before use. See [trunk](../src-tauri/src/trunk.rs), [GitHub](../src-tauri/src/gh.rs), [reviews](../src-tauri/src/pr_review.rs) and [shipping skills](../src-tauri/shipkit/).
- Enabled [Slack](../src-tauri/src/slack.rs) and [Linear](../src-tauri/src/linear.rs) integrations read requests and can send reports or PR links back. [Voice downloads](../src-tauri/src/voice/models.rs) contact model hosts. [Avatars](../src-tauri/tauri.conf.json) may load from GitHub.
- [In-app updates](../src-tauri/src/updates.rs) exist only in builds compiled with an update key, and are off until Check for updates is turned on in Settings > About. While on, Orbit requests `latest.json` from this repository's GitHub releases shortly after startup, every 24 hours and on Check now. Install and restart downloads the installer that file names. GitHub and its download hosts see the request address, IP address and the updater's user agent; Orbit adds no identifier, version or workspace data. The Windows system proxy is used. Nothing installs without confirmation, only a newer version is accepted, and the installer must carry a signature from the compiled-in key for the announced version. That signature is separate from Windows code signing. Builds without a key, and the setting off, make no update request. The Releases page link opens in your browser.
- Leave [phone access](../src-tauri/src/remote/mod.rs) and [Orbit MCP](../src-tauri/src/mcp_server.rs) off unless required. The phone service binds all IPv4 interfaces and paired devices can read events and send tasks. One address can hold four connections that have not signed in; many addresses together can still fill the listener. [Expo notifications](../src-tauri/src/remote/push.rs) can include workspace names and status. MCP listens on loopback and bearer holders can read data and start turns. [Configured MCP tools](../src-tauri/src/mcp.rs) and [execution targets](../src-tauri/src/targets.rs) have separate trust boundaries.

## Storage and removal

[Startup](../src-tauri/src/lib.rs) uses the Orbit home (normally ~/.orbit, overridable with ORBIT_HOME). [SQLite](../src-tauri/src/db.rs) retains conversations, settings and workspace history. Upgrades keep three snapshots. [DPAPI](../src-tauri/src/secrets.rs) protects selected settings under the current Windows account. Transcripts, [attachments](../src-tauri/src/images.rs), worktrees and [generated MCP configuration](../src-tauri/src/mcp.rs) can contain readable sensitive data. Protect the entire directory. [Diagnostics](../src-tauri/src/diagnostics.rs) keep fixed event labels, timestamps and the source file and line of an internal error. Review [HTML exports](../src-tauri/src/run_export.rs) before sharing.

Unsent messages are kept per workspace in the window's localStorage, inside the WebView2 profile under your Windows user profile, not in the Orbit home. They are **not encrypted**, so treat anything typed into the composer, or dictated, as readable on this PC. [Drafts](../src/lib/drafts.ts) are removed when sent or emptied, when the workspace is archived or no longer exists, and when more than 30 are stored (oldest first); each is stored up to 100,000 characters. Removing the Orbit home does not remove them: clear the WebView site storage. WebView2 may keep old values in its own files for a while after removal. New chat keeps one additional unsent task in the same storage, with its project ID and the same text limit. Editing a new task replaces it. Clearing the text or successfully creating that task removes it. Orbit does not restore attachments, screenshots, or task options.

## Problem reports

**Report a problem** (Settings > About, the command palette, or a screen that failed) builds text on this PC and shows all of it. Orbit sends none of it: you copy it or save it to a file. **Open a GitHub issue** opens this project's new-issue page in your browser with a title and a line asking you to paste; the report is never put in the address. GitHub issues are public.

The [report](../src-tauri/src/problem_report.rs) holds Orbit's version and build type, the Windows version, architecture and WebView2 version, the version numbers of `claude`, `codex`, `gh` and `git`, the name of the screen and theme, how many projects and workspaces there are and how many are running, safety settings that differ from the default (by name and fixed value), the state, step, pass count, token count and reviewer statuses of the latest Toolbox run, and the last 200 lines of the diagnostics log. It has no paths, user or account names, project, repository or branch names, prompts, plans, findings or file names. The two boxes you type in are included as written, after values from your projects' `.env` files, secret-looking environment variables, common token shapes and your home folder are masked. Masking cannot recognise every secret or a name you type, so read the report first.

## Saved keys and the interface

The local model API key and MCP environment and header values are write-only for the interface. [Settings](../src-tauri/src/settings.rs) leave the backend with a blank key and `localApiKeySet`; [MCP servers](../src-tauri/src/mcp.rs) leave with a "stored value" marker, and imported values stay in the backend until saved. The saved API key is bound to the scheme, host and port it was entered for: changing them requires entering or removing the key, and it is sent only while the OpenAI-compatible provider is selected. A stored MCP value is not applied after the transport, URL, command or arguments change. The webview cannot read or write the raw settings entry.

Limits:

- MCP URLs and arguments can hold secrets and stay visible. Put secrets in environment or header values.
- Added or edited environment variables and headers do not count as a changed destination, although some (for example a proxy variable) can redirect a program that receives a stored value.
- The interface can still start terminals and commands as your Windows user, so this does not contain a compromised window.

## Secrets given to agents

- Claude reads MCP servers from a plain-text file in `~/.orbit/mcp/`, one per session, written only when a server is enabled. It is removed when the session exits or fails to start, when the workspace is archived, at exit and at the next start. A crash leaves it until then. On Unix the file mode is 0600. On Windows Orbit sets no ACL of its own: the file inherits from the Orbit home, which under your user profile admits you, SYSTEM and Administrators. An `ORBIT_HOME` elsewhere inherits that folder's permissions.
- Codex receives MCP environment and header values as `-c` command-line arguments. They are readable from the process list while the session runs, by other processes of the same user and by administrators.
- MCP servers are not sent to SSH or Docker targets.

To remove local data, first preserve uncommitted work, revoke devices and tokens, stop agents and close Orbit. Remove managed worktrees through Git, then remove the verified Orbit home including backups and any separate exports. Clear WebView site storage for [local preferences](../src/lib/theme.ts). This leaves external repositories, provider records, CLI credentials and copies held elsewhere for separate removal. See [workspace lifecycle](../src-tauri/src/lib.rs), [Git operations](../src-tauri/src/git.rs) and [mobile revocation](../src-tauri/src/remote/mod.rs).

The [release workflow](../.github/workflows/release.yml) generates [a lockfile inventory and SHA-256 checksums](../scripts/sbom.ts). The inventory includes optional and build packages. Checksums alone cannot authenticate the publisher. It also generates [the third-party licence texts](../scripts/licenses.ts), attaches them to the release and puts them in the installation folder.

## Checking a release

Each release is built by the [release workflow](../.github/workflows/release.yml) on GitHub, which attests the installer and the dependency list: a statement signed through GitHub that names the commit and workflow they came from. Check a download with the GitHub CLI:

```text
gh attestation verify Orbit_<version>_x64-setup.exe -R SGranquist13/orbit
```

It fails if the file was changed or built anywhere else. The release also has `SHA256SUMS`, `orbit.cdx.json` (every dependency and its version, in CycloneDX format) and `THIRD_PARTY_LICENSES.txt`. An attestation says where a file came from, not that the code is free of faults, and Windows does not look at it: an installer without Windows code signing still shows a SmartScreen warning. Releases made before this step was added have no attestation.

## Windows code signing

For maintainers. The [release workflow](../.github/workflows/release.yml) signs `orbit.exe` and the installer with Azure Artifact Signing when all six of these are set in the repository's GitHub Actions settings, checks both signatures and stops if either is not valid. With none it builds unsigned; with only some it fails.

- Variables: `AZURE_SIGNING_ENDPOINT` (for example `https://eus.codesigning.azure.net`), `AZURE_SIGNING_ACCOUNT` and `AZURE_SIGNING_PROFILE` (the certificate profile's name).
- Secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` of an app registration that has only the certificate profile signer role on that profile.

The private key stays with Microsoft and never reaches the repository or a runner. The client secret can sign as you until it is revoked, so give it an expiry date. A signature says who published the installer, not that it is free of faults.

## Update signing key

For maintainers. Releases carry in-app updates only when both halves of a signing key are configured in the repository's GitHub Actions settings.

1. Generate the pair once, outside the repository, with a password: `bunx tauri signer generate -w <path>/orbit-updater.key`.
2. Store the contents of `orbit-updater.key.pub` in the repository variable `ORBIT_UPDATER_PUBKEY`. It is public and is compiled into the app.
3. Store the contents of `orbit-updater.key` in the secret `TAURI_SIGNING_PRIVATE_KEY`, and its password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Back up the private key and password somewhere safe. Never commit them.

Installed copies accept only updates signed with the private key that matches their public key. Losing that key, or replacing it, strands them: their users have to install a new version by hand. With neither half set, the [release workflow](../.github/workflows/release.yml) builds without in-app updates; with only one, it fails.

Installed copies read `latest.json` from the release GitHub marks as latest. A later release published without it makes their update check fail until a signed release is latest again.
