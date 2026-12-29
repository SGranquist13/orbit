//! Where an agent (and the git/gh calls Orbit makes for its workspace) actually runs.
//! `Local` is today's spawn, untouched; `Ssh` and `Docker` wrap the same command in `ssh.exe` /
//! `docker exec -i`, so stdio still carries the same stream-json / app-server JSON-RPC and the
//! parsers do not change. Everything here is pure (argv builders, quoting, capability table) except
//! the small registry that maps a remote workspace path to its transport and `run_argv`.

use anyhow::{anyhow, Context};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::RwLock;

/// Shown whenever a local-only feature is used on a remote workspace.
pub const NOT_AVAILABLE: &str = "Not available for remote workspaces yet";

/// ssh sessions are non-interactive, so the usual user-level bin folders are not on PATH by default.
const REMOTE_PATH_PREFIX: &str = "export PATH=\"$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:/usr/local/bin:$PATH\"";

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Transport {
    /// This PC: the spawn path is exactly what it was before targets existed.
    #[default]
    Local,
    Ssh { host: String, port: Option<u16> },
    Docker { container: String },
}

/// What a workspace can do, for the capability table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feature {
    // Supported on every transport; listed so the table is complete (and tested), never refused.
    #[allow(dead_code)]
    Chat,
    #[allow(dead_code)]
    Interrupt,
    #[allow(dead_code)]
    Resume,
    #[allow(dead_code)]
    Changes,
    #[allow(dead_code)]
    Ship,
    CodeView,
    Terminal,
    Preview,
    SetupScripts,
    AutoSync,
    TurnChecks,
    LocalModels,
    SkillPacks,
    McpServers,
}

impl Transport {
    pub fn is_remote(&self) -> bool {
        !matches!(self, Transport::Local)
    }

    /// Which features a workspace on this transport supports. The Preview scope for remote targets is
    /// chat, interrupt, resume, the changes list and Ship; everything that reads the worktree from
    /// this PC's disk or starts local processes in it is refused.
    pub fn allows(&self, feature: Feature) -> bool {
        !self.is_remote() || Self::remote_allows(feature)
    }

    /// The remote half of the capability table.
    pub fn remote_allows(feature: Feature) -> bool {
        matches!(feature, Feature::Chat | Feature::Interrupt | Feature::Resume | Feature::Changes | Feature::Ship)
    }

    /// `Err("Not available for remote workspaces yet")` when `feature` is local-only and this is remote.
    pub fn require(&self, feature: Feature) -> Result<(), String> {
        if self.allows(feature) { Ok(()) } else { Err(NOT_AVAILABLE.to_string()) }
    }

    /// The program and arguments to start on this PC to run `program args` on the target, in `cwd`
    /// (a path on the target). `None` for `Local`: callers keep their own spawn path.
    pub fn exec_argv(&self, cwd: Option<&str>, program: &str, args: &[String]) -> Option<(String, Vec<String>)> {
        match self {
            Transport::Local => None,
            Transport::Ssh { host, port } => {
                let mut cmd = String::new();
                if let Some(cwd) = cwd {
                    cmd.push_str(&format!("{REMOTE_PATH_PREFIX}; cd {} && exec ", sh_path(cwd)));
                } else {
                    cmd.push_str(&format!("{REMOTE_PATH_PREFIX}; "));
                }
                cmd.push_str(&sh_quote(program));
                for a in args {
                    cmd.push(' ');
                    cmd.push_str(&sh_quote(a));
                }
                Some(test_shim("ssh", ssh_args(host, *port, &cmd)))
            }
            Transport::Docker { container } => {
                let mut a: Vec<String> = vec!["exec".into(), "-i".into()];
                if let Some(cwd) = cwd {
                    a.extend(["-w".into(), cwd.to_string()]);
                }
                a.push(container.clone());
                a.push(program.to_string());
                a.extend(args.iter().cloned());
                Some(test_shim("docker", a))
            }
        }
    }

    /// Like `exec_argv` for a shell snippet (several commands, pipes). The script runs in `sh`.
    pub fn shell_argv(&self, script: &str) -> Option<(String, Vec<String>)> {
        match self {
            Transport::Local => None,
            Transport::Ssh { host, port } => Some(test_shim("ssh", ssh_args(host, *port, &format!("{REMOTE_PATH_PREFIX}; {script}")))),
            Transport::Docker { container } => Some(test_shim(
                "docker",
                vec!["exec".into(), "-i".into(), container.clone(), "sh".into(), "-c".into(), script.to_string()],
            )),
        }
    }
}

