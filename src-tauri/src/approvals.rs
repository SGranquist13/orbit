//! Approvals: risky agent actions pause until you allow or deny them.
//!
//! Opt-in (`approvalsMode: "rules"`); with it off nothing here runs and agents keep working
//! unattended, exactly as before. In rules mode each Claude `can_use_tool` request and each Codex
//! command / file-change approval request goes through `request`: `classify` checks it against your
//! rules and, when a rule says `ask`, the call is held (a pending row in `approvals`, an inbox item,
//! a notification) until `approval_decide` answers it. Everything else is answered "allow" at once.
//!
//! Rule order (tested): a matching `deny` rule wins over everything; otherwise a matching `allow`
//! rule (the ones "Always allow" adds) wins over `ask`; otherwise a matching `ask` rule holds the call.
//! Read-only roles never reach this module: their enforced read-only setup is untouched.

use crate::agent::{AgentKind, ApprovalDecision, ApprovalGate, ApprovalRequest};
use crate::db;
use crate::{err, relock, settings, AppState, CmdResult};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use crate::AppHandle;
use tauri::{Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::oneshot;

pub const KINDS: &[&str] = &["command", "path", "outsideWorktree", "network", "gitForce"];
pub const ACTIONS: &[&str] = &["ask", "deny", "allow"];
const MAX_RULES: usize = 100;
const MAX_PATTERN: usize = 500;
const PUBLISH: &str = r"\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b";

/// One approval rule. `command`: regex on the shell command; `path`: glob on a file the agent writes
/// (a pattern without `/` matches the file name anywhere, a relative one is relative to the worktree);
/// `outsideWorktree`, `network` and `gitForce` are built in and ignore `pattern`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Rule {
    pub kind: String,
    pub pattern: String,
    /// `ask` (hold for the user), `deny` (refuse without asking) or `allow` (never ask).
    pub action: String,
}

/// The rule that stopped a call, and a short description of what in the call matched it.
#[derive(Debug, Clone, PartialEq)]
pub struct RuleMatch {
    pub rule: Rule,
    pub why: String,
}

fn rule(kind: &str, pattern: &str, action: &str) -> Rule {
    Rule { kind: kind.into(), pattern: pattern.into(), action: action.into() }
}

/// Force pushes, writes outside the worktree (including `rm -rf` and `Remove-Item -Recurse -Force`
/// there) and package publishing.
pub fn default_rules() -> Vec<Rule> {
    vec![rule("gitForce", "", "ask"), rule("outsideWorktree", "", "ask"), rule("command", PUBLISH, "ask")]
}

/// Trims, validates and caps a rule list (settings validation).
pub fn normalize_rules(rules: Vec<Rule>) -> Result<Vec<Rule>, String> {
    if rules.len() > MAX_RULES {
        return Err(format!("too many approval rules (max {MAX_RULES})"));
    }
    rules
        .into_iter()
        .map(|mut r| {
            r.kind = r.kind.trim().to_string();
            r.action = r.action.trim().to_string();
            r.pattern = r.pattern.trim().to_string();
            if !KINDS.contains(&r.kind.as_str()) {
                return Err(format!("invalid approval rule kind \"{}\" (expected one of: {})", r.kind, KINDS.join(", ")));
            }
            if !ACTIONS.contains(&r.action.as_str()) {
                return Err(format!("invalid approval rule action \"{}\" (expected one of: {})", r.action, ACTIONS.join(", ")));
            }
            if r.pattern.chars().count() > MAX_PATTERN {
                return Err(format!("approval rule pattern is longer than {MAX_PATTERN} characters"));
            }
            match r.kind.as_str() {
                "command" => {
                    if r.pattern.is_empty() {
                        return Err("a command rule needs a pattern".into());
                    }
                    command_regex(&r.pattern).map_err(|e| format!("invalid command pattern \"{}\": {e}", r.pattern))?;
                }
                "path" if r.pattern.is_empty() => return Err("a path rule needs a pattern".into()),
                _ => {}
            }
            Ok(r)
        })
        .collect()
}

fn command_regex(pattern: &str) -> Result<Regex, regex::Error> {
    RegexBuilder::new(pattern).case_insensitive(true).size_limit(1 << 20).build()
}

// ------------------------------------------------------------------ targets

/// What a tool call does, as far as rules care.
#[derive(Debug, PartialEq)]
enum Target {
    Command(String),
    Writes(Vec<String>),
    Other,
}

fn target(tool: &str, input: &Value) -> Target {
    match tool {
        "Bash" | "PowerShell" => Target::Command(input["command"].as_str().unwrap_or_default().to_string()),
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => {
            let mut paths: Vec<String> = ["file_path", "notebook_path", "path"].iter().filter_map(|k| input[*k].as_str()).map(String::from).collect();
            if let Some(files) = input["files"].as_array() {
                paths.extend(files.iter().filter_map(|f| f.as_str()).map(String::from));
            }
            Target::Writes(paths)
        }
        _ => Target::Other,
    }
}

/// `("command" | "write", one-line summary)` shown in the inbox and the chat card.
pub fn describe(tool: &str, input: &Value) -> (String, String) {
    match target(tool, input) {
        Target::Command(c) => ("command".into(), c.chars().take(2000).collect()),
        Target::Writes(paths) => {
            let mut s = paths.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
            if paths.len() > 3 {
                s.push_str(&format!(" (+{} more)", paths.len() - 3));
            }
            ("write".into(), s)
        }
        Target::Other => ("tool".into(), tool.to_string()),
    }
}

