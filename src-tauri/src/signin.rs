//! Whether Claude Code and Codex are signed in, and the way back in when they are not.
//!
//! The CLIs' own status commands are asked (local, no model call). An expired session that cannot be
//! refreshed can still be reported as signed in, so the last sign-in failure per agent is remembered
//! too, until a call succeeds, a sign-in succeeds or the user says to try again. Anything that cannot
//! be told (old CLI, timeout, API key or other provider) is `Unknown` and never blocks.
//! Orbit never sees credentials: signing in is the CLI's own login in a terminal window.

use crate::agent::{self, AgentKind};
use crate::{relock, AppState, CmdResult};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SignIn {
    SignedIn,
    SignedOut,
    Unknown,
}

/// Longest a status command may take.
#[cfg(not(test))]
const CHECK_LIMIT: std::time::Duration = std::time::Duration::from_secs(8);

pub fn name(kind: AgentKind) -> &'static str {
    kind.provider().name
}

/// What the window looks for to offer a sign-in (`lib/signin.ts`).
pub fn signed_out_message(kind: AgentKind) -> String {
    format!("{} is signed out. Sign in, then try again.", name(kind))
}

pub fn is_signed_out_message(text: &str) -> bool {
    text.contains(" is signed out. Sign in, then try again.")
}

/// Does an agent's failure mean it needs signing in? The one classifier for chat turns, Toolbox calls
/// and background calls. `lib/signin.ts` has the same words.
pub fn is_auth_failure(text: &str) -> bool {
    // The CLIs' own phrases: a bare "oauth" or "authenticate" also turns up in MCP and proxy errors.
    const WORDS: [&str; 9] = [
        "failed to authenticate", "oauth session expired", "oauth token", "not logged in", "run /login", "invalid api key", "codex login",
        "authentication_error", "401 unauthorized",
    ];
    if is_signed_out_message(text) {
        return true;
    }
    let text = text.to_lowercase();
    WORDS.iter().any(|w| text.contains(w))
}

// ---- remembered failures ----

/// Keyed by Orbit's home folder, so separate app instances (tests) do not see each other's.
fn failures() -> std::sync::MutexGuard<'static, HashSet<(PathBuf, &'static str)>> {
    static FAILED: OnceLock<Mutex<HashSet<(PathBuf, &'static str)>>> = OnceLock::new();
    relock(FAILED.get_or_init(Default::default))
}

fn remembered(home: &Path, kind: AgentKind) -> bool {
    failures().contains(&(home.to_path_buf(), name(kind)))
}

pub fn forget(home: &Path, kind: AgentKind) {
    failures().remove(&(home.to_path_buf(), name(kind)));
}

/// How a call to `kind` ended. Success clears a remembered failure; only a sign-in failure sets one.
pub fn note(home: &Path, kind: AgentKind, outcome: Result<(), &str>) {
    match outcome {
        Ok(()) => forget(home, kind),
        Err(error) if is_auth_failure(error) => {
            failures().insert((home.to_path_buf(), name(kind)));
        }
        Err(_) => {}
    }
}

/// A chat turn that ended. Remote workspaces and local models do not use this computer's sign-in.
pub fn note_turn(home: &Path, ws: &crate::db::Workspace, is_error: bool, error: Option<&str>, interrupted: bool) {
    let Some(kind) = AgentKind::parse(&ws.agent) else { return };
    if ws.target_id.is_some() || ws.model.as_deref().and_then(agent::local_model).is_some() {
        return;
    }
    if is_error {
        note(home, kind, Err(error.unwrap_or_default()));
    } else if !interrupted {
        note(home, kind, Ok(()));
    }
}

/// The first of `agents` whose last call failed for want of a sign-in.
pub fn blame(home: &Path, agents: &[AgentKind]) -> Option<AgentKind> {
    agents.iter().copied().find(|k| remembered(home, *k) && !other_provider(*k))
}

// ---- status ----

/// An API key or another provider: the CLI's own sign-in does not decide whether calls work.
fn other_provider(kind: AgentKind) -> bool {
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    if cfg!(test) {
        return false;
    }
    match kind {
        AgentKind::Claude => ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].into_iter().any(set),
        AgentKind::Codex => {
            let home = std::env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| {
                std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(|h| PathBuf::from(h).join(".codex"))
            });
            let config = home.and_then(|h| std::fs::read_to_string(h.join("config.toml")).ok()).unwrap_or_default();
            ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"].into_iter().any(set) || custom_codex_provider(&config)
        }
        _ => kind.provider().key_vars.iter().any(|k| set(k)),
    }
}