/// Test hook, inert unless the harness sets it: `ORBIT_TEST_REMOTE_SHIM` (a Node script) stands in for
/// `ssh` / `docker` and `ORBIT_TEST_GH_SHIM` for `gh`, so e2e can run remote workspaces and PR status
/// against local fakes. The command becomes `node <script> <program> <args...>`.
pub fn test_shim(program: &str, args: Vec<String>) -> (String, Vec<String>) {
    let var = match program {
        "ssh" | "docker" => "ORBIT_TEST_REMOTE_SHIM",
        "gh" => "ORBIT_TEST_GH_SHIM",
        _ => return (program.to_string(), args),
    };
    shim_with(program, args, std::env::var(var).ok().as_deref())
}

fn shim_with(program: &str, args: Vec<String>, shim: Option<&str>) -> (String, Vec<String>) {
    match shim.map(str::trim).filter(|s| !s.is_empty()) {
        Some(script) => {
            let mut wrapped = vec![script.to_string(), program.to_string()];
            wrapped.extend(args);
            ("node".to_string(), wrapped)
        }
        None => (program.to_string(), args),
    }
}

fn ssh_args(host: &str, port: Option<u16>, remote_cmd: &str) -> Vec<String> {
    // The last two end a connection that died quietly, so a git or agent call can't wait for ever.
    let mut a: Vec<String> = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"].iter().map(|s| s.to_string()).collect();
    if let Some(p) = port {
        a.extend(["-p".into(), p.to_string()]);
    }
    a.push(host.to_string());
    a.push(remote_cmd.to_string());
    a
}

/// POSIX single-quoting: safe for any string, left bare when it has nothing the shell would touch.
pub fn sh_quote(s: &str) -> String {
    if s.is_empty() {
        return "''".into();
    }
    if s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-./=:@%+,".contains(&b)) {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Quotes a remote path, keeping a leading `~` working (the shell only expands it unquoted).
pub fn sh_path(p: &str) -> String {
    if p == "~" {
        return "\"$HOME\"".into();
    }
    match p.strip_prefix("~/") {
        Some("") => "\"$HOME\"".into(),
        Some(rest) => format!("\"$HOME\"/{}", sh_quote(rest)),
        None => sh_quote(p),
    }
}

/// Joins parts onto a remote root with `/` (never the local separator). Parts may not climb out.
pub fn join_remote(root: &str, parts: &[&str]) -> anyhow::Result<String> {
    let mut out = root.trim_end_matches('/').to_string();
    for p in parts {
        let p = p.trim_matches('/');
        if p.is_empty() {
            continue;
        }
        if p.split('/').any(|c| c == ".." || c == ".") {
            return Err(anyhow!("path escapes its root: {p}"));
        }
        out.push('/');
        out.push_str(p);
    }
    Ok(out)
}

// ---- registry: remote workspace paths -> transport ----

fn registry() -> &'static RwLock<HashMap<String, Transport>> {
    static R: std::sync::OnceLock<RwLock<HashMap<String, Transport>>> = std::sync::OnceLock::new();
    R.get_or_init(Default::default)
}

fn key(p: &str) -> String {
    p.replace('\\', "/").trim_end_matches('/').to_string()
}

/// Remembers that `path` (a workspace path on a target) is reached through `transport`. `git::exec`
/// consults this, so every git/gh call Orbit makes for the workspace follows its agent.
pub fn register(path: &str, transport: Transport) {
    if transport.is_remote() {
        registry().write().unwrap_or_else(|e| e.into_inner()).insert(key(path), transport);
    }
}

pub fn unregister(path: &str) {
    registry().write().unwrap_or_else(|e| e.into_inner()).remove(&key(path));
}

/// The transport for a workspace path; `None` for anything local (the registry is empty unless the
/// user has remote workspaces, so this is one read-lock on the local path).
pub fn lookup(path: &Path) -> Option<Transport> {
    let map = registry().read().unwrap_or_else(|e| e.into_inner());
    if map.is_empty() {
        return None;
    }
    map.get(&key(&path.to_string_lossy())).cloned()
}

pub fn is_remote_path(path: &Path) -> bool {
    lookup(path).is_some()
}