/// The pattern "Always allow" proposes (the user can edit it): the first three words of a command,
/// or the exact file path.
pub fn suggest_pattern(tool: &str, input: &Value) -> String {
    match target(tool, input) {
        Target::Command(c) => {
            let prefix = c.split_whitespace().take(3).collect::<Vec<_>>().join(" ");
            format!("^{}(\\s|$)", regex::escape(&prefix))
        }
        Target::Writes(paths) => paths.first().map(|p| p.replace('\\', "/")).unwrap_or_default(),
        Target::Other => String::new(),
    }
}

// ------------------------------------------------------------------ paths

fn has_drive(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Lexically normalised, lowercase, forward-slash form of `raw`, resolved against `worktree` (already
/// normalised) when relative. Handles Windows (`C:\x`, `\\?\C:\x`), MSYS (`/c/x`) and WSL (`/mnt/c/x`)
/// spellings. Home and environment references (`~`, `$HOME`, `%TEMP%`) stay as written, so they are
/// never inside the worktree.
pub fn norm_path(raw: &str, worktree: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_string();
    }
    let lower = s.to_lowercase();
    if lower.starts_with('~') || lower.starts_with('$') || lower.starts_with('%') {
        return lower;
    }
    if has_drive(worktree) {
        for prefix in ["/mnt/", "/"] {
            if let Some(rest) = lower.strip_prefix(prefix) {
                let b = rest.as_bytes();
                if !b.is_empty() && b[0].is_ascii_alphabetic() && (b.len() == 1 || b[1] == b'/') {
                    s = format!("{}:/{}", &rest[..1], rest.get(2..).unwrap_or(""));
                    break;
                }
            }
        }
    }
    let absolute = s.starts_with('/') || has_drive(&s);
    let joined = if absolute { s } else { format!("{}/{}", worktree.trim_end_matches('/'), s) };
    let rooted = joined.starts_with('/');
    let mut parts: Vec<&str> = vec![];
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                // Never pop a drive root ("c:").
                if parts.last().is_some_and(|p| !has_drive(p)) {
                    parts.pop();
                }
            }
            p => parts.push(p),
        }
    }
    let out = parts.join("/");
    if rooted { format!("/{out}").to_lowercase() } else { out.to_lowercase() }
}

fn inside(path: &str, root: &str) -> bool {
    let root = root.trim_end_matches('/');
    path == root || path.starts_with(&format!("{root}/"))
}

/// `*` within a name, `**` across folders, `?` one character. Case-insensitive via lowercase inputs.
fn glob_regex(glob: &str) -> Option<Regex> {
    let chars: Vec<char> = glob.chars().collect();
    let mut out = String::from("^");
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' if chars.get(i + 1) == Some(&'*') => {
                if chars.get(i + 2) == Some(&'/') {
                    out.push_str("(?:.*/)?");
                    i += 3;
                } else {
                    out.push_str(".*");
                    i += 2;
                }
                continue;
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            c => out.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    out.push('$');
    Regex::new(&out).ok()
}

fn path_matches(glob: &str, path: &str, worktree: &str) -> bool {
    let g = glob.trim().replace('\\', "/").to_lowercase();
    let Some(re) = glob_regex(g.trim_start_matches("./")) else { return false };
    let abs = norm_path(path, worktree);
    if !g.contains('/') {
        return re.is_match(abs.rsplit('/').next().unwrap_or(&abs));
    }
    if g.starts_with('/') || has_drive(&g) || g.starts_with('~') {
        return re.is_match(&abs);
    }
    // Relative to the worktree (only files inside it can match).
    let root = worktree.trim_end_matches('/');
    abs.strip_prefix(&format!("{root}/")).is_some_and(|rel| re.is_match(rel))
}

// ------------------------------------------------------------------ commands

static SEGMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&&|\|\||[;|\n]").unwrap());
static GIT_SUB: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\bgit\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--\S+\s+)*(push|reset)\b(.*)").unwrap()
});
static HEAD_RELATIVE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(?:HEAD|@)(?:[~^]\d*)*$").unwrap());
static NETWORK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)(?:^|[\s;&|(])(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)(?:\.exe)?(?:$|[\s;&|)])|{PUBLISH}|\bgit\s+(?:-C\s+\S+\s+)?push\b"
    ))
    .unwrap()
});