/// Codex's own config names another provider, or gives one a key of its own from the environment.
fn custom_codex_provider(config: &str) -> bool {
    let mut providers = false;
    config.lines().map(str::trim).any(|line| {
        if let Some(table) = line.strip_prefix('[') {
            providers = table.starts_with("model_providers");
            return false;
        }
        let Some((key, value)) = line.split_once('=') else { return false };
        let key = key.trim();
        let dotted = key.starts_with("model_providers.");
        (key == "model_provider" && toml_value(value) != "openai")
            || (dotted && key.ends_with(".env_key"))
            || ((providers || dotted) && (key == "env_key" || toml_value(value).starts_with('{') && value.contains("env_key")))
    })
}

/// A value without its quotes or trailing comment.
fn toml_value(value: &str) -> &str {
    let value = value.trim();
    match value.chars().next() {
        Some(quote @ ('"' | '\'')) => value[1..].split(quote).next().unwrap_or_default(),
        _ => value.split('#').next().unwrap_or_default().trim(),
    }
}

/// `claude auth status` prints JSON, and exits 1 when signed out.
pub fn parse_claude_status(output: &str) -> SignIn {
    let json = output.find('{').zip(output.rfind('}')).filter(|(a, b)| a < b).map(|(a, b)| &output[a..=b]);
    let Some(v) = json.and_then(|j| serde_json::from_str::<Value>(j).ok()) else { return SignIn::Unknown };
    let provider_other = v["apiProvider"].as_str().is_some_and(|p| p != "firstParty");
    let api_key = v["authMethod"].as_str().is_some_and(|m| m.starts_with("api_key")) || v["apiKeySource"].is_string();
    if provider_other || api_key {
        return SignIn::Unknown;
    }
    match v["loggedIn"].as_bool() {
        Some(true) => SignIn::SignedIn,
        Some(false) => SignIn::SignedOut,
        None => SignIn::Unknown,
    }
}

/// `codex login status` says "Logged in using ..." or "Not logged in".
pub fn parse_codex_status(success: bool, output: &str) -> SignIn {
    let text = output.to_lowercase();
    if text.contains("not logged in") {
        SignIn::SignedOut
    } else if success && text.contains("logged in") {
        SignIn::SignedIn
    } else {
        SignIn::Unknown
    }
}

/// `agy login --status` exits 0 when signed in and 1 when not. Versions before it had `login` complain
/// about the argument, which says nothing about the account.
pub fn parse_antigravity_status(success: bool, output: &str) -> SignIn {
    let text = output.to_lowercase();
    if success {
        SignIn::SignedIn
    } else if ["unknown", "unrecognized", "not defined", "usage:", "unexpected"].iter().any(|w| text.contains(w)) {
        SignIn::Unknown
    } else {
        SignIn::SignedOut
    }
}

/// Runs `bin args` with a short limit; (success, stdout and stderr).
#[cfg(not(test))]
async fn run(home: &Path, bin: &'static str, args: &[&str]) -> Option<(bool, String)> {
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let cwd = home.to_path_buf();
    // Finding the CLI the first time runs it, so this is off the async threads.
    let mut cmd = tauri::async_runtime::spawn_blocking(move || agent::process::command(bin, &args, &cwd)).await.ok()?.ok()?;
    cmd.stdin(std::process::Stdio::null());
    let child = agent::process::spawn(&mut cmd).ok()?;
    let out = tokio::time::timeout(CHECK_LIMIT, child.wait_with_output()).await.ok()?.ok()?;
    let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    Some((out.status.success(), text))
}

#[cfg(not(test))]
async fn probe(home: &Path, kind: AgentKind) -> SignIn {
    match kind {
        AgentKind::Claude => {
            // A CLI too old to know `auth` would read it as a prompt and call the model. `--help` never does.
            static KNOWS_AUTH: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            use std::sync::atomic::Ordering::Relaxed;
            if !KNOWS_AUTH.load(Relaxed) {
                let help = run(home, "claude", &["auth", "status", "--help"]).await;
                if !help.is_some_and(|(ok, text)| ok && text.to_lowercase().contains("authentication status")) {
                    return SignIn::Unknown;
                }
                KNOWS_AUTH.store(true, Relaxed);
            }
            run(home, "claude", &["auth", "status"]).await.map_or(SignIn::Unknown, |(_, text)| parse_claude_status(&text))
        }
        AgentKind::Codex => run(home, "codex", &["login", "status"]).await.map_or(SignIn::Unknown, |(ok, text)| parse_codex_status(ok, &text)),
        AgentKind::Antigravity => run(home, "agy", &["login", "--status"]).await.map_or(SignIn::Unknown, |(ok, text)| parse_antigravity_status(ok, &text)),
        // No command that only reports it is documented; a start that needs a sign-in says so.
        AgentKind::Grok => SignIn::Unknown,
    }
}

