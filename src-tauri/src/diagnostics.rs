//! Local diagnostic breadcrumbs. Only static event labels cross the logging boundary.
use crate::{agent::AgentEvent, toolbox::runs::RunState, AppState, CmdResult};
use std::{fs, io::Write, path::Path, sync::Mutex};

const LIMIT: u64 = 128 * 1024;
static LOCK: Mutex<()> = Mutex::new(());
const LABELS: &[&str] = &[
    "startup",
    "turn started",
    "turn failed",
    "turn stopped",
    "turn completed",
    "update check failed",
    "sign-in needed",
    "agent session failed to start",
    "database write failed",
    "ship failed",
    "toolbox run started",
    "toolbox run finished",
    "toolbox run gave up",
    "toolbox run failed while planning",
    "toolbox run failed in preflight",
    "toolbox run failed while implementing",
    "toolbox run failed while testing",
    "toolbox run failed while reviewing",
    "toolbox run failed",
    "toolbox run stopped while planning",
    "toolbox run stopped in preflight",
    "toolbox run stopped while implementing",
    "toolbox run stopped while testing",
    "toolbox run stopped while reviewing",
    "toolbox run stopped",
];

/// Starts the line for an internal error. Only the place in the source follows it, never the message, which
/// can hold the user's text.
const CRASH: &str = "internal error at ";

fn write_line(home: &Path, line: &str) -> std::io::Result<()> {
    let path = home.join("diagnostics.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() >= LIMIT) {
        fs::rename(&path, home.join("diagnostics.previous.log"))?;
    }
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)?;
    writeln!(file, "{} {line}", crate::db::now())
}

/// The source file name and line of an internal error, without any folder.
fn crash_line(file: &str, line: u32) -> String {
    let name: String = file.rsplit(['/', '\\']).next().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
    format!("{CRASH}{name}:{line}")
}

fn is_crash_line(label: &str) -> bool {
    label.strip_prefix(CRASH).and_then(|p| p.rsplit_once(':')).is_some_and(|(file, line)| {
        line.parse::<u32>().is_ok_and(|n| crash_line(file, n) == label)
    })
}

/// Notes every internal error in the diagnostics log. The error ends only the task it happened in.
pub fn watch_internal_errors(home: &Path, app: crate::AppHandle) {
    let home = home.to_path_buf();
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(at) = info.location() {
            // Never waits: the thread that failed may be the one holding the lock.
            let _guard = LOCK.try_lock();
            let _ = write_line(&home, &crash_line(at.file(), at.line()));
        }
        usual(info);
        // From another thread: this one may hold what sending the event needs.
        let app = app.clone();
        let _ = std::thread::Builder::new().spawn(move || {
            use tauri::Emitter;
            let _ = app.emit("app-error", "Orbit hit an internal error and stopped what it was doing. If something stays busy, restart Orbit. Report a problem can tell the maintainer where it happened.");
        });
    }));
}

/// Writes one of [`LABELS`]. Anything else is dropped, so no text of the user's can get in this way.
pub fn note(home: &Path, label: &'static str) {
    if !LABELS.contains(&label) {
        return;
    }
    let _guard = crate::relock(&LOCK);
    if write_line(home, label).is_err() {
        eprintln!("Cannot write Orbit diagnostics");
    }
}

/// How a toolbox run's attempt ended, and the stage it was in if it did not get through.
pub fn toolbox_ended(home: &Path, ends: RunState, stage: RunState) {
    use RunState::*;
    let label = match (ends, stage) {
        (Handoff | Complete | AwaitingApproval, _) => "toolbox run finished",
        (Escaped, _) => "toolbox run gave up",
        (Failed, Planning) => "toolbox run failed while planning",
        (Failed, Preflight) => "toolbox run failed in preflight",
        (Failed, Implementing) => "toolbox run failed while implementing",
        (Failed, Testing) => "toolbox run failed while testing",
        (Failed, Reviewing) => "toolbox run failed while reviewing",
        (Failed, _) => "toolbox run failed",
        (Stopped, Planning) => "toolbox run stopped while planning",
        (Stopped, Preflight) => "toolbox run stopped in preflight",
        (Stopped, Implementing) => "toolbox run stopped while implementing",
        (Stopped, Testing) => "toolbox run stopped while testing",
        (Stopped, Reviewing) => "toolbox run stopped while reviewing",
        (Stopped, _) => "toolbox run stopped",
        _ => return,
    };
    note(home, label);
}