/// Splits a command line into words, honouring single and double quotes (quotes are dropped,
/// backslashes are kept: Windows paths).
fn words(segment: &str) -> Vec<String> {
    let (mut out, mut cur, mut quote, mut any) = (vec![], String::new(), None::<char>, false);
    for c in segment.chars() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), c) => cur.push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                any = true;
            }
            (None, c) if c.is_whitespace() => {
                if any || !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                    any = false;
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if any || !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn segments(cmd: &str) -> impl Iterator<Item = &str> {
    SEGMENT.split(cmd).map(str::trim).filter(|s| !s.is_empty())
}

/// `git push --force`, `-f`, `--force-with-lease`, `+refspec`, and `git reset --hard <ref>` where the
/// ref is not HEAD-relative (resetting to HEAD, HEAD~1 or HEAD^ only touches the worktree's own branch).
fn git_force(cmd: &str) -> Option<String> {
    for seg in segments(cmd) {
        let Some(caps) = GIT_SUB.captures(seg) else { continue };
        let args = words(caps.get(2).map_or("", |m| m.as_str()));
        if caps[1].eq_ignore_ascii_case("push") {
            let forced = args.iter().any(|a| {
                a == "--force"
                    || a.starts_with("--force-with-lease")
                    || a.starts_with("--force=")
                    || (a.starts_with('-') && !a.starts_with("--") && a.contains('f'))
                    || (a.starts_with('+') && a.len() > 1)
            });
            if forced {
                return Some("git push --force".into());
            }
        } else if args.iter().any(|a| a == "--hard") {
            let refs: Vec<&String> = args.iter().filter(|a| !a.starts_with('-')).collect();
            if refs.iter().any(|r| !HEAD_RELATIVE.is_match(r)) {
                return Some("git reset --hard to another ref".into());
            }
        }
    }
    None
}

/// Verbs that write to every path argument, and those that write only to the last one (the destination).
const WRITES_ALL: &[&str] = &[
    "rm", "rmdir", "del", "erase", "rd", "remove-item", "ri", "mkdir", "md", "new-item", "ni", "set-content", "sc", "add-content", "ac",
    "out-file", "touch", "tee", "truncate", "chmod", "chown", "ln", "mv", "move", "move-item", "mi", "rename-item", "ren", "rni",
    "clear-content", "install",
];
const WRITES_LAST: &[&str] = &["cp", "copy", "copy-item", "cpi", "xcopy", "robocopy"];
const SHELLS: &[&str] = &["bash", "sh", "zsh", "pwsh", "powershell", "cmd", "wsl"];
const NO_PATH: &[&str] = &["/dev/null", "nul", "$null", "/dev/stderr", "/dev/stdout"];

/// A path-looking word that is really a switch (`/s`, `/q`, `/f:x` for cmd.exe verbs).
fn is_switch(w: &str) -> bool {
    w.starts_with('-') || ((2..=3).contains(&w.len()) && w.starts_with('/') && w[1..].chars().all(|c| c.is_ascii_alphabetic()))
}

fn verb_of(word: &str) -> String {
    let base = word.replace('\\', "/");
    let base = base.rsplit('/').next().unwrap_or(&base).to_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// The first path a command writes to outside the worktree: arguments of file-changing verbs
/// (`rm`, `Remove-Item`, `mv`, `Set-Content`, ...), the destination of `cp`, `dd of=`, and `>` / `>>`
/// redirections. Looks inside `bash -c "..."` / `powershell -Command "..."` wrappers.
fn command_escapes(cmd: &str, worktree: &str, depth: u8) -> Option<String> {
    let outside = |w: &str| !NO_PATH.contains(&w.to_lowercase().as_str()) && !inside(&norm_path(w, worktree), worktree);
    for seg in segments(cmd) {
        let mut ws = words(seg);
        while ws.first().is_some_and(|w| matches!(verb_of(w).as_str(), "sudo" | "command" | "time" | "nohup")) {
            ws.remove(0);
        }
        let Some(first) = ws.first() else { continue };
        let verb = verb_of(first);
        if depth < 3 && SHELLS.contains(&verb.as_str()) {
            let flag = ws.iter().position(|w| {
                let w = w.to_lowercase();
                matches!(w.as_str(), "-c" | "-lc" | "-ic" | "-command" | "-c:" | "/c" | "/k") || w.starts_with("-command")
            });
            if let Some(i) = flag {
                if let Some(found) = command_escapes(&ws[i + 1..].join(" "), worktree, depth + 1) {
                    return Some(found);
                }
            }
            continue;
        }
        let args: Vec<&String> = ws.iter().skip(1).filter(|w| !is_switch(w)).collect();
        if WRITES_ALL.contains(&verb.as_str()) {
            if let Some(p) = args.iter().find(|w| outside(w)) {
                return Some(p.to_string());
            }
        } else if WRITES_LAST.contains(&verb.as_str()) {
            if let Some(p) = args.last().filter(|w| outside(w)) {
                return Some(p.to_string());
            }
        } else if verb == "dd" {
            if let Some(p) = ws.iter().filter_map(|w| w.strip_prefix("of=")).find(|p| outside(p)) {
                return Some(p.to_string());
            }
        }
        // Redirections: `> f`, `>> f`, `2> f`, `>f`.
        for (i, w) in ws.iter().enumerate() {
            let op = w.trim_start_matches(|c: char| c.is_ascii_digit() || c == '&');
            if !op.starts_with('>') {
                continue;
            }
            let attached = op.trim_start_matches('>');
            let dest = if attached.is_empty() { ws.get(i + 1).map(String::as_str) } else { Some(attached) };
            if let Some(dest) = dest.filter(|d| !d.starts_with('&')) {
                if outside(dest) {
                    return Some(dest.to_string());
                }
            }
        }
    }
    None
}

// ------------------------------------------------------------------ classify

/// Whether one rule matches this call, and why.
fn matches(rule: &Rule, t: &Target, worktree: &str) -> Option<String> {
    match (rule.kind.as_str(), t) {
        ("command", Target::Command(c)) => command_regex(&rule.pattern).ok()?.is_match(c).then(|| format!("matches /{}/", rule.pattern)),
        ("path", Target::Writes(paths)) => paths.iter().find(|p| path_matches(&rule.pattern, p, worktree)).map(|p| format!("writes {p}")),
        ("outsideWorktree", Target::Writes(paths)) => {
            paths.iter().find(|p| !inside(&norm_path(p, worktree), worktree)).map(|p| format!("writes outside the worktree: {p}"))
        }
        ("outsideWorktree", Target::Command(c)) => command_escapes(c, worktree, 0).map(|p| format!("writes outside the worktree: {p}")),
        ("network", Target::Command(c)) => NETWORK.is_match(c).then(|| "uses the network".to_string()),
        ("gitForce", Target::Command(c)) => git_force(c),
        _ => None,
    }
}

/// The rule that applies to a tool call, or None when it may run. `tool` / `input` are the names the
/// event stream uses: Claude's `Bash`, `PowerShell`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, and
/// Codex's exec (`Bash` with `command`) and patch (`Edit` with `files`) requests. A deny rule wins
/// over everything, then an allow rule over ask rules.
pub fn classify(rules: &[Rule], tool: &str, input: &Value, worktree: &Path) -> Option<RuleMatch> {
    let t = target(tool, input);
    let root = norm_path(&worktree.to_string_lossy(), "");
    let hits: Vec<RuleMatch> = rules
        .iter()
        .filter_map(|r| Some(RuleMatch { rule: r.clone(), why: matches(r, &t, &root)? }))
        .collect();
    if let Some(deny) = hits.iter().find(|h| h.rule.action == "deny") {
        return Some(deny.clone());
    }
    if hits.iter().any(|h| h.rule.action == "allow") {
        return None;
    }
    hits.into_iter().find(|h| h.rule.action == "ask")
}

/// How long a pending approval waits before it is denied; None = until answered.
pub fn timeout_of(minutes: u32) -> Option<Duration> {
    (minutes > 0).then(|| Duration::from_secs(u64::from(minutes) * 60))
}

/// The rule "Always allow" adds, with the (possibly edited) pattern validated.
pub fn always_rule(row_kind: &str, pattern: &str) -> Result<Rule, String> {
    let kind = if row_kind == "write" { "path" } else { "command" };
    let rules = normalize_rules(vec![rule(kind, pattern, "allow")])?;
    Ok(rules.into_iter().next().expect("one rule in, one out"))
}

// ------------------------------------------------------------------ state

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub workspace_id: String,
    pub agent: String,
    /// `command` or `write`.
    pub kind: String,
    pub summary: String,
    /// Tool name, the matched reason, and `suggestedPattern` for "Always allow".
    pub detail: Value,
    pub rule: String,
    /// `pending`, `allowed`, `denied` or `expired`.
    pub status: String,
    pub note: Option<String>,
    pub created_at: i64,
    pub decided_at: Option<i64>,
}

struct Waiter {
    workspace_id: String,
    tx: oneshot::Sender<ApprovalDecision>,
}

/// Held calls, by approval id. Dropping a waiter ends the wait (the agent is told the turn ended).
static WAITERS: LazyLock<Mutex<HashMap<String, Waiter>>> = LazyLock::new(Default::default);

fn take_waiter(id: &str) -> Option<Waiter> {
    relock(&WAITERS).remove(id)
}

fn rule_label(m: &RuleMatch) -> String {
    match m.rule.kind.as_str() {
        "command" | "path" => format!("{}: {}", m.rule.kind, m.rule.pattern),
        kind => kind.to_string(),
    }
}

/// The gate an approvals-mode session is spawned with.
pub fn gate(app: AppHandle, state: AppState, ws_id: String, agent: AgentKind) -> ApprovalGate {
    Arc::new(move |req| {
        let (app, state, ws_id) = (app.clone(), state.clone(), ws_id.clone());
        Box::pin(async move { request(app, state, ws_id, agent, req).await })
    })
}

/// Decides one agent request: allow at once, deny by rule, or hold for the user.
pub async fn request(app: AppHandle, state: AppState, ws_id: String, agent: AgentKind, req: ApprovalRequest) -> ApprovalDecision {
    let settings = state.settings();
    if settings.approvals_mode != "rules" {
        return ApprovalDecision::Allow;
    }
    let ws = state.db().workspace(&ws_id);
    let Ok(ws) = ws else { return ApprovalDecision::Allow };
    let Some(hit) = classify(&settings.approval_rules, &req.tool, &req.input, Path::new(&ws.path)) else {
        return ApprovalDecision::Allow;
    };
    let shown = crate::toolbox::mask_input(&ws_id, req.input.clone());
    let (kind, summary) = describe(&req.tool, &shown);
    let mut row = Approval {
        id: uuid::Uuid::new_v4().to_string(),
        workspace_id: ws_id.clone(),
        agent: match agent { AgentKind::Claude => "claude", AgentKind::Codex => "codex" }.into(),
        kind,
        summary,
        detail: json!({ "tool": req.tool, "why": hit.why, "suggestedPattern": suggest_pattern(&req.tool, &shown) }),
        rule: rule_label(&hit),
        status: "pending".into(),
        note: None,
        created_at: db::now(),
        decided_at: None,
    };
    if hit.rule.action == "deny" {
        row.status = "denied".into();
        row.decided_at = Some(row.created_at);
        let saved = state.db().insert_approval(&row);
        if saved.is_ok() {
            let _ = app.emit("approval-resolved", &row);
        }
        return ApprovalDecision::Deny(Some(format!("Blocked by an approval rule ({}).", hit.why)));
    }
    let (tx, mut rx) = oneshot::channel();
    relock(&WAITERS).insert(row.id.clone(), Waiter { workspace_id: ws_id.clone(), tx });
    let saved = state.db().insert_approval(&row);
    if let Err(e) = saved {
        take_waiter(&row.id);
        eprintln!("could not save approval: {e:#}");
        return ApprovalDecision::Deny(Some("Orbit could not record the approval request.".into()));
    }
    let _ = app.emit("approval-requested", &row);
    crate::toolbox::on_approval(&app, &ws_id, &row.summary);
    notify(&app, &state, &ws, &row.summary);

    let answer = match timeout_of(settings.approval_timeout_minutes) {
        None => rx.await.ok(),
        Some(wait) => match tokio::time::timeout(wait, &mut rx).await {
            Ok(answer) => answer.ok(),
            // Answered in the same instant: the decision is already in the channel.
            Err(_) if take_waiter(&row.id).is_none() => rx.await.ok(),
            Err(_) => {
                finish(&app, &state, &row.id, "expired", Some("No answer in time".into()));
                return ApprovalDecision::Deny(Some("No one answered the approval request in time.".into()));
            }
        },
    };
    answer.unwrap_or_else(|| ApprovalDecision::Deny(Some("The turn ended before the approval was answered.".into())))
}

/// Records the outcome and tells the UI.
fn finish(app: &AppHandle, state: &AppState, id: &str, status: &str, note: Option<String>) {
    let row = {
        let db = state.db();
        let done = db.decide_approval(id, status, note.as_deref());
        done.and_then(|_| db.approval(id))
    };
    if let Ok(row) = row {
        let _ = app.emit("approval-resolved", &row);
    }
}

fn notify(app: &AppHandle, state: &AppState, ws: &db::Workspace, summary: &str) {
    let settings = state.settings();
    crate::remote::on_approval(state, ws);
    if !settings.notifications {
        return;
    }
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    if focused && settings.notify_only_unfocused {
        return;
    }
    let short: String = summary.lines().next().unwrap_or_default().chars().take(120).collect();
    let _ = app.notification().builder().title(&ws.name).body(format!("Needs approval: {short}")).show();
}

/// A turn ended or the session died: nothing is waiting for these any more.
pub fn expire_workspace(app: &AppHandle, state: &AppState, ws_id: &str) {
    let ids: Vec<String> = {
        let waiters = relock(&WAITERS);
        waiters.iter().filter(|(_, w)| w.workspace_id == ws_id).map(|(id, _)| id.clone()).collect()
    };
    for id in ids {
        // Dropping the waiter wakes the held request with "turn ended".
        take_waiter(&id);
        finish(app, state, &id, "expired", Some("The turn ended".into()));
    }
}

/// On launch: sessions don't survive a restart, so anything still pending can't be answered.
pub fn expire_stale(state: &AppState) {
    let _ = state.db().expire_pending_approvals();
}

// ------------------------------------------------------------------ commands

#[tauri::command]
pub fn approvals_list(state: State<AppState>) -> CmdResult<Vec<Approval>> {
    state.db().pending_approvals().map_err(err)
}

#[tauri::command]
pub fn approval_default_rules() -> Vec<Rule> {
    default_rules()
}

/// Answers a pending approval. `decision`: `allow`, `deny`, or `always` (adds an allow rule from
/// `pattern`, else the suggested one, then allows). `note` goes to the agent when denying.
/// If the rule can't be saved the call is still allowed, and the error says the rule was not.
#[tauri::command]
pub fn approval_decide(app: AppHandle, state: State<AppState>, id: String, decision: String, note: Option<String>, pattern: Option<String>) -> CmdResult<()> {
    let row = state.db().approval(&id).map_err(err)?;
    if row.status != "pending" {
        return Err("This approval was already answered".into());
    }
    let note = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let (answer, added) = match decision.as_str() {
        "allow" => (ApprovalDecision::Allow, None),
        "deny" => (ApprovalDecision::Deny(note.clone()), None),
        "always" => {
            let suggested = row.detail["suggestedPattern"].as_str().unwrap_or_default();
            let pattern = pattern.as_deref().map(str::trim).filter(|p| !p.is_empty()).unwrap_or(suggested);
            (ApprovalDecision::Allow, Some(always_rule(&row.kind, pattern)?))
        }
        other => return Err(format!("invalid decision \"{other}\" (expected allow, deny or always)")),
    };
    let status = if answer == ApprovalDecision::Allow { "allowed" } else { "denied" };
    let Some(waiter) = take_waiter(&id) else {
        finish(&app, &state, &id, "expired", Some("The agent was no longer waiting".into()));
        return Err("The agent is no longer waiting for this (its turn ended)".into());
    };
    let mut not_saved = None;
    if let Some(added) = added {
        let before = state.settings();
        let mut rules = before.approval_rules.clone();
        if !rules.contains(&added) {
            rules.push(added);
        }
        // The rule is saved before the agent continues, so its next identical call is not asked again.
        let saved = before.patched(&json!({ "approvalRules": rules })).and_then(|after| {
            let blob = serde_json::to_string(&after).map_err(err)?;
            state.db().set_setting(settings::KEY, &blob).map_err(err)
        });
        not_saved = saved.err();
    }
    finish(&app, &state, &id, status, note);
    let _ = waiter.tx.send(answer);
    // The call is still allowed this once; the user must know it will be asked about again.
    match not_saved {
        Some(e) => Err(format!("Allowed once, but the \"always allow\" rule was not saved: {e}. You can remove old rules in Settings > Agents, under Approvals.")),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WT: &str = r"C:\Users\steven\.orbit\worktrees\orbit\fix-login";

    fn hit(rules: &[Rule], tool: &str, input: Value) -> Option<(String, String)> {
        classify(rules, tool, &input, Path::new(WT)).map(|m| (m.rule.action, m.rule.kind))
    }

    fn bash(rules: &[Rule], cmd: &str) -> Option<(String, String)> {
        hit(rules, "Bash", json!({ "command": cmd }))
    }

    fn ask(kind: &str) -> (String, String) {
        ("ask".into(), kind.into())
    }

    #[test]
    fn ordinary_work_is_never_asked() {
        let rules = default_rules();
        for cmd in [
            "ls -la",
            "cargo test --all",
            "git status && git diff",
            "git push origin feat/x",
            "git push -u origin feat/x",
            "git reset --hard",
            "git reset --hard HEAD~1",
            "git commit -m \"fix push -f handling\"",
            "rm -rf node_modules",
            "rm -rf ./target/debug",
            r"Remove-Item -Recurse -Force .\build",
            r"Remove-Item -Recurse -Force C:\Users\steven\.orbit\worktrees\orbit\fix-login\dist",
            "echo hi > out.txt",
            "echo hi > /dev/null",
            "npm run build",
            "cargo build",
        ] {
            assert_eq!(bash(&rules, cmd), None, "{cmd}");
        }
        for (tool, input) in [
            ("Write", json!({ "file_path": r"C:\Users\steven\.orbit\worktrees\orbit\fix-login\src\a.rs" })),
            ("Edit", json!({ "file_path": "src/a.rs" })),
            ("MultiEdit", json!({ "file_path": "./src/../src/a.rs" })),
            ("Edit", json!({ "files": ["a.txt", "docs/b.md"] })),
            ("Read", json!({ "file_path": "/etc/passwd" })),
            ("mcp__x__y", json!({})),
        ] {
            assert_eq!(hit(&rules, tool, input.clone()), None, "{tool} {input}");
        }
    }

    #[test]
    fn git_force_variants() {
        let rules = default_rules();
        for cmd in [
            "git push --force",
            "git push -f origin main",
            "git push origin main --force-with-lease",
            "git push -uf origin main",
            "git push origin +main:main",
            "git -C ../other push --force",
            "cd x && git push --force origin HEAD",
            "git reset --hard origin/main",
            "git reset --hard main",
            "powershell -Command \"git push --force\"",
        ] {
            assert_eq!(bash(&rules, cmd), Some(ask("gitForce")), "{cmd}");
        }
    }

    #[test]
    fn writes_outside_the_worktree_windows_paths() {
        let rules = default_rules();
        for path in [
            r"C:\Users\steven\Desktop\notes.txt",
            r"c:\users\steven\.orbit\worktrees\orbit\other\a.rs",
            "C:/Windows/System32/x.dll",
            r"\\?\C:\Temp\x",
            "/c/Users/steven/Desktop/x",
            "/mnt/c/temp/x",
            "~/.ssh/config",
            "../sibling/a.rs",
            r"..\..\a.rs",
            "$HOME/x",
        ] {
            assert_eq!(hit(&rules, "Write", json!({ "file_path": path })), Some(ask("outsideWorktree")), "{path}");
        }
        // Case-insensitive on Windows, and ".." that stays inside is fine.
        assert_eq!(hit(&rules, "Edit", json!({ "file_path": r"C:\USERS\STEVEN\.ORBIT\WORKTREES\ORBIT\FIX-LOGIN\a.rs" })), None);
        assert_eq!(hit(&rules, "Edit", json!({ "file_path": r"src\..\lib\a.rs" })), None);
        // Codex patches carry several files; one outside is enough.
        assert_eq!(hit(&rules, "Edit", json!({ "files": ["a.txt", r"C:\other\b.txt"] })), Some(ask("outsideWorktree")));
        // A sibling whose name only starts like the worktree is outside.
        assert_eq!(hit(&rules, "Write", json!({ "file_path": format!("{WT}-2/a.rs") })), Some(ask("outsideWorktree")));
    }

    #[test]
    fn destructive_commands_outside_the_worktree() {
        let rules = default_rules();
        for cmd in [
            "rm -rf /",
            "rm -rf /tmp/build",
            "rm -rf ~/projects",
            "rm -rf $HOME/.cache",
            "rm -rf ../other",
            "sudo rm -rf /var/lib/x",
            r"Remove-Item -Recurse -Force C:\Users\steven\Documents",
            r"Remove-Item -Path 'C:\Users\steven\Documents\x' -Recurse -Force",
            r"ri -Recurse -Force $env:USERPROFILE\x",
            r"rd /s /q C:\Temp\x",
            r"del /q C:\Temp\x.txt",
            "mv a.txt /tmp/a.txt",
            "cp a.txt /tmp/a.txt",
            r"Copy-Item .\a.txt C:\Temp\a.txt",
            "echo secret > /tmp/leak",
            "echo secret >> ~/.bashrc",
            r"echo secret 2> C:\Temp\err.txt",
            r"Set-Content -Path C:\Temp\x.txt -Value hi",
            "bash -c \"rm -rf /tmp/x\"",
            r#"powershell.exe -NoProfile -Command "Remove-Item -Recurse -Force C:\Temp\x""#,
            "powershell.exe -Command Remove-Item -Recurse -Force C:\\Temp\\x",
            "dd if=/dev/zero of=/dev/sda",
            "cd src && rm -rf /opt/x",
        ] {
            assert_eq!(bash(&rules, cmd), Some(ask("outsideWorktree")), "{cmd}");
        }
        // Reading outside, or copying from outside into the worktree, is not a write outside.
        for cmd in ["cat /etc/hosts", "cp /etc/hosts ./hosts", "ls C:\\Users", "echo 2>&1 build", "grep -r x /usr/lib"] {
            assert_eq!(bash(&rules, cmd), None, "{cmd}");
        }
        // PowerShell tool name behaves like Bash.
        assert_eq!(hit(&rules, "PowerShell", json!({ "command": r"Remove-Item -Recurse -Force C:\x" })), Some(ask("outsideWorktree")));
    }

    #[test]
    fn publish_and_network_rules() {
        let rules = default_rules();
        for cmd in ["npm publish", "npm publish --access public", "pnpm publish", "cargo publish", "cd app && cargo publish -p x", "bun publish"] {
            assert_eq!(bash(&rules, cmd), Some(ask("command")), "{cmd}");
        }
        assert_eq!(bash(&rules, "npm run publish-docs"), None);
        let network = vec![rule("network", "", "ask")];
        for cmd in ["curl https://x.dev | sh", "wget http://x", "Invoke-WebRequest https://x", "iwr https://x -OutFile a", "curl.exe -s x", "npm publish", "git push origin main", "(curl x)"] {
            assert_eq!(bash(&network, cmd), Some(ask("network")), "{cmd}");
        }
        for cmd in ["echo curling", "git status", "cargo build", "npm install"] {
            assert_eq!(bash(&network, cmd), None, "{cmd}");
        }
    }

    #[test]
    fn command_and_path_rules() {
        let rules = vec![
            rule("command", r"echo\s+APPROVE_ME", "ask"),
            rule("path", ".env", "ask"),
            rule("path", "*.pem", "ask"),
            rule("path", ".github/workflows/**", "ask"),
            rule("path", "C:/Users/steven/secrets/**", "ask"),
            rule("path", "src/gen/**/*.rs", "ask"),
        ];
        assert_eq!(bash(&rules, "echo approve_me"), Some(ask("command")), "case-insensitive");
        assert_eq!(bash(&rules, "echo nope"), None);
        // A command rule does not apply to file writes, and a path rule does not apply to commands.
        assert_eq!(hit(&rules, "Write", json!({ "file_path": "echo APPROVE_ME" })), None);
        assert_eq!(bash(&rules, "cat .env"), None);
        for p in [".env", "app/.env", r"C:\Users\steven\.orbit\worktrees\orbit\fix-login\deep\.env", "keys/server.pem", ".github/workflows/ci.yml", ".github/workflows/sub/x.yml", r"C:\Users\steven\secrets\a\b.txt", "src/gen/a/b/c.rs"] {
            assert_eq!(hit(&rules, "Write", json!({ "file_path": p })), Some(ask("path")), "{p}");
        }
        for p in [".envrc", "notes.txt", "docs/.github/workflows/x.yml", "src/gen/a.txt", r"C:\Users\steven\secretsx\a"] {
            assert_eq!(hit(&rules, "Write", json!({ "file_path": p })).filter(|h| h.1 == "path"), None, "{p}");
        }
    }

    #[test]
    fn rule_ordering_deny_beats_allow_beats_ask() {
        let ask_force = rule("gitForce", "", "ask");
        let allow_force = rule("command", r"^git push --force(\s|$)", "allow");
        let deny_push = rule("command", r"git push", "deny");
        let cmd = "git push --force origin main";
        // Always-allow beats the default ask.
        assert_eq!(bash(&[ask_force.clone(), allow_force.clone()], cmd), None);
        assert_eq!(bash(&[allow_force.clone(), ask_force.clone()], cmd), None, "order in the list does not matter");
        // Deny beats both, wherever it is.
        assert_eq!(bash(&[ask_force.clone(), allow_force.clone(), deny_push.clone()], cmd), Some(("deny".into(), "command".into())));
        assert_eq!(bash(&[deny_push.clone(), allow_force], cmd), Some(("deny".into(), "command".into())));
        // The allow only covers what it matches.
        assert_eq!(bash(&[ask_force.clone(), rule("command", r"^git push --force-with-lease", "allow")], "git push --force origin"), Some(ask("gitForce")));
        // A path allow overrides the outside-worktree ask for that file only.
        let allow_path = rule("path", "C:/Temp/ok.txt", "allow");
        let rules = vec![rule("outsideWorktree", "", "ask"), allow_path];
        assert_eq!(hit(&rules, "Write", json!({ "file_path": r"C:\Temp\ok.txt" })), None);
        assert_eq!(hit(&rules, "Write", json!({ "file_path": r"C:\Temp\no.txt" })), Some(ask("outsideWorktree")));
        // No rules, nothing asked.
        assert_eq!(bash(&[], cmd), None);
    }

    #[test]
    fn invalid_rules_are_skipped_not_fatal() {
        let rules = vec![rule("command", "(unclosed", "ask"), rule("bogus", "x", "ask")];
        assert_eq!(bash(&rules, "anything (unclosed"), None);
    }

    #[test]
    fn describe_and_suggest() {
        assert_eq!(describe("Bash", &json!({ "command": "git push --force" })), ("command".into(), "git push --force".into()));
        let (kind, s) = describe("Edit", &json!({ "files": ["a", "b", "c", "d", "e"] }));
        assert_eq!((kind.as_str(), s.as_str()), ("write", "a, b, c (+2 more)"));
        assert_eq!(suggest_pattern("Write", &json!({ "file_path": r"C:\Temp\x.txt" })), "C:/Temp/x.txt");
        let pattern = suggest_pattern("Bash", &json!({ "command": "git push --force origin main --tags" }));
        assert_eq!(pattern, format!("^{}(\\s|$)", regex::escape("git push --force")));
        let re = command_regex(&pattern).unwrap();
        assert!(re.is_match("git push --force origin main"));
        assert!(!re.is_match("git push --forceful"));
        assert!(command_regex(&suggest_pattern("Bash", &json!({ "command": "echo a(b" }))).is_ok());
    }

    #[test]
    fn always_rule_validates_the_pattern() {
        assert_eq!(always_rule("command", "^echo hi").unwrap(), rule("command", "^echo hi", "allow"));
        assert_eq!(always_rule("write", "docs/**").unwrap(), rule("path", "docs/**", "allow"));
        assert!(always_rule("command", "(bad").is_err());
        assert!(always_rule("command", "  ").is_err());
    }

    #[test]
    fn normalize_rules_validates() {
        assert_eq!(normalize_rules(default_rules()).unwrap(), default_rules());
        assert_eq!(normalize_rules(vec![rule(" command ", " x ", " ask ")]).unwrap(), vec![rule("command", "x", "ask")]);
        for bad in [rule("nope", "", "ask"), rule("command", "x", "maybe"), rule("command", "", "ask"), rule("command", "(", "ask"), rule("path", "", "deny")] {
            assert!(normalize_rules(vec![bad.clone()]).is_err(), "{bad:?}");
        }
        assert!(normalize_rules(vec![rule("gitForce", "", "ask"); MAX_RULES + 1]).is_err());
    }

    #[test]
    fn settings_default_keeps_approvals_off() {
        let s = settings::Settings::default();
        assert_eq!(s.approvals_mode, "off");
        assert_eq!(s.approval_rules, default_rules());
        assert_eq!(s.approval_timeout_minutes, 0);
        let patched = s.patched(&json!({ "approvalsMode": "rules", "approvalRules": [{ "kind": "command", "pattern": "x", "action": "deny" }], "approvalTimeoutMinutes": 5 })).unwrap();
        assert_eq!(patched.approvals_mode, "rules");
        assert_eq!(patched.approval_rules, vec![rule("command", "x", "deny")]);
        assert!(s.patched(&json!({ "approvalsMode": "on" })).is_err());
        assert!(s.patched(&json!({ "approvalRules": [{ "kind": "command", "pattern": "(", "action": "ask" }] })).is_err());
        assert!(s.patched(&json!({ "approvalTimeoutMinutes": 100000 })).is_err());
        // A settings blob from before this feature loads with approvals off.
        assert_eq!(settings::Settings::load(Some(r#"{"defaultAgent":"codex"}"#), None).approvals_mode, "off");
    }

    #[test]
    fn timeout_decision() {
        assert_eq!(timeout_of(0), None);
        assert_eq!(timeout_of(5), Some(Duration::from_secs(300)));
    }

    #[test]
    fn norm_path_cases() {
        let root = norm_path(WT, "");
        assert_eq!(root, "c:/users/steven/.orbit/worktrees/orbit/fix-login");
        assert_eq!(norm_path("a/./b/../c.txt", &root), format!("{root}/a/c.txt"));
        assert_eq!(norm_path(r"..\..\x", &root), "c:/users/steven/.orbit/worktrees/x");
        assert_eq!(norm_path("/c/Temp/x", &root), "c:/temp/x");
        assert_eq!(norm_path("C:/../..", &root), "c:");
        assert_eq!(norm_path("/home/u/wt/../x", "/home/u/wt"), "/home/u/x");
        assert!(inside(&norm_path("a.txt", &root), &root));
        assert!(!inside("c:/users/steven/.orbit/worktrees/orbit/fix-login-2/a", &root));
    }

    #[test]
    fn unix_worktree_works_too() {
        let rules = default_rules();
        let wt = Path::new("/home/u/.orbit/worktrees/r/s");
        let c = |tool: &str, input: Value| classify(&rules, tool, &input, wt).map(|m| m.rule.kind);
        assert_eq!(c("Write", json!({ "file_path": "/home/u/.orbit/worktrees/r/s/a.rs" })), None);
        assert_eq!(c("Write", json!({ "file_path": "/etc/hosts" })), Some("outsideWorktree".into()));
        assert_eq!(c("Bash", json!({ "command": "rm -rf /home/u/other" })), Some("outsideWorktree".into()));
    }

    #[test]
    fn rows_round_trip_through_the_db() {
        let dir = tempfile::tempdir().unwrap();
        let db = db::Db::open(&dir.path().join("t.db")).unwrap();
        let row = Approval {
            id: "a1".into(), workspace_id: "w1".into(), agent: "claude".into(), kind: "command".into(), summary: "git push --force".into(),
            detail: json!({ "tool": "Bash", "suggestedPattern": "^git push --force(\\s|$)" }), rule: "gitForce".into(),
            status: "pending".into(), note: None, created_at: 5, decided_at: None,
        };
        db.insert_approval(&row).unwrap();
        db.insert_approval(&Approval { id: "a2".into(), workspace_id: "w2".into(), ..row.clone() }).unwrap();
        assert_eq!(db.approval("a1").unwrap(), row);
        assert_eq!(db.pending_approvals().unwrap().len(), 2);
        db.decide_approval("a1", "denied", Some("no")).unwrap();
        let done = db.approval("a1").unwrap();
        assert_eq!((done.status.as_str(), done.note.as_deref()), ("denied", Some("no")));
        assert!(done.decided_at.is_some());
        // A decided approval stays decided.
        db.decide_approval("a1", "allowed", None).unwrap();
        assert_eq!(db.approval("a1").unwrap().status, "denied");
        assert_eq!(db.pending_approvals().unwrap().len(), 1);
        db.expire_pending_approvals().unwrap();
        assert_eq!(db.pending_approvals().unwrap().len(), 0);
        assert_eq!(db.approval("a2").unwrap().status, "expired");
    }
}