/// Tests never run a real CLI: they say what each home's answers.
#[cfg(test)]
pub fn fake_status(home: &Path, kind: AgentKind, status: SignIn) {
    relock(fakes()).insert((home.to_path_buf(), name(kind)), status);
}

#[cfg(test)]
fn fakes() -> &'static Mutex<std::collections::HashMap<(PathBuf, &'static str), SignIn>> {
    static FAKES: OnceLock<Mutex<std::collections::HashMap<(PathBuf, &'static str), SignIn>>> = OnceLock::new();
    FAKES.get_or_init(Default::default)
}

#[cfg(test)]
async fn probe(home: &Path, kind: AgentKind) -> SignIn {
    relock(fakes()).get(&(home.to_path_buf(), name(kind))).copied().unwrap_or(SignIn::Unknown)
}

/// What the CLI says, overruled by a remembered failure when it claims to be signed in.
pub async fn status(home: &Path, kind: AgentKind) -> SignIn {
    if other_provider(kind) {
        return SignIn::Unknown;
    }
    match probe(home, kind).await {
        SignIn::SignedIn if remembered(home, kind) => SignIn::SignedOut,
        other => other,
    }
}

// ---- signing in ----

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInStart {
    /// A terminal window is running the login.
    pub opened: bool,
    /// What to run by hand where Orbit cannot open one.
    pub command: &'static str,
}

/// The raw arguments for a `cmd` that opens a new console, waits for the login in it and passes on
/// whether it worked. The pause after a good login names Windows' own `timeout` (Git's may be first on
/// PATH) and its exit code is not used. `file` is the CLI's file name only and runs from its own folder, so no path,
/// spaces or otherwise, is ever read by `cmd`. A failed login keeps the window open to be read.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_login_args(file: &str, kind: AgentKind) -> Option<String> {
    if file.is_empty() || !file.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
        return None;
    }
    let args = kind.provider().login_args;
    Some(format!(
        "/D /C start \"Orbit sign in\" /WAIT \"%ComSpec%\" /D /S /C \".\\{file} {args} && (echo Signed in. & %SystemRoot%\\System32\\timeout.exe /t 5 & exit 0) || (pause & exit 1)\""
    ))
}