/// Refuses a local-only feature for a remote workspace path.
pub fn refuse_remote(path: &Path, feature: Feature) -> Result<(), String> {
    match lookup(path) {
        Some(t) => t.require(feature),
        None => Ok(()),
    }
}

/// Runs `program args` on this PC (windowless, stdin closed) and returns stdout. Used for the ssh /
/// docker wrappers `exec_argv` builds. Errors carry stderr.
pub fn run_argv(program: &str, args: &[String]) -> anyhow::Result<String> {
    let wrapper = program;
    let (program, args) = test_shim(program, args.to_vec());
    let (program, args) = (program.as_str(), args.as_slice());
    let mut cmd = std::process::Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for key in super::process::host_env_keys() {
        cmd.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = match super::process::spawn_std(&mut cmd).and_then(|c| c.wait_with_output()) {
        Ok(o) => o,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(anyhow!(crate::git::not_installed(program))),
        Err(e) => return Err(anyhow::Error::new(e).context(format!("{program} {}", args.join(" ")))),
    };
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let out_text = String::from_utf8_lossy(&out.stdout);
        let detail = if err.trim().is_empty() { out_text.trim().to_string() } else { err.trim().to_string() };
        let hint = fix_hint(wrapper, out.status.code(), &detail).map(|h| format!("\n{h}")).unwrap_or_default();
        return Err(anyhow!("{program} failed: {detail}{hint}"));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// What to do when `ssh` or `docker` itself could not connect. A command that failed on the target
/// keeps its own message: ssh reserves exit code 255 for its own failures.
fn fix_hint(wrapper: &str, code: Option<i32>, detail: &str) -> Option<&'static str> {
    let has = |words: &[&str]| words.iter().any(|w| detail.contains(w));
    match wrapper {
        "ssh" if code != Some(255) => None,
        "ssh" if has(&["Host key verification failed"]) => Some("Connect once with ssh in a terminal to check the host's key, then try again."),
        "ssh" if has(&["Permission denied"]) => Some("The SSH target refused the sign-in. Make sure ssh to it works in a terminal without a password prompt."),
        "ssh" => Some("Orbit couldn't reach the SSH target. Check its host and port in Settings, and that ssh to it works in a terminal."),
        "docker" if has(&["Cannot connect to the Docker daemon", "error during connect", "daemon is not running", "docker_engine", "dockerDesktopLinuxEngine"]) => Some("Start Docker Desktop, then try again."),
        _ => None,
    }
}

/// Runs a shell snippet on the target and returns its stdout.
pub fn run_script(t: &Transport, script: &str) -> anyhow::Result<String> {
    let (prog, args) = t.shell_argv(script).ok_or_else(|| anyhow!("not a remote transport"))?;
    run_argv(&prog, &args).with_context(|| "remote command failed")
}

// ---- target validation ----

/// What the user typed for a target (the fields that depend on its kind are optional).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TargetInput {
    pub kind: String,
    pub name: String,
    pub ssh_host: Option<String>,
    pub ssh_port: Option<u16>,
    pub docker_image: Option<String>,
    pub remote_root: Option<String>,
}

fn safe_token(s: &str, extra: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c) || extra.contains(c))
}

/// Checks a target before it is saved. Hosts and images become argv elements of `ssh` / `docker`,
/// so anything that could be read as an option or contains whitespace is refused.
pub fn validate_target(t: &TargetInput) -> Result<(), String> {
    if t.name.trim().is_empty() {
        return Err("Give the target a name".into());
    }
    match t.kind.as_str() {
        "ssh" => {
            let host = t.ssh_host.as_deref().unwrap_or("").trim();
            if host.is_empty() {
                return Err("Enter an SSH host (an alias from ~/.ssh/config or user@host)".into());
            }
            if !safe_token(host, "@:[]") {
                return Err("The SSH host may only contain letters, digits and . _ - @ : []".into());
            }
            if t.ssh_port == Some(0) {
                return Err("The SSH port must be between 1 and 65535".into());
            }
            let root = t.remote_root.as_deref().unwrap_or("").trim();
            if root.is_empty() {
                return Err("Enter the folder on the host where repositories live (for example ~/orbit)".into());
            }
            if !(root.starts_with('/') || root == "~" || root.starts_with("~/")) {
                return Err("The remote folder must be absolute or start with ~/".into());
            }
            if root.split('/').any(|c| c == "..") {
                return Err("The remote folder may not contain ..".into());
            }
        }
        "docker" => {
            let image = t.docker_image.as_deref().unwrap_or("").trim();
            if image.is_empty() {
                return Err("Enter a Docker image".into());
            }
            if !safe_token(image, "/:@") {
                return Err("The Docker image may only contain letters, digits and . _ - / : @".into());
            }
            if let Some(root) = t.remote_root.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
                if !root.starts_with('/') || root.split('/').any(|c| c == "..") {
                    return Err("The folder inside the container must be an absolute path".into());
                }
            }
        }
        other => return Err(format!("Unknown target kind: {other}")),
    }
    Ok(())
}

