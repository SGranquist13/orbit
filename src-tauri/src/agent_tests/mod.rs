//! Tests that drive the real commands and the `on_agent_event` hub with a mock Tauri app.
//! Codex is `scripts/fakes/codex-app-server.mjs`, run by node; no agent CLI, account or network.
// Tauri links its manifest only into binary targets. The mock app also
// links TaskDialogIndirect, which requires Common Controls v6 at startup.
// Reuse Tauri's generated Windows resource for the lib test executable.
#[cfg(all(windows, target_env = "msvc"))]
#[link(name = "resource", kind = "static", modifiers = "-bundle")]
extern "C" {}

mod acp;
mod codex;
mod failures;
mod toolbox;
mod trust_gates;

use crate::agent::AgentEvent;
use crate::db::{Db, Repo, Workspace};
use crate::{relock, AppHandle, AppState, Inner};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Listener, Manager};

/// Node on Windows can retain a second handle after closeSync(1). Supply
/// EOF from a separate pipe, leaving the real child and stderr running.
/// The adapter still has to detect EOF, wait five seconds and kill the child.
#[cfg(windows)]
pub(crate) fn stand_in_stdout(input: tokio::process::ChildStdout) -> tokio::io::DuplexStream {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (reader, mut writer) = tokio::io::duplex(8192);
    tokio::spawn(async move {
        let mut input = BufReader::new(input);
        let mut line = Vec::new();
        while let Ok(1..) = input.read_until(b'\n', &mut line).await {
            if line == b"fake:end-of-stdout\n" || writer.write_all(&line).await.is_err() {
                break;
            }
            line.clear();
        }
    });
    reader
}

pub(crate) struct Rig {
    pub tmp: tempfile::TempDir,
    pub app: tauri::App<crate::Runtime>,
    pub state: AppState,
    /// The workspace id; unique because several modules keep per-workspace statics.
    pub ws: String,
    events: Arc<Mutex<Vec<AgentEvent>>>,
    /// Which fake agent it runs: the start of its files in the working folder.
    fake: &'static str,
}

/// False when node is missing. Said on the real stderr, which the test harness does not capture.
pub(crate) fn node_present() -> bool {
    let found = which::which("node").is_ok();
    if !found {
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "SKIPPED {}: node is not on PATH, so the fake Codex cannot run", std::thread::current().name().unwrap_or("test"));
    }
    found
}

impl Rig {
    pub fn new(trusted: bool) -> Self {
        Self::with(trusted, "codex", "codex", "{}")
    }

    /// A workspace whose agent is the fake ACP one, started with these options.
    pub fn acp(options: &str) -> Self {
        Self::with(true, "antigravity", "acp", options)
    }

    /// The same fake, as Grok Build would be started.
    pub fn grok(options: &str) -> Self {
        Self::with(true, "grok", "acp", options)
    }