#[cfg(windows)]
fn open_login(app_state: &AppState, kind: AgentKind) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let cli = agent::process::resolve(kind.provider().bin).map_err(crate::err)?;
    let (Some(dir), Some(file)) = (cli.parent(), cli.file_name().and_then(|f| f.to_str())) else {
        return Err("Orbit could not tell where the CLI is installed.".into());
    };
    let args = windows_login_args(file, kind).ok_or("Orbit could not run the CLI's file by name.")?;
    let mut cmd = std::process::Command::new("cmd");
    cmd.raw_arg(args)
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(0x0800_0000);
    for key in agent::process::host_env_keys() {
        cmd.env_remove(key);
    }
    let mut child = agent::process::spawn_std(&mut cmd).map_err(|e| format!("Could not open a terminal: {e}"))?;
    let state = app_state.clone();
    std::thread::spawn(move || {
        if child.wait().is_ok_and(|s| s.success()) {
            forget(&state.home, kind);
            state.restart_idle_sessions();
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn agent_sign_in_state(state: State<'_, AppState>, agent: AgentKind) -> CmdResult<SignIn> {
    Ok(status(&state.home, agent).await)
}

#[tauri::command]
pub async fn agent_sign_in(state: State<'_, AppState>, agent: AgentKind) -> CmdResult<SignInStart> {
    let command = agent.provider().login_command;
    #[cfg(windows)]
    {
        let state = state.inner().clone();
        tauri::async_runtime::spawn_blocking(move || open_login(&state, agent)).await.map_err(crate::err)??;
        Ok(SignInStart { opened: true, command })
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Ok(SignInStart { opened: false, command })
    }
}

/// "I've signed in, try again": signing in can happen outside Orbit.
#[tauri::command]
pub fn agent_sign_in_retry(state: State<AppState>, agent: AgentKind) {
    forget(&state.home, agent);
    // A chat's running process may still hold the old sign-in.
    state.restart_idle_sessions();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_in_failures_are_told_from_other_failures() {
        for text in [
            "Failed to authenticate: OAuth session expired and could not be refreshed",
            "Invalid API key · Please run /login",
            "Not logged in · Please run /login",
            "unexpected status 401 Unauthorized\nRun `codex login` in a terminal",
        ] {
            assert!(is_auth_failure(text), "{text}");
        }
        for text in [
            "Overloaded", "usage limit reached", "error in src/auth/login.ts", "", "MCP server github requires OAuth",
            "could not authenticate with proxy",
        ] {
            assert!(!is_auth_failure(text), "{text}");
        }
    }

    #[test]
    fn claude_status_is_read_from_its_json() {
        // Shapes printed by Claude Code 2.1.358.
        let out = r#"{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty", "loginExpiresAt": null}"#;
        assert_eq!(parse_claude_status(out), SignIn::SignedOut);
        assert_eq!(parse_claude_status(r#"{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty"}"#), SignIn::SignedIn);
        let key = r#"{"loggedIn": true, "authMethod": "api_key", "apiProvider": "firstParty", "apiKeySource": "ANTHROPIC_API_KEY"}"#;
        assert_eq!(parse_claude_status(key), SignIn::Unknown);
        assert_eq!(parse_claude_status(r#"{"loggedIn": false, "apiProvider": "bedrock"}"#), SignIn::Unknown);
        for garbage in ["", "error: unknown command 'auth'", "{", "} {", "{\"loggedIn\": \"yes\"}", "[]"] {
            assert_eq!(parse_claude_status(garbage), SignIn::Unknown, "{garbage}");
        }
    }

    #[test]
    fn antigravity_status_only_trusts_an_answer_about_the_account() {
        assert_eq!(parse_antigravity_status(true, ""), SignIn::SignedIn);
        assert_eq!(parse_antigravity_status(false, "Not signed in\n"), SignIn::SignedOut);
        assert_eq!(parse_antigravity_status(false, "flag provided but not defined: -status\nUsage: agy"), SignIn::Unknown);
        assert!(is_auth_failure(&signed_out_message(AgentKind::Antigravity)));
    }

    #[test]
    fn codex_status_and_provider() {
        assert_eq!(parse_codex_status(true, "Logged in using ChatGPT\n"), SignIn::SignedIn);
        assert_eq!(parse_codex_status(false, "Not logged in\n"), SignIn::SignedOut);
        assert_eq!(parse_codex_status(false, "error: unrecognized subcommand"), SignIn::Unknown);
        assert_eq!(parse_codex_status(true, ""), SignIn::Unknown);
        assert!(custom_codex_provider("model = \"x\"\nmodel_provider = \"ollama\"\n"));
        assert!(!custom_codex_provider("model_provider = \"openai\"\nmodel_providers = 1\n"));
        for openai in [
            "model_provider = 'openai' # the default", "model_provider=openai#x", "# model_provider = \"ollama\"",
            "[model_providers.x]\nbase_url = \"http://x\"", "[mcp_servers.a]\nenv_key = \"K\"",
        ] {
            assert!(!custom_codex_provider(openai), "{openai}");
        }
        for other in [
            "model_provider = \"openai-compatible\"", "model_provider = \"openai_azure\" # openai", "[model_providers.openai]\nenv_key = \"K\"",
            "model_providers.x.env_key = \"K\"", "[model_providers]\nx = { env_key = \"K\" }",
        ] {
            assert!(custom_codex_provider(other), "{other}");
        }
    }

    #[tokio::test]
    async fn a_remembered_failure_is_cleared_and_unknown_never_blocks() {
        let home = Path::new("signin-test-home");
        let claude = AgentKind::Claude;
        note(home, claude, Err("OAuth session expired"));
        assert_eq!(status(home, claude).await, SignIn::Unknown);
        fake_status(home, claude, SignIn::SignedIn);
        assert_eq!(status(home, claude).await, SignIn::SignedOut);
        assert_eq!(blame(home, &[AgentKind::Codex, claude]), Some(claude));
        note(home, claude, Err("Overloaded"));
        assert_eq!(status(home, claude).await, SignIn::SignedOut);
        note(home, claude, Ok(()));
        assert_eq!(status(home, claude).await, SignIn::SignedIn);
    }

    #[test]
    fn the_login_command_never_carries_a_path() {
        let args = windows_login_args("claude.cmd", AgentKind::Claude).unwrap();
        assert!(args.starts_with("/D /C start \"Orbit sign in\" /WAIT \"%ComSpec%\" /D /S /C \".\\claude.cmd auth login && "), "{args}");
        assert!(args.ends_with("|| (pause & exit 1)\""), "{args}");
        // Never a bare `timeout`, and a good login exits 0 whatever the pause did.
        assert!(args.contains("& %SystemRoot%\\System32\\timeout.exe /t 5 & exit 0)") && !args.contains("&& timeout"), "{args}");
        assert!(windows_login_args("codex.exe", AgentKind::Codex).unwrap().contains(".\\codex.exe login &&"));
        for bad in ["", "a b.exe", "x&calc.exe", "..\\x.exe", "%x%.cmd"] {
            assert_eq!(windows_login_args(bad, AgentKind::Claude), None, "{bad}");
        }
    }
}
