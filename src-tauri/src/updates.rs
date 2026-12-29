//! Signed in-app updates through `tauri-plugin-updater`, off by default.
//!
//! The public key is compiled in from `ORBIT_UPDATER_PUBKEY`. Without it the plugin is never
//! registered and nothing here can make a request. With it, every request goes through [`gate`],
//! which reads the `updateChecks` setting on this side of the bridge. The webview has no
//! permission for the plugin's own commands; it only gets `update_status`, `update_check` and
//! `update_install`. The background check announces (`update-found`) and never downloads.
//!
//! The plugin verifies the signature, including the version the artifact was signed for
//! (`requireSignedVersion`), and only accepts a newer version.

use crate::{agent::Command, db::Workspace, diagnostics, AppState, CmdResult};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use crate::AppHandle;
use tauri::{Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const ENDPOINT: &str = "https://github.com/SGranquist13/orbit/releases/latest/download/latest.json";
const RELEASES_URL: &str = "https://github.com/SGranquist13/orbit/releases";
const FIRST_CHECK: Duration = Duration::from_secs(15);
const CHECK_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_NOTES: usize = 20_000;

/// The key this build verifies updates with; `None` in builds without in-app updates.
fn public_key() -> Option<&'static str> {
    clean_key(option_env!("ORBIT_UPDATER_PUBKEY"))
}

fn clean_key(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|k| !k.is_empty())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Gate {
    NoKey,
    Off,
    Ready,
}

fn gate(key: Option<&str>, enabled: bool) -> Gate {
    match (clean_key(key), enabled) {
        (None, _) => Gate::NoKey,
        (Some(_), false) => Gate::Off,
        (Some(_), true) => Gate::Ready,
    }
}

fn current_gate(state: &AppState) -> Gate {
    let enabled = state.settings().update_checks;
    gate(public_key(), enabled)
}

fn require_ready(gate: Gate) -> Result<(), String> {
    match gate {
        Gate::Ready => Ok(()),
        Gate::NoKey => Err(format!("This build has no in-app updates. Download new versions from {RELEASES_URL}.")),
        Gate::Off => Err("Update checks are off. Turn on Check for updates in Settings > About.".into()),
    }
}

/// Runs `request` only when the gate allows network use.
async fn gated<T, F>(gate: Gate, request: impl FnOnce() -> F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>>,
{
    require_ready(gate)?;
    request().await
}

/// Keeps new turns and an installer launch apart without either side blocking.
struct TurnGate {
    installing: AtomicBool,
    sending: AtomicUsize,
}

impl TurnGate {
    const fn new() -> Self {
        Self { installing: AtomicBool::new(false), sending: AtomicUsize::new(0) }
    }

    fn send(&self) -> anyhow::Result<Sending<'_>> {
        self.sending.fetch_add(1, SeqCst);
        let guard = Sending(self);
        anyhow::ensure!(!self.installing.load(SeqCst), "Orbit is installing an update. Send this again after it restarts.");
        Ok(guard)
    }

    fn install(&self) -> Result<Installing<'_>, String> {
        if self.installing.swap(true, SeqCst) {
            return Err("An update is already being installed.".into());
        }
        let guard = Installing(self);
        if self.sending.load(SeqCst) > 0 {
            return Err("A message is being sent to an agent. Wait for that turn to finish, then install again.".into());
        }
        Ok(guard)
    }
}

pub(crate) struct Sending<'a>(&'a TurnGate);
impl Drop for Sending<'_> {
    fn drop(&mut self) {
        self.0.sending.fetch_sub(1, SeqCst);
    }
}

struct Installing<'a>(&'a TurnGate);
impl Drop for Installing<'_> {
    fn drop(&mut self) {
        self.0.installing.store(false, SeqCst);
    }
}

static TURNS: TurnGate = TurnGate::new();
/// One download and install at a time.
static DOWNLOADING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static FOUND: Mutex<Option<Update>> = Mutex::new(None);

/// Held by every path that starts an agent turn; refused while the installer is being launched.
pub(crate) fn sending() -> anyhow::Result<Sending<'static>> {
    TURNS.send()
}

fn refuse_running(workspaces: &[Workspace]) -> Result<(), String> {
    match workspaces.iter().find(|w| w.status == "running") {
        Some(w) => Err(format!("An agent is still working in \"{}\". Wait for it to finish or stop it, then install again.", w.name)),
        None => Ok(()),
    }
}