// ---- agent probe ----

/// The shell snippet that reports which tools a target has; output is split on the `@@` markers.
pub const PROBE_SCRIPT: &str = "git --version 2>&1; echo @@claude; claude --version 2>&1; echo @@codex; codex --version 2>&1";

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub git: Option<String>,
    pub claude: Option<String>,
    pub codex: Option<String>,
}

/// Reads `PROBE_SCRIPT` output. A tool counts as found only when `--version` identifies it (the same
/// identity rules `process::resolve` applies locally, run on the target's output).
pub fn parse_probe(out: &str) -> ProbeReport {
    let mut sections = out.split("@@");
    let git_part = sections.next().unwrap_or("");
    let mut report = ProbeReport { git: git_part.lines().map(str::trim).find(|l| l.starts_with("git version")).map(String::from), ..Default::default() };
    for part in sections {
        let (name, body) = part.split_once('\n').unwrap_or((part, ""));
        match name.trim() {
            "claude" if super::process::claude_version_ok(body) => report.claude = body.lines().map(str::trim).find(|l| l.contains("(Claude Code)")).map(String::from),
            "codex" if super::process::codex_version_ok(body) => {
                report.codex = body.lines().map(str::trim).find(|l| l.to_ascii_lowercase().starts_with("codex-cli")).map(String::from)
            }
            _ => {}
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ssh() -> Transport {
        Transport::Ssh { host: "devbox".into(), port: None }
    }

    #[test]
    fn test_shim_wraps_only_when_a_script_is_set() {
        let args = vec!["-T".to_string(), "host".to_string()];
        assert_eq!(shim_with("ssh", args.clone(), None), ("ssh".to_string(), args.clone()));
        assert_eq!(shim_with("ssh", args.clone(), Some("  ")), ("ssh".to_string(), args.clone()));
        let (prog, wrapped) = shim_with("docker", args.clone(), Some("shim.mjs"));
        assert_eq!(prog, "node");
        assert_eq!(wrapped, vec!["shim.mjs".to_string(), "docker".into(), "-T".into(), "host".into()]);
        assert_eq!(test_shim("git", args.clone()), ("git".to_string(), args));
    }

    #[test]
    fn quoting_survives_spaces_quotes_and_shell_metacharacters() {
        assert_eq!(sh_quote("plain-1.2/x"), "plain-1.2/x");
        assert_eq!(sh_quote("my repo"), "'my repo'");
        assert_eq!(sh_quote("it's"), "'it'\\''s'");
        assert_eq!(sh_quote(""), "''");
        for nasty in ["a; rm -rf /", "$(whoami)", "`id`", "a && b", "a\nb", "~root", "*", "a\"b"] {
            let q = sh_quote(nasty);
            assert!(q.starts_with('\'') && q.ends_with('\''), "{nasty} -> {q}");
        }
        assert_eq!(sh_path("~/orbit/my repo"), "\"$HOME\"/'orbit/my repo'");
        assert_eq!(sh_path("~"), "\"$HOME\"");
        assert_eq!(sh_path("/srv/my repo"), "'/srv/my repo'");
    }

    #[test]
    fn connection_failures_say_what_to_fix() {
        assert!(fix_hint("ssh", Some(255), "git@host: Permission denied (publickey).").unwrap().contains("refused the sign-in"));
        assert!(fix_hint("ssh", Some(1), "git@github.com: Permission denied (publickey).").is_none());
        assert!(fix_hint("docker", Some(1), "Cannot connect to the Docker daemon").unwrap().contains("Docker Desktop"));
        assert!(fix_hint("docker", Some(1), "No such image").is_none());
    }

    #[test]
    fn ssh_command_cds_into_the_path_and_quotes_every_argument() {
        let args: Vec<String> = ["-p", "--append-system-prompt", "it's a \"prompt\" with $VARS; and spaces"].iter().map(|s| s.to_string()).collect();
        let (prog, a) = ssh().exec_argv(Some("~/orbit/worktrees/my repo/x"), "claude", &args).unwrap();
        assert_eq!(prog, "ssh");
        assert_eq!(&a[..3], ["-T", "-o", "BatchMode=yes"]);
        assert!(a.contains(&"ServerAliveInterval=15".to_string()) && !a.iter().any(|x| x.contains("StrictHostKeyChecking")));
        assert_eq!(a[a.len() - 2], "devbox");
        let remote = a.last().unwrap();
        // One argv element carries the whole remote command; nothing outside the quotes is user text.
        assert!(remote.contains("cd \"$HOME\"/'orbit/worktrees/my repo/x' && exec claude -p --append-system-prompt 'it'\\''s a \"prompt\" with $VARS; and spaces'"), "{remote}");
        assert_eq!(a.iter().filter(|s| s.contains("claude")).count(), 1);
        let (_, with_port) = Transport::Ssh { host: "me@box".into(), port: Some(2222) }.exec_argv(None, "git", &["status".into()]).unwrap();
        assert!(with_port.windows(2).any(|w| w == ["-p", "2222"]));
        assert!(with_port.last().unwrap().ends_with("; git status"));
    }

    #[test]
    fn docker_exec_passes_argv_without_a_shell() {
        let t = Transport::Docker { container: "orbit-abc".into() };
        let args: Vec<String> = vec!["app-server".into(), "-c".into(), "x y".into()];
        let (prog, a) = t.exec_argv(Some("/work/my repo"), "codex", &args).unwrap();
        assert_eq!(prog, "docker");
        assert_eq!(a, ["exec", "-i", "-w", "/work/my repo", "orbit-abc", "codex", "app-server", "-c", "x y"]);
        let (_, s) = t.shell_argv("a; b").unwrap();
        assert_eq!(s, ["exec", "-i", "orbit-abc", "sh", "-c", "a; b"]);
    }

    #[test]
    fn local_has_no_wrapper() {
        assert!(Transport::Local.exec_argv(Some("/x"), "claude", &[]).is_none());
        assert!(Transport::Local.shell_argv("true").is_none());
        assert!(!Transport::Local.is_remote());
    }

    #[test]
    fn remote_paths_join_with_forward_slashes_and_refuse_escapes() {
        assert_eq!(join_remote("~/orbit/", &["worktrees", "repo", "fix-1"]).unwrap(), "~/orbit/worktrees/repo/fix-1");
        assert_eq!(join_remote("/", &["a"]).unwrap(), "/a");
        assert_eq!(join_remote("/work", &["", "/x/"]).unwrap(), "/work/x");
        assert!(join_remote("/work", &[".."]).is_err());
        assert!(join_remote("/work", &["a/../b"]).is_err());
    }

    #[test]
    fn capability_table() {
        for f in [Feature::Chat, Feature::Interrupt, Feature::Resume, Feature::Changes, Feature::Ship] {
            assert!(ssh().allows(f));
            assert!(Transport::Docker { container: "c".into() }.allows(f));
        }
        for f in [Feature::CodeView, Feature::Terminal, Feature::Preview, Feature::SetupScripts, Feature::AutoSync, Feature::TurnChecks, Feature::LocalModels, Feature::SkillPacks, Feature::McpServers] {
            assert!(!ssh().allows(f), "{f:?}");
            assert_eq!(ssh().require(f).unwrap_err(), NOT_AVAILABLE);
            assert!(Transport::Local.allows(f));
        }
    }

    #[test]
    fn registry_routes_only_registered_paths() {
        let p = "/home/me/orbit-test-registry/worktrees/r/x";
        assert!(lookup(Path::new(p)).is_none());
        register(p, ssh());
        assert_eq!(lookup(Path::new(&format!("{p}/"))), Some(ssh()));
        assert!(refuse_remote(Path::new(p), Feature::CodeView).is_err());
        assert!(refuse_remote(Path::new(p), Feature::Changes).is_ok());
        assert!(lookup(Path::new("/home/me/orbit-test-registry/other")).is_none());
        register("C:/local/never", Transport::Local); // local is never recorded
        assert!(lookup(Path::new("C:/local/never")).is_none());
        unregister(p);
        assert!(lookup(Path::new(p)).is_none());
    }

    fn input(kind: &str) -> TargetInput {
        TargetInput { kind: kind.into(), name: "t".into(), ssh_host: Some("devbox".into()), ssh_port: None, docker_image: Some("node:22".into()), remote_root: Some(if kind == "docker" { "/work" } else { "~/orbit" }.into()) }
    }

    #[test]
    fn target_validation() {
        assert!(validate_target(&input("ssh")).is_ok());
        assert!(validate_target(&TargetInput { remote_root: None, ..input("docker") }).is_ok());
        assert!(validate_target(&TargetInput { remote_root: Some("/work".into()), ..input("docker") }).is_ok());
        let bad_host = |h: &str| validate_target(&TargetInput { ssh_host: Some(h.into()), ..input("ssh") }).is_err();
        assert!(bad_host(""));
        assert!(bad_host("-oProxyCommand=evil"));
        assert!(bad_host("a b"));
        assert!(bad_host("host;ls"));
        assert!(!bad_host("me@dev-box.example.com"));
        assert!(validate_target(&TargetInput { ssh_port: Some(0), ..input("ssh") }).is_err());
        assert!(validate_target(&TargetInput { remote_root: Some("relative/dir".into()), ..input("ssh") }).is_err());
        assert!(validate_target(&TargetInput { remote_root: Some("/srv/../etc".into()), ..input("ssh") }).is_err());
        assert!(validate_target(&TargetInput { name: " ".into(), ..input("ssh") }).is_err());
        assert!(validate_target(&TargetInput { docker_image: Some("--privileged".into()), ..input("docker") }).is_err());
        assert!(validate_target(&TargetInput { docker_image: Some("ghcr.io/acme/dev:1.2@sha256".into()), ..input("docker") }).is_ok());
        assert!(validate_target(&TargetInput { remote_root: Some("work".into()), ..input("docker") }).is_err());
        assert!(validate_target(&TargetInput { remote_root: Some("~/orbit".into()), ..input("docker") }).is_err());
        assert!(validate_target(&input("ftp")).is_err());
    }

    #[test]
    fn probe_report_requires_the_real_clis() {
        let out = "git version 2.43.0\n@@claude\n2.1.295 (Claude Code)\n@@codex\n0.2.3\n";
        let r = parse_probe(out);
        assert_eq!(r.git.as_deref(), Some("git version 2.43.0"));
        assert_eq!(r.claude.as_deref(), Some("2.1.295 (Claude Code)"));
        assert!(r.codex.is_none(), "an unrelated `codex` package is not Codex");
        let r = parse_probe("bash: git: command not found\n@@claude\nbash: claude: command not found\n@@codex\ncodex-cli 0.160.0\n");
        assert_eq!((r.git, r.claude), (None, None));
        assert_eq!(r.codex.as_deref(), Some("codex-cli 0.160.0"));
    }

    /// Opt-in: `ORBIT_TEST_SSH_HOST=localhost` runs a command through the real ssh wrapper.
    #[test]
    #[ignore]
    fn live_ssh_round_trip() {
        let Ok(host) = std::env::var("ORBIT_TEST_SSH_HOST") else { return };
        let t = Transport::Ssh { host, port: None };
        let out = run_script(&t, PROBE_SCRIPT).expect("ssh probe");
        eprintln!("{out}");
        assert!(parse_probe(&out).git.is_some(), "git on the host: {out}");
        let (p, a) = t.exec_argv(Some("~"), "echo", &["a b".into()]).unwrap();
        assert_eq!(run_argv(&p, &a).unwrap().trim(), "a b");
    }

    /// Opt-in: `ORBIT_TEST_DOCKER_IMAGE=<image with git>` starts a throwaway container and runs through it.
    #[test]
    #[ignore]
    fn live_docker_round_trip() {
        let Ok(image) = std::env::var("ORBIT_TEST_DOCKER_IMAGE") else { return };
        let name = format!("orbit-test-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        run_argv("docker", &["run".into(), "-d".into(), "--name".into(), name.clone(), "--entrypoint".into(), "sleep".into(), image, "600".into()]).expect("docker run");
        let t = Transport::Docker { container: name.clone() };
        let result = std::panic::catch_unwind(|| {
            let (p, a) = t.exec_argv(Some("/tmp"), "echo", &["a b".into()]).unwrap();
            assert_eq!(run_argv(&p, &a).unwrap().trim(), "a b");
        });
        let _ = run_argv("docker", &["rm".into(), "-f".into(), name]);
        result.unwrap();
    }
}
