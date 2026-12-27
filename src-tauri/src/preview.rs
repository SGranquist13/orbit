//! Workspace-local browser previews and bounded, background screenshot capture.
use crate::{
    agent::{process, AgentEvent},
    relock, AppState,
};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use crate::AppHandle;
use tauri::{Manager, State};

#[derive(Clone)]
struct Target {
    path: String,
    width: u32,
}
#[derive(Default)]
struct Session {
    target: Option<Target>,
    baseline: Option<u64>,
    capture: Arc<Mutex<()>>,
}
static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    SESSIONS.get_or_init(Default::default)
}
static WARNED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

#[tauri::command]
pub fn set_preview_target(
    state: State<AppState>,
    workspace_id: String,
    path: String,
    width: u32,
) -> Result<(), String> {
    let _ = state
        .db()
        .workspace(&workspace_id)
        .map_err(|e| e.to_string())?;
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['\\', '\r', '\n'])
        || path.len() > 2048
    {
        return Err("Enter a local URL path starting with /".into());
    }
    if ![390, 768, 1280].contains(&width) {
        return Err("Invalid preview width".into());
    }
    relock(sessions()).entry(workspace_id).or_default().target = Some(Target { path, width });
    Ok(())
}

pub fn should_screenshot(mode: &str, changed: bool, running: bool) -> bool {
    running && (mode == "always" || (mode == "changed" && changed))
}

/// Pure candidate construction, independent of this process's environment.
pub fn browser_candidates(
    program_x86: Option<&Path>,
    program: Option<&Path>,
    local: Option<&Path>,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for (vendor, browser) in [
        ("Microsoft/Edge", "msedge.exe"),
        ("Google/Chrome", "chrome.exe"),
    ] {
        for root in [program_x86, program, local].into_iter().flatten() {
            out.push(root.join(vendor).join("Application").join(browser));
        }
    }
    out
}
fn browser() -> Result<PathBuf, String> {
    let x86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);
    let program = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    browser_candidates(x86.as_deref(), program.as_deref(), local.as_deref())
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "Microsoft Edge or Chrome was not found".into())
}
pub fn arguments(url: &str, width: u32, height: u32, png: &Path, profile: &Path) -> Vec<String> {
    vec![
        "--headless=new".into(),
        "--disable-gpu".into(),
        "--hide-scrollbars".into(),
        "--no-first-run".into(),
        "--no-default-browser-check".into(),
        format!("--window-size={width},{height}"),
        format!("--screenshot={}", png.display()),
        format!("--user-data-dir={}", profile.display()),
        url.into(),
    ]
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Stops browser processes that outlived their launcher (they were started with this profile folder).
fn kill_profile_processes(profile: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let needle = profile.display().to_string().replace('\'', "''");
        let script = format!(
            "Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -and $_.CommandLine.Contains('{needle}') }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
        );
        let mut cmd = std::process::Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x08000000);
        let _ = cmd.status();
    }
    #[cfg(not(windows))]
    let _ = profile;
}