pub fn record(home: &Path, event: &AgentEvent) {
    let label = match event {
        AgentEvent::UserMessage { .. } => "turn started",
        AgentEvent::TurnCompleted {
            interrupted: true, ..
        } => "turn stopped",
        AgentEvent::TurnCompleted { is_error: true, error, .. } => {
            // The error itself is never written.
            if error.as_deref().is_some_and(crate::signin::is_auth_failure) {
                note(home, "sign-in needed");
            }
            "turn failed"
        }
        AgentEvent::TurnCompleted { .. } => "turn completed",
        _ => return,
    };
    note(home, label);
}

pub(crate) fn report(home: &Path) -> std::io::Result<String> {
    let _guard = crate::relock(&LOCK);
    let mut output = format!(
        "Orbit {} {} {}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    for file in ["diagnostics.previous.log", "diagnostics.log"] {
        let input = match fs::read_to_string(home.join(file)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            other => other?,
        };
        for line in input.lines() {
            if let Some((timestamp, label)) = line.split_once(' ') {
                if timestamp.parse::<i64>().is_ok() && (LABELS.contains(&label) || is_crash_line(label)) {
                    output.push_str(line);
                    output.push('\n');
                }
            }
        }
    }
    Ok(output)
}

#[tauri::command]
pub fn copy_diagnostics(state: tauri::State<AppState>) -> CmdResult<String> {
    report(&state.home)
        .map_err(|_| "Cannot read diagnostics. Check Orbit folder permissions.".into())
}

#[test]
fn rotation_and_export_exclude_sensitive_text() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let secret = r"private prompt C:\Users\example /home/example Bearer abc123 xoxb-1234 xapp-123 lin_api_abc sk-test ghp_demo";
    record(
        home,
        &AgentEvent::UserMessage {
            text: secret.into(),
            origin: None,
            skill: None,
            images: vec![],
            files: vec![],
        },
    );
    record(
        home,
        &AgentEvent::TurnCompleted {
            is_error: true,
            error: Some(secret.into()),
            duration_ms: None,
            cost_usd: None,
            interrupted: false,
        },
    );
    let path = home.join("diagnostics.log");
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains("turn started") && text.contains("turn failed"));
    assert!(!text.contains("private") && !text.contains("example") && !text.contains("xoxb"));
    fs::write(&path, secret.repeat(LIMIT as usize / secret.len() + 1)).unwrap();
    note(home, "startup");
    assert!(home.join("diagnostics.previous.log").exists());
    let output = report(home).unwrap();
    assert!(output.contains("startup"));
    for token in secret.split_whitespace() {
        assert!(!output.contains(token));
    }
}

#[test]
fn an_internal_error_is_noted_by_place_only() {
    let temp = tempfile::tempdir().unwrap();
    assert_eq!(crash_line(r"C:\Users\me\orbit\src\toolbox\engine.rs", 42), "internal error at engine.rs:42");
    write_line(temp.path(), &crash_line("src/git.rs", 7)).unwrap();
    write_line(temp.path(), "internal error at my secret: 7").unwrap();
    write_line(temp.path(), "internal error at git.rs:7 secret").unwrap();
    let shown = report(temp.path()).unwrap();
    assert!(shown.contains("internal error at git.rs:7\n") && !shown.contains("secret"), "{shown}");
}

#[test]
fn only_static_labels_are_written_and_shown() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    note(home, "my private branch");
    record(home, &AgentEvent::TurnCompleted { is_error: true, error: Some("Not logged in as me@example.com".into()), duration_ms: None, cost_usd: None, interrupted: false });
    toolbox_ended(home, RunState::Failed, RunState::Testing);
    write_line(home, "toolbox run failed while testing secret-branch").unwrap();
    let shown = report(home).unwrap();
    for label in ["sign-in needed", "turn failed", "toolbox run failed while testing\n"] {
        assert!(shown.contains(label), "{shown}");
    }
    assert!(!shown.contains("private") && !shown.contains("example.com") && !shown.contains("secret"), "{shown}");

    // The same rule as the chat's: an MCP server wanting OAuth is not the agent being signed out.
    let other = tempfile::tempdir().unwrap();
    record(other.path(), &AgentEvent::TurnCompleted { is_error: true, error: Some("MCP server github requires OAuth".into()), duration_ms: None, cost_usd: None, interrupted: false });
    assert!(!report(other.path()).unwrap().contains("sign-in needed"));
}