    fn with(trusted: bool, agent: &str, fake: &'static str, options: &str) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        for dir in ["repo", "work"] {
            std::fs::create_dir(tmp.path().join(dir)).unwrap();
        }
        std::fs::write(tmp.path().join(format!("work/fake-{fake}.json")), options).unwrap();
        let text = |p: &str| tmp.path().join(p).to_string_lossy().into_owned();
        let ws = uuid::Uuid::new_v4().to_string();
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "demo".into(), path: text("repo"), base_branch: "main".into(), trusted }).unwrap();
        db.insert_workspace(&Workspace { id: ws.clone(), repo_id: "r".into(), name: "demo".into(), agent: agent.into(), path: text("work"), branch: "orbit/demo".into(), status: "idle".into(), ..Default::default() }).unwrap();
        let state: AppState = Arc::new(Inner { db: Mutex::new(db), rate_limits: Mutex::default(), sessions: Mutex::default(), role_notices: Mutex::default(), home: tmp.path().join("home") });
        let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        app.manage::<AppState>(state.clone());
        let events: Arc<Mutex<Vec<AgentEvent>>> = Arc::default();
        let seen = events.clone();
        app.listen("agent-event", move |e| {
            let payload: Value = serde_json::from_str(e.payload()).unwrap();
            seen.lock().unwrap().push(serde_json::from_value(payload["event"].clone()).unwrap());
        });
        let rig = Self { tmp, app, state, ws, events, fake };
        rig.settings(|_| {});
        rig
    }

    /// Saves settings with everything that would reach outside the test turned off.
    pub fn settings(&self, change: impl FnOnce(&mut crate::settings::Settings)) {
        let mut s = crate::settings::Settings::default();
        (s.notifications, s.save_commits, s.memory_enabled) = (false, false, false);
        change(&mut s);
        std::fs::create_dir_all(&self.state.home).unwrap();
        std::fs::write(self.state.home.join("test-settings.json"), serde_json::to_string(&s).unwrap()).unwrap();
    }

    pub fn handle(&self) -> AppHandle {
        self.app.handle().clone()
    }

    pub fn work(&self, name: &str) -> PathBuf {
        self.tmp.path().join("work").join(name)
    }

    pub fn workspace(&self) -> Workspace {
        self.state.db().workspace(&self.ws).unwrap()
    }

    pub fn send(&self, text: &str) {
        crate::send(&self.handle(), &self.state, &self.ws, text.into(), None, text.into()).unwrap();
    }

    pub fn events(&self) -> Vec<AgentEvent> {
        self.events.lock().unwrap().clone()
    }

    pub async fn until(&self, what: &str, mut done: impl FnMut() -> bool) {
        let start = Instant::now();
        while !done() {
            assert!(start.elapsed() < Duration::from_secs(30), "timed out waiting for {what}: {:#?}", self.events());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// `(is_error, error, interrupted)` of every turn end so far.
    pub fn turn_ends(&self) -> Vec<(bool, String, bool)> {
        self.events()
            .into_iter()
            .filter_map(|e| match e {
                AgentEvent::TurnCompleted { is_error, error, interrupted, .. } => Some((is_error, error.unwrap_or_default(), interrupted)),
                _ => None,
            })
            .collect()
    }

    /// Waits for the `n`th turn end, then long enough for an extra one to show up.
    pub async fn turn_end(&self, n: usize) -> (bool, String, bool) {
        self.until("the turn to end", || self.turn_ends().len() >= n).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        let ends = self.turn_ends();
        assert_eq!(ends.len(), n, "exactly one end per turn: {:#?}", self.events());
        ends[n - 1].clone()
    }

    pub fn messages(&self) -> Vec<String> {
        self.events().into_iter().filter_map(|e| if let AgentEvent::Message { text } = e { Some(text) } else { None }).collect()
    }

    pub async fn message(&self, containing: &str) {
        self.until(containing, || self.messages().iter().any(|m| m.contains(containing))).await;
    }

    /// Everything the fake was sent, across all its processes.
    pub fn received(&self) -> Vec<Value> {
        let log = std::fs::read_to_string(self.work(&format!("{}-received.jsonl", self.fake))).unwrap_or_default();
        log.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }

    pub fn requests(&self, method: &str) -> Vec<Value> {
        self.received().into_iter().filter(|m| m["method"] == method).map(|m| m["params"].clone()).collect()
    }

    pub fn pids(&self) -> Vec<u32> {
        std::fs::read_to_string(self.work(&format!("{}-pid", self.fake))).unwrap_or_default().lines().filter_map(|l| l.parse().ok()).collect()
    }

    /// Shuts the sessions down and checks that no fake process is left.
    pub async fn close(&self) {
        let sessions: Vec<_> = self.state.sessions_lock().values().cloned().collect();
        for s in sessions {
            s.send(crate::Command::Shutdown);
        }
        self.until("the session to be forgotten", || self.state.sessions_lock().is_empty()).await;
        let noted = std::fs::metadata(self.work(&format!("{}-pid", self.fake))).and_then(|m| m.modified()).ok();
        for pid in self.pids() {
            self.until("the agent process to end", || !alive(pid) || noted.is_some_and(|at| reused(pid, at))).await;
        }
    }

    /// Nothing was started and nothing was recorded.
    pub fn assert_nothing_ran(&self) {
        assert!(relock(&self.state.sessions).is_empty(), "a session was started");
        assert!(self.pids().is_empty(), "a process was started");
        assert!(self.events().is_empty(), "{:#?}", self.events());
        assert!(self.state.db().events(&self.ws).unwrap().is_empty());
        assert_eq!(self.state.db().workspaces().unwrap().len(), 1);
    }

    pub fn state_of(&self) -> tauri::State<'_, AppState> {
        self.app.state::<AppState>()
    }

    pub fn approval_answer(&self, id: &str, decision: &str, note: Option<&str>) {
        crate::approvals::approval_decide(self.handle(), self.state_of(), id.into(), decision.into(), note.map(String::from), None).unwrap();
    }

    /// The id of the first approval Orbit asks the user about.
    pub fn watch_approvals(&self) -> Arc<Mutex<Option<String>>> {
        let id: Arc<Mutex<Option<String>>> = Arc::default();
        let seen = id.clone();
        self.app.listen("approval-requested", move |e| {
            let row: Value = serde_json::from_str(e.payload()).unwrap_or(json!(null));
            *seen.lock().unwrap() = row["id"].as_str().map(String::from);
        });
        id
    }
}

fn alive(pid: u32) -> bool {
    let probe = "try { process.kill(Number(process.argv[1]), 0) } catch { process.exit(1) }";
    std::process::Command::new("node").args(["-e", probe, &pid.to_string()]).status().is_ok_and(|s| s.success())
}

/// Windows hands out a freed process id again within seconds: a process that started after the fake
/// noted its own id is another one.
#[cfg(windows)]
fn reused(pid: u32, noted: std::time::SystemTime) -> bool {
    use windows_sys::Win32::{Foundation::{CloseHandle, FILETIME}, System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION}};
    let mut t = [FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }; 4];
    let [created, exited, kernel, user] = &mut t;
    // SAFETY: the handle is checked before use and closed once; the four times outlive the call.
    let read = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        !handle.is_null() && {
            let ok = GetProcessTimes(handle, created, exited, kernel, user);
            CloseHandle(handle);
            ok != 0
        }
    };
    // 100 ns steps since 1601; the Unix epoch is 11,644,473,600 s later.
    let created = (u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime)) / 10_000;
    let noted = noted.duration_since(std::time::UNIX_EPOCH).map_or(u64::MAX, |d| d.as_millis() as u64 + 11_644_473_600_000);
    read && created > noted
}

#[cfg(not(windows))]
fn reused(_: u32, _: std::time::SystemTime) -> bool {
    false
}