/// Returns a temporary PNG; the caller stores it through images::store and removes its temp parent.
pub fn screenshot(url: &str, width: u32, height: u32) -> Result<PathBuf, String> {
    if !(url.starts_with("http://localhost:") || url.starts_with("http://127.0.0.1:")) {
        return Err("Preview must use a local server".into());
    }
    let mut dir =
        Temp(std::env::temp_dir().join(format!("orbit-preview-{}", uuid::Uuid::new_v4())));
    std::fs::create_dir_all(&dir.0).map_err(|e| e.to_string())?;
    let png = dir.0.join("screenshot.png");
    let profile = dir.0.join("profile");
    let mut cmd = std::process::Command::new(browser()?);
    cmd.args(arguments(url, width, height, &png, &profile))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = process::spawn_std(&mut cmd).map_err(|e| e.to_string())?;
    let start = Instant::now();
    // Edge's launcher process can exit with success after a few milliseconds while the real headless
    // browser keeps running and writes the PNG about a second later, so the exit is not the signal:
    // wait for the file itself, and for it to stop growing.
    let mut last_size = 0u64;
    let result = loop {
        let size = std::fs::metadata(&png).map(|m| m.len()).unwrap_or(0);
        if size > 0 && size == last_size {
            break Ok(());
        }
        last_size = size;
        match child.try_wait() {
            Ok(Some(status)) if !status.success() => break Err("Browser did not produce a screenshot".into()),
            Err(e) => break Err(e.to_string()),
            _ => {}
        }
        if start.elapsed() >= Duration::from_secs(20) {
            break Err("Preview screenshot timed out".into());
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    crate::checks::kill_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
    kill_profile_processes(&profile);
    result?;
    // The caller now owns this temporary directory, including its disposable browser profile.
    dir.0.clear();
    Ok(png)
}

pub fn on_event(state: &AppState, id: &str, event: &AgentEvent) {
    if matches!(event, AgentEvent::TurnStarted) {
        let ws = state.db().workspace(id).ok();
        let baseline = ws.map(|w| crate::goals::snapshot(&w.path));
        relock(sessions()).entry(id.into()).or_default().baseline = baseline;
    }
}
pub fn changed(state: &AppState, id: &str) -> bool {
    let before = relock(sessions())
        .entry(id.into())
        .or_default()
        .baseline
        .take();
    let ws = state.db().workspace(id).ok();
    ws.zip(before)
        .is_some_and(|(w, before)| crate::goals::snapshot(&w.path) != before)
}
pub fn after_turn(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    changed: bool,
    turn_seq: Option<i64>,
) {
    let settings = state.settings();
    let remote = state.db().workspace(id).map(|w| crate::targets::refuses(&w, crate::agent::transport::Feature::Preview)).unwrap_or(false);
    if remote { return; }
    let run = crate::setup::run_status(id.into());
    if !should_screenshot(
        &settings.preview_screenshots,
        changed,
        run.status == crate::setup::Status::Running && run.port.is_some(),
    ) {
        return;
    }
    let target = {
        let mut all = relock(sessions());
        let s = all.entry(id.into()).or_default();
        (
            s.target.clone().unwrap_or(Target {
                path: "/".into(),
                width: 1280,
            }),
            s.capture.clone(),
        )
    };
    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let (target, capture) = target;
        let _capture = relock(&capture);
        let state = app.state::<AppState>();
        std::thread::sleep(Duration::from_millis(settings.preview_settle_ms.into()));
        let result: Result<Option<AgentEvent>, String> = (|| {
            let current = crate::setup::run_status(id.clone());
            if current.status != crate::setup::Status::Running || current.port != run.port {
                return Ok(None);
            }
            let url = format!("http://localhost:{}{}", run.port.unwrap(), target.path);
            let png = screenshot(&url, target.width, 900)?;
            let _temp = Temp(png.parent().unwrap().to_path_buf());
            let bytes = std::fs::read(&png).map_err(|e| e.to_string())?;
            let image = crate::images::store(&state.home, &id, &bytes, "image/png")?;
            Ok(Some(AgentEvent::Preview {
                image,
                url,
                width: target.width,
                turn_seq,
            }))
        })();
        match result {
            Ok(Some(event)) => crate::on_agent_event(&app, &state, &id, event),
            Ok(None) => {}
            Err(error) => {
                if relock(WARNED.get_or_init(Default::default)).insert(id.clone()) {
                    crate::on_agent_event(
                        &app,
                        &state,
                        &id,
                        AgentEvent::Info {
                            message: format!("Preview screenshot skipped: {error}"),
                        },
                    );
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn candidates_from_environment_roots() {
        let c = browser_candidates(Some(Path::new("x86")), Some(Path::new("program")), None);
        assert_eq!(c.len(), 4);
        assert_eq!(
            c[0],
            Path::new("x86").join("Microsoft/Edge/Application/msedge.exe")
        );
        assert!(c[3].ends_with("Google/Chrome/Application/chrome.exe"));
        assert!(browser_candidates(None, None, None).is_empty());
    }
    #[test]
    fn browser_arguments_are_separate_and_bounded() {
        let args = arguments(
            "http://localhost:123/a?q=1",
            390,
            900,
            Path::new("a b/shot.png"),
            Path::new("a b/profile"),
        );
        assert!(args.contains(&"--window-size=390,900".into()));
        assert!(args.contains(&"--screenshot=a b/shot.png".into()));
        assert_eq!(args.last().unwrap(), "http://localhost:123/a?q=1");
        assert!(args.contains(&"--headless=new".into()));
        assert!(args.contains(&"--user-data-dir=a b/profile".into()));
    }
    /// Live: needs Edge or Chrome. `cargo test live_screenshot -- --ignored`.
    #[test]
    #[ignore]
    fn live_screenshot_of_a_local_page() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let body = "<h1>Preview ok</h1>";
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        let png = screenshot(&format!("http://localhost:{port}/"), 1280, 900).unwrap();
        assert!(std::fs::metadata(&png).unwrap().len() > 500);
        let _ = std::fs::remove_dir_all(png.parent().unwrap());
    }
    #[test]
    fn decision_matrix() {
        for mode in ["off", "changed", "always"] {
            for changed in [false, true] {
                for running in [false, true] {
                    assert_eq!(
                        should_screenshot(mode, changed, running),
                        running && (mode == "always" || mode == "changed" && changed)
                    );
                }
            }
        }
    }
    #[test]
    fn event_round_trip() {
        let event = AgentEvent::Preview {
            image: crate::agent::ImageRef {
                path: "a.png".into(),
                media_type: "image/png".into(),
                data: None,
            },
            url: "http://localhost:123/".into(),
            width: 768,
            turn_seq: Some(4),
        };
        assert!(event.is_persistent());
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains("\"type\":\"preview\""));
        assert_eq!(serde_json::from_str::<AgentEvent>(&json).unwrap(), event);
    }
    #[test]
    fn settings_validate() {
        let s = crate::settings::Settings::default();
        assert_eq!(s.preview_screenshots, "changed");
        assert_eq!(s.preview_settle_ms, 1500);
        assert!(s.preview_reload_on_turn);
        assert!(s
            .patched(&serde_json::json!({"previewScreenshots":"other"}))
            .is_err());
        assert!(s
            .patched(&serde_json::json!({"previewSettleMs":30001}))
            .is_err());
    }
}