fn check_idle(state: &AppState) -> Result<(), String> {
    if crate::toolbox::any_busy(state) {
        return Err("A toolbox run is still working. Wait for it to finish or stop it, then install again.".into());
    }
    let workspaces = state.db().workspaces().map_err(|e| format!("Couldn't check for running agents: {e:#}. Try again."))?;
    refuse_running(&workspaces)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    version: String,
    notes: Option<String>,
    date: Option<String>,
}

fn found_of(update: &Update) -> Found {
    Found {
        version: update.version.clone(),
        notes: update.body.as_ref().map(|n| n.chars().take(MAX_NOTES).collect()),
        date: update.raw_json.get("pub_date").and_then(|d| d.as_str()).map(String::from),
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    current_version: String,
    /// Whether this build has a public key.
    available: bool,
    enabled: bool,
    found: Option<Found>,
    releases_url: &'static str,
}

fn status_of(key: Option<&str>, enabled: bool, current_version: String, found: Option<Found>) -> UpdateStatus {
    let gate = gate(key, enabled);
    UpdateStatus {
        current_version,
        available: gate != Gate::NoKey,
        enabled,
        found: found.filter(|_| gate == Gate::Ready),
        releases_url: RELEASES_URL,
    }
}

fn status(app: &AppHandle, state: &AppState) -> UpdateStatus {
    let enabled = state.settings().update_checks;
    let found = crate::relock(&FOUND).as_ref().map(found_of);
    status_of(public_key(), enabled, app.package_info().version.to_string(), found)
}

/// The plugin configuration injected at startup. `tauri.conf.json` has no updater section.
fn plugin_config(key: &str) -> serde_json::Value {
    serde_json::json!({ "pubkey": key, "requireSignedVersion": true })
}

/// Registers the plugin, only in builds that have a key.
pub(crate) fn register(builder: tauri::Builder<crate::Runtime>, context: &mut tauri::Context<crate::Runtime>) -> tauri::Builder<crate::Runtime> {
    let Some(key) = public_key() else { return builder };
    context.config_mut().plugins.0.insert("updater".into(), plugin_config(key));
    builder.plugin(tauri_plugin_updater::Builder::new().build())
}

/// Stops what a normal exit stops. The plugin ends the process without `RunEvent::Exit`.
/// The window is left alone so it stays usable if Windows refuses to start the installer.
fn stop_for_install(app: &AppHandle) {
    let state = app.state::<AppState>();
    let sessions: Vec<_> = state.sessions_lock().drain().collect();
    for (_, session) in sessions {
        session.send(Command::Shutdown);
    }
    crate::code::pty::close_all();
    crate::setup::close_all();
}

/// The only place a check request is made; callers have passed the gate.
async fn request_latest(app: &AppHandle) -> Result<Option<Update>, String> {
    let handle = app.clone();
    let endpoint = ENDPOINT.parse().map_err(crate::err)?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(crate::err)?
        .timeout(CHECK_TIMEOUT)
        .on_before_exit(move || stop_for_install(&handle))
        .build()
        .map_err(crate::err)?;
    updater.check().await.map_err(crate::err)
}

/// Checks if the gate allows it and remembers the result.
async fn check(app: &AppHandle, state: &AppState) -> Result<Option<Found>, String> {
    let update = gated(current_gate(state), || request_latest(app)).await?;
    let found = update.as_ref().map(found_of);
    *crate::relock(&FOUND) = update;
    Ok(found)
}

/// Checks shortly after startup, then daily. Does nothing while the setting is off.
pub(crate) fn start(app: AppHandle, state: AppState) {
    if public_key().is_none() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            let (app, state) = (app.clone(), state.clone());
            crate::contained(async move {
                if current_gate(&state) == Gate::Ready {
                    match check(&app, &state).await {
                        Ok(Some(found)) => {
                            let _ = app.emit("update-found", found);
                        }
                        Ok(None) => {}
                        Err(_) => diagnostics::note(&state.home, "update check failed"),
                    }
                }
            })
            .await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

#[tauri::command]
pub fn update_status(app: AppHandle, state: State<AppState>) -> UpdateStatus {
    status(&app, &state)
}

#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, AppState>) -> CmdResult<UpdateStatus> {
    require_ready(current_gate(&state))?;
    check(&app, &state)
        .await
        .map_err(|e| format!("Couldn't check for updates: {e}\nCheck your connection and try again, or download from {RELEASES_URL}."))?;
    Ok(status(&app, &state))
}

/// Downloads, verifies and launches the installer for the version the user confirmed.
#[tauri::command]
pub async fn update_install(state: State<'_, AppState>, version: String) -> CmdResult<()> {
    require_ready(current_gate(&state))?;
    let _one = DOWNLOADING.try_lock().map_err(|_| "An update is already being installed.".to_string())?;
    check_idle(&state)?;
    let found = crate::relock(&FOUND).clone();
    let mut update = found
        .filter(|u| u.version == version)
        .ok_or_else(|| "That update is no longer the latest one found. Check for updates again.".to_string())?;
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let download = || async {
        update.download(|_, _| {}, || {}).await.map_err(|e| {
            format!("Couldn't download the update: {e}\nNothing was installed. Try again, or download from {RELEASES_URL}.")
        })
    };
    let bytes = gated(current_gate(&state), download).await?;
    // The download takes a while: check again, with new turns held off until the launch.
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        let _turns = TURNS.install()?;
        // No save point or rebase may be cut off by the exit.
        let _git = crate::trunk::lock();
        require_ready(current_gate(&state))?;
        check_idle(&state)?;
        // Verifies again, then exits this process once Windows has started the installer.
        update.install(bytes).map_err(|e| {
            format!("Couldn't start the installer: {e}\nOpen terminals and run scripts may have been stopped. Try again, or download from {RELEASES_URL}.")
        })
    })
    .await
    .map_err(crate::err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gate_needs_a_key_and_the_setting() {
        for enabled in [false, true] {
            assert_eq!(gate(None, enabled), Gate::NoKey);
            assert_eq!(gate(Some(""), enabled), Gate::NoKey);
            assert_eq!(gate(Some("  \n"), enabled), Gate::NoKey);
        }
        assert_eq!(gate(Some("key"), false), Gate::Off);
        assert_eq!(gate(Some("key"), true), Gate::Ready);
        assert_eq!(clean_key(Some(" key\n")), Some("key"));
    }

    #[tokio::test]
    async fn no_request_is_made_unless_ready() {
        for closed in [Gate::NoKey, Gate::Off] {
            let result: Result<(), String> = gated(closed, || -> std::future::Ready<_> { panic!("request made") }).await;
            assert!(result.is_err());
        }
        assert_eq!(gated(Gate::Ready, || async { Ok(1) }).await, Ok(1));
    }

    #[test]
    fn status_hides_a_found_update_unless_ready() {
        let found = Found { version: "9.0.0".into(), notes: None, date: None };
        let none = status_of(None, true, "1.0.0".into(), Some(found.clone()));
        assert!(!none.available && none.found.is_none());
        let off = status_of(Some("key"), false, "1.0.0".into(), Some(found.clone()));
        assert!(off.available && !off.enabled && off.found.is_none());
        assert_eq!(status_of(Some("key"), true, "1.0.0".into(), Some(found.clone())).found, Some(found));
    }

    #[test]
    fn install_is_refused_while_an_agent_runs() {
        let db = crate::db::Db::memory();
        db.insert_repo(&crate::db::Repo { id: "r".into(), name: "repo".into(), base_branch: "main".into(), path: "p".into(), trusted: true }).unwrap();
        let ws = Workspace { id: "w".into(), repo_id: "r".into(), name: "Fix login".into(), agent: "claude".into(), status: "idle".into(), ..Default::default() };
        db.insert_workspace(&ws).unwrap();
        assert!(refuse_running(&db.workspaces().unwrap()).is_ok());
        db.set_status("w", "running").unwrap();
        assert!(refuse_running(&db.workspaces().unwrap()).unwrap_err().contains("Fix login"));
    }

    #[test]
    fn sends_and_installer_launch_exclude_each_other() {
        let turns = TurnGate::new();
        let sending = turns.send().unwrap();
        assert!(turns.install().is_err());
        drop(sending);
        let installing = turns.install().unwrap();
        assert!(turns.send().is_err());
        assert!(turns.install().is_err());
        drop(installing);
        assert!(turns.send().is_ok());
    }

    #[test]
    fn injected_config_is_what_the_plugin_reads() {
        let config: tauri_plugin_updater::Config = serde_json::from_value(plugin_config("key")).unwrap();
        assert_eq!(config.pubkey, "key");
        assert!(config.require_signed_version);
        assert!(!config.allow_downgrades && !config.dangerous_insecure_transport_protocol);
        // Why the section is injected: the plugin cannot load from a missing one.
        assert!(serde_json::from_value::<tauri_plugin_updater::Config>(serde_json::Value::Null).is_err());
        assert!(ENDPOINT.starts_with("https://"));
    }
}
