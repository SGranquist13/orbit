//! Local diagnostic breadcrumbs. Only static event labels cross the logging boundary.
use crate::{agent::AgentEvent, AppState, CmdResult};
use std::{fs, io::Write, path::Path, sync::Mutex};

const LIMIT: u64 = 128 * 1024;
static LOCK: Mutex<()> = Mutex::new(());
const LABELS: [&str; 6] = [
    "startup",
    "turn started",
    "turn failed",
    "turn stopped",
    "turn completed",
    "update check failed",
];

fn append(home: &Path, index: usize) -> std::io::Result<()> {
    let _guard = crate::relock(&LOCK);
    let path = home.join("diagnostics.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() >= LIMIT) {
        fs::rename(&path, home.join("diagnostics.previous.log"))?;
    }
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)?;
    writeln!(file, "{} {}", crate::db::now(), LABELS[index])
}

pub fn startup(home: &Path) {
    if append(home, 0).is_err() {
        eprintln!("Cannot write Orbit diagnostics");
    }
}

pub fn update_check_failed(home: &Path) {
    if append(home, 5).is_err() {
        eprintln!("Cannot write Orbit diagnostics");
    }
}

pub fn record(home: &Path, event: &AgentEvent) {
    let label = match event {
        AgentEvent::UserMessage { .. } => 1,
        AgentEvent::TurnCompleted {
            interrupted: true, ..
        } => 3,
        AgentEvent::TurnCompleted { is_error: true, .. } => 2,
        AgentEvent::TurnCompleted { .. } => 4,
        _ => return,
    };
    if append(home, label).is_err() {
        eprintln!("Cannot write Orbit diagnostics");
    }
}

fn report(home: &Path) -> std::io::Result<String> {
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
                if timestamp.parse::<i64>().is_ok() && LABELS.contains(&label) {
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
    startup(home);
    assert!(home.join("diagnostics.previous.log").exists());
    let output = report(home).unwrap();
    assert!(output.contains("startup"));
    for token in secret.split_whitespace() {
        assert!(!output.contains(token));
    }
}
