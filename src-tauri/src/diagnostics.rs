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

/// Starts the line for an internal error. Only the place in the source follows it, never the message, which
/// can hold the user's text.
const CRASH: &str = "internal error at ";

fn append(home: &Path, index: usize) -> std::io::Result<()> {
    let _guard = crate::relock(&LOCK);
    write_line(home, LABELS[index])
}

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
            let _ = app.emit("app-error", "Orbit hit an internal error and stopped what it was doing. If something stays busy, restart Orbit. Settings > Storage > Copy diagnostics shows where it happened.");
        });
    }));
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
    startup(home);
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
