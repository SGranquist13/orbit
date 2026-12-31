//! Agent Toolbox: a plan, then an unattended implement, test and review loop in a worktree of its own.
//! It drives existing parts of Orbit (workspaces, sessions, checks, save points, Ship) rather than
//! being a second engine. Every command that touches a project needs that project trusted and the
//! agent access choice made; the library of toolboxes itself needs neither, and stopping never does.
mod agent;
pub mod config;
mod detect;
pub(crate) use detect::lockfile_runner;
mod engine;
mod exec;
mod finish;
mod lanes;
mod prompts;
pub mod runs;
mod store;
pub(crate) use exec::Masker;
pub(crate) use config::Severity;
pub(crate) use engine::peek_diff as change_diff;
#[cfg(test)]
pub(crate) use engine::diff as engine_diff;

use crate::agent::{AgentEvent, AgentKind};
use crate::signin::{self, SignIn};
use crate::{err, relock, AppHandle, AppState, CmdResult, Command};
use config::{HandoffAction, Source, Toolbox};
use runs::{Cancel, Internal, Plan, Record, RunState, ToolboxRun};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::Ordering;
use tauri::State;


/// Longest task text.
const TASK_BYTES: usize = 20_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub toolbox: Toolbox,
    pub source: Source,
    pub commands: Vec<String>,
    pub commands_approved: bool,
    pub commands_hash: String,
    pub problem: Option<String>,
    pub warnings: Vec<String>,
    /// Why a built-in toolbox has these test commands.
    pub test_notes: Vec<String>,
    /// The project's check command, to offer as a test command.
    pub check_command: Option<String>,
}

/// A saved toolbox plus what the import did not use.
#[derive(Debug, Clone, Serialize)]
pub struct Imported {
    #[serde(flatten)]
    pub toolbox: Toolbox,
    pub warnings: Vec<String>,
}

/// The check in front of everything that reads or runs a project. `what` names the blocked action.
pub(crate) fn gate(state: &AppState, repo_id: &str, what: &str) -> anyhow::Result<crate::db::Repo> {
    let db = state.db();
    db.require_access()?;
    db.require_trusted_repo(repo_id, what)?;
    db.repo(repo_id)
}

pub(crate) fn resolve(state: &AppState, repo_id: &str, override_id: Option<&str>) -> anyhow::Result<Resolution> {
    let repo = gate(state, repo_id, "reading the project's toolbox")?;
    let (bound, saved) = {
        let db = state.db();
        (db.bound_toolbox(repo_id)?, db.saved_toolboxes()?)
    };
    let config::Found { mut toolbox, source, problem, warnings } =
        config::resolve(Path::new(&repo.path), override_id, bound.as_deref(), |id| saved.iter().find(|t| t.id == id).cloned());
    let path = Path::new(&repo.path);
    let own_check = state.db().check_command(repo_id)?;
    let added = detect::add_check(&mut toolbox, own_check.as_deref());
    let test_notes = if toolbox.builtin { detect::notes(&toolbox, path, added) } else { vec![] };
    // The check Orbit would guess is only worth offering when there is nothing else to run.
    let check_command = crate::checks::effective(path, own_check.as_deref())
        .filter(|_| toolbox.environment.test.is_empty() || own_check.is_some());
    let commands_hash = config::commands_hash(&toolbox);
    let commands = config::commands(&toolbox);
    // Built-in and saved toolboxes are the user's own; only the project's file needs a yes.
    let commands_approved = source != Source::Project || state.db().commands_approved(repo_id, &commands_hash)?;
    Ok(Resolution { toolbox, source, commands, commands_approved, commands_hash, problem, warnings, test_notes, check_command })
}

/// A run planned from the project's file only goes on while that file says what it did at planning
/// and that is approved. What the user changed for the run is theirs and is not part of the comparison.
pub(crate) fn commands_still_approved(state: &AppState, repo_id: &str, run: &Internal) -> Result<(), String> {
    let now = resolve(state, repo_id, Some(config::PROJECT_ID)).map_err(err)?;
    let planned = run.project_hash.clone().unwrap_or_else(|| config::commands_hash(&run.toolbox));
    if now.problem.is_some() || now.commands_hash != planned {
        return Err("The project's toolbox file or its commands changed since this run was planned. Put the file back and resume, or start a new run.".into());
    }
    if !now.commands_approved {
        return Err("Approve the project's toolbox and its commands in New run first, then resume.".into());
    }
    Ok(())
}

fn find(state: &AppState, id: &str) -> Result<Toolbox, String> {
    if let Some(t) = config::builtin(id, None) {
        return Ok(t);
    }
    state.db().saved_toolbox(id).map_err(err)?.ok_or_else(|| "That toolbox no longer exists.".to_string())
}

#[tauri::command]
pub fn toolbox_list(state: State<AppState>) -> CmdResult<Vec<Toolbox>> {
    let saved = state.db().saved_toolboxes().map_err(err)?;
    Ok(config::templates().into_iter().chain(saved).collect())
}

/// Saves a copy for a built-in (they cannot be changed) or a new toolbox.
fn save(state: &AppState, mut toolbox: Toolbox) -> Result<Toolbox, String> {
    let problems = config::validate(&toolbox);
    if !problems.is_empty() {
        return Err(problems.join("\n"));
    }
    if toolbox.id.is_empty() || toolbox.id == config::PROJECT_ID || config::is_builtin_id(&toolbox.id) {
        toolbox.id = uuid::Uuid::new_v4().to_string();
    }
    toolbox.builtin = false;
    state.db().save_toolbox(&toolbox).map_err(err)?;
    Ok(toolbox)
}

#[tauri::command]
pub fn toolbox_save(state: State<AppState>, toolbox: Toolbox) -> CmdResult<Toolbox> {
    save(&state, toolbox)
}

#[tauri::command]
pub fn toolbox_delete(state: State<AppState>, id: String) -> CmdResult<()> {
    if config::is_builtin_id(&id) {
        return Err("Built-in toolboxes cannot be deleted.".into());
    }
    state.db().delete_toolbox(&id).map_err(err)
}

#[tauri::command]
pub fn toolbox_validate(toolbox: Toolbox) -> Vec<String> {
    config::validate(&toolbox)
}

#[tauri::command]
pub fn toolbox_import(state: State<AppState>, yaml: String) -> CmdResult<Imported> {
    let (toolbox, warnings) = config::parse_yaml(&yaml)?;
    Ok(Imported { toolbox: save(&state, toolbox)?, warnings })
}

#[tauri::command]
pub fn toolbox_export(state: State<AppState>, id: String) -> CmdResult<String> {
    config::to_yaml(&find(&state, &id)?)
}

#[tauri::command]
pub fn toolbox_bind(state: State<AppState>, repo_id: String, toolbox_id: Option<String>) -> CmdResult<()> {
    gate(&state, &repo_id, "binding a toolbox").map_err(err)?;
    if let Some(id) = &toolbox_id {
        find(&state, id)?;
    }
    state.db().bind_toolbox(&repo_id, toolbox_id.as_deref()).map_err(err)
}

#[tauri::command]
pub fn toolbox_resolve(state: State<AppState>, repo_id: String, toolbox_id: Option<String>) -> CmdResult<Resolution> {
    resolve(&state, &repo_id, toolbox_id.as_deref()).map_err(err)
}

/// Approves the commands the user was just shown, identified by `hash`, so nothing that changed in
/// between is approved unseen.
#[tauri::command]
pub fn toolbox_approve_commands(state: State<AppState>, repo_id: String, hash: String) -> CmdResult<Resolution> {
    let found = resolve(&state, &repo_id, None).map_err(err)?;
    if let Some(problem) = found.problem {
        return Err(problem);
    }
    if found.source != Source::Project || found.commands_hash != hash {
        return Err("The project's commands changed since you saw them. Review them again.".into());
    }
    state.db().approve_commands(&repo_id, &hash).map_err(err)?;
    resolve(&state, &repo_id, None).map_err(err)
}

/// The largest toolbox file read in.
const YAML_BYTES: u64 = 64 * 1024;

/// A toolbox file's text, for the user to read before importing it. None when they picked nothing:
/// only the user chooses the path.
#[tauri::command]
pub async fn toolbox_open_text(app: AppHandle) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title("Import toolbox").add_filter("Toolbox YAML", &["yaml", "yml"]).blocking_pick_file()
    })
    .await
    .map_err(err)?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || read_yaml(&path)).await.map_err(err)?.map(Some)
}

fn read_yaml(path: &std::path::Path) -> Result<String, String> {
    use std::io::Read;
    let yaml = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("yaml") || e.eq_ignore_ascii_case("yml"));
    if !yaml {
        return Err("Choose a .yaml or .yml file.".into());
    }
    let unreadable = |e: std::io::Error| format!("Could not read {}: {e}", path.display());
    // Checked before opening: opening a pipe would wait for ever.
    if !std::fs::metadata(path).map_err(unreadable)?.is_file() {
        return Err("Choose a file, not a folder or a device.".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path).map_err(unreadable)?.take(YAML_BYTES + 1).read_to_end(&mut bytes).map_err(unreadable)?;
    if bytes.len() as u64 > YAML_BYTES {
        return Err("That file is larger than 64 KB, too large for a toolbox.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "That file is not UTF-8 text.".to_string())?;
    Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// Asks where to save a plan or a toolbox, and writes it there. Only the user picks the path. Returns
/// whether it was saved.
#[tauri::command]
pub async fn toolbox_save_text(app: AppHandle, name: String, text: String) -> CmdResult<bool> {
    use tauri_plugin_dialog::DialogExt;
    if text.len() > 1024 * 1024 {
        return Err("That is too long to save.".into());
    }
    let name: String = name.chars().filter(|c| c.is_alphanumeric() || " ._-".contains(*c)).take(100).collect();
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_title("Save").set_file_name(name).blocking_save_file())
        .await
        .map_err(err)?;
    let Some(picked) = picked else { return Ok(false) };
    let path = picked.into_path().map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::code::fs::replace_file(&path, text.as_bytes()).map_err(|e| format!("Could not save {}: {e}", path.display()))
    })
    .await
    .map_err(err)??;
    Ok(true)
}

// ---- runs ----

/// Every agent a run of `toolbox` calls on this computer's sign-in: planner, implementer and reviewers.
fn agents_of(toolbox: &Toolbox) -> Vec<AgentKind> {
    let stages = [&toolbox.planner, &toolbox.implementer].map(|s| (s.agent, s.model.as_deref()));
    let lanes = toolbox.lanes.iter().filter(|l| l.enabled).map(|l| (l.agent.unwrap_or(toolbox.planner.agent), l.model.as_deref()));
    let mut agents = vec![];
    for (kind, model) in stages.into_iter().chain(lanes) {
        if model.and_then(crate::agent::local_model).is_none() && !agents.contains(&kind) {
            agents.push(kind);
        }
    }
    agents
}

/// Refuses before anything is made or started when an agent the run needs is definitely signed out.
/// `anyway` is the user saying, for this one call, that the check is wrong.
async fn signed_in(state: &AppState, toolbox: &Toolbox, anyway: Option<bool>) -> Result<(), String> {
    if anyway == Some(true) {
        return Ok(());
    }
    for kind in agents_of(toolbox) {
        if signin::status(&state.home, kind).await == SignIn::SignedOut {
            return Err(signin::signed_out_message(kind));
        }
    }
    Ok(())
}

/// Creates the run's workspace and starts the read-only planner. Returns at once.
#[tauri::command]
pub async fn toolbox_plan(app: AppHandle, state: State<'_, AppState>, repo_id: String, task: String, toolbox_id: Option<String>, options: Option<config::RunOptions>, anyway: Option<bool>) -> CmdResult<ToolboxRun> {
    let state: AppState = state.inner().clone();
    let repo = gate(&state, &repo_id, "planning with an agent").map_err(err)?;
    let task = task.trim().to_string();
    if task.is_empty() {
        return Err("Describe the task to plan.".into());
    }
    if task.len() > TASK_BYTES {
        return Err(format!("Keep the task under {TASK_BYTES} characters, or point to a file in the project."));
    }
    let mut found = resolve(&state, &repo_id, toolbox_id.as_deref()).map_err(err)?;
    if let Some(problem) = found.problem.take() {
        return Err(problem);
    }
    // Taken before the options: approval is of the file, and they are the user's own.
    let project_hash = (found.source == Source::Project).then(|| found.commands_hash.clone());
    if let Some(options) = options {
        options.apply(&mut found.toolbox);
    }
    let problems = config::validate(&found.toolbox);
    if !problems.is_empty() {
        return Err(problems.join("\n"));
    }
    signed_in(&state, &found.toolbox, anyway).await?;
    let ws = engine::create_workspace(&app, &state, &repo, &found.toolbox, &task).await?;
    let ts = crate::db::now();
    let t = found.toolbox;
    let run = ToolboxRun {
        id: uuid::Uuid::new_v4().to_string(),
        repo_id,
        workspace_id: Some(ws.id.clone()),
        toolbox_id: t.id.clone(),
        toolbox_name: t.name.clone(),
        task: exec::Masker::load(&[Path::new(&repo.path)]).mask(&task),
        state: RunState::Planning,
        resume_from: None,
        iteration: 0,
        max_iterations: t.limits.max_iterations,
        plan: None,
        lanes: vec![],
        findings: vec![],
        tests: None,
        tokens_used: 0,
        tokens_by_step: Default::default(),
        calls: vec![],
        max_tokens: t.limits.max_tokens,
        active_seconds: 0,
        max_minutes: t.limits.max_minutes,
        additions: 0,
        deletions: 0,
        files: 0,
        reason: None,
        pr_url: None,
        actions: vec![],
        can_resume: false,
        markdown_differs: false,
        shipping: false,
        sign_in: None,
        created_at: ts,
        updated_at: ts,
    };
    let mut rec = Record { internal: Internal::new(t, found.source), run };
    rec.internal.project_hash = project_hash;
    rec.internal.notes = found.warnings;
    let claim = runs::claim(&rec.run.id, Some(&ws.id))?;
    runs::publish(&app, &state, &mut rec);
    crate::diagnostics::note(&state.home, "toolbox run started");
    let started = rec.run.clone();
    launch(&app.clone(), &state.clone(), claim.run_id.clone(), engine::plan(app, state, claim, rec));
    Ok(started)
}

fn load(state: &AppState, run_id: &str) -> Result<Record, String> {
    state.db().toolbox_run(run_id).map_err(err)
}

/// Takes ownership of an idle run and reads it.
fn own(state: &AppState, run_id: &str) -> Result<(runs::Claim, Record), String> {
    let claim = runs::claim(run_id, None)?;
    let rec = load(state, run_id)?;
    *relock(&claim.control.workspace_id) = rec.run.workspace_id.clone();
    Ok((claim, rec))
}

/// Saves the user's edits to a plan that is waiting for approval.
#[tauri::command]
pub fn toolbox_plan_save(app: AppHandle, state: State<AppState>, run_id: String, mut plan: Plan) -> CmdResult<ToolboxRun> {
    let (claim, mut rec) = own(&state, &run_id)?;
    gate(&state, &rec.run.repo_id, "editing a plan").map_err(err)?;
    if rec.run.state != RunState::AwaitingApproval {
        return Err("A plan can only be edited while it waits for your approval.".into());
    }
    if plan.summary.trim().is_empty() && plan.steps.is_empty() && plan.markdown.trim().is_empty() {
        return Err("The plan is empty.".into());
    }
    if serde_json::to_string(&plan).map_err(err)?.len() > 4 * TASK_BYTES {
        return Err("The plan is too long.".into());
    }
    let old = rec.run.plan.clone().unwrap_or_default();
    let fields_changed = (&old.summary, &old.files_to_modify, &old.steps, &old.risks) != (&plan.summary, &plan.files_to_modify, &plan.steps, &plan.risks);
    // The implementer reads the markdown, so it must follow edits made to the fields alone.
    if plan.markdown.trim().is_empty() || (fields_changed && plan.markdown == old.markdown) {
        plan.markdown = plan.render();
    }
    let masker = exec::Masker::load(&[]);
    let mut value = serde_json::to_value(&plan).map_err(err)?;
    masker.mask_json(&mut value);
    rec.run.plan = Some(serde_json::from_value(value).map_err(err)?);
    let run = rec.run.clone();
    engine::settle(&app, &state, claim, rec);
    Ok(run)
}

#[tauri::command]
pub fn toolbox_runs(state: State<AppState>, repo_id: Option<String>) -> CmdResult<Vec<ToolboxRun>> {
    let list = state.db().toolbox_runs(repo_id.as_deref()).map_err(err)?;
    let current = |mut rec: Record| {
        rec.refresh(runs::control(&rec.run.id).is_some());
        rec.run
    };
    Ok(list.into_iter().map(current).collect())
}

/// Stops a run. Never gated: stopping must always work.
#[tauri::command]
pub fn toolbox_stop(app: AppHandle, state: State<AppState>, run_id: String) -> CmdResult<()> {
    if let Some(control) = runs::control(&run_id) {
        control.cancel(Cancel::Stopped);
        return Ok(());
    }
    let (claim, mut rec) = own(&state, &run_id)?;
    // A run shown as working with nothing working on it (a crashed task) can be stopped too.
    if matches!(rec.run.state, RunState::AwaitingApproval | RunState::Interrupted) || rec.run.state.working() {
        rec.run.resume_from = rec.run.resume_from.or(Some(rec.run.state));
        rec.run.state = RunState::Stopped;
        rec.run.reason = Some(Cancel::Stopped.reason().into());
        engine::settle(&app, &state, claim, rec);
    } else if rec.run.shipping {
        lost_shipping(&mut rec);
        engine::settle(&app, &state, claim, rec);
    }
    Ok(())
}

/// A draft PR that nothing is opening any more. The run keeps the state it had.
fn lost_shipping(rec: &mut Record) {
    rec.run.shipping = false;
    let what = "Orbit stopped while it was opening the draft PR. Check the run's chat and GitHub before trying again.";
    rec.run.reason = Some(finish::shipping_reason(what, rec.run.reason.as_deref()));
}

/// What the plan screen needs to estimate the rest of a run: its toolbox, and the size of what the plan
/// names.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSize {
    pub toolbox: config::Toolbox,
    pub bytes: u64,
    pub new_files: u32,
}

/// Most files of a plan that are looked at, and the most of one file that counts.
const SIZED_FILES: usize = 50;
const SIZED_BYTES: u64 = 200_000;

/// Sizes only, of files inside `root`; a name that is absolute, climbs out or goes through a link out of
/// it counts for nothing. One that is not there will be new.
fn sized(root: &Path, files: &[String]) -> (u64, u32) {
    let (mut bytes, mut new_files) = (0, 0);
    let Ok(real_root) = dunce::canonicalize(root) else { return (0, 0) };
    for file in files.iter().take(SIZED_FILES).filter(|f| config::safe_relative(f)) {
        match dunce::canonicalize(root.join(file)) {
            Ok(real) if real.starts_with(&real_root) => bytes += real.metadata().ok().filter(|m| m.is_file()).map_or(0, |m| m.len().min(SIZED_BYTES)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => new_files += 1,
            _ => {}
        }
    }
    (bytes, new_files)
}

#[tauri::command]
pub async fn toolbox_plan_size(state: State<'_, AppState>, run_id: String) -> CmdResult<PlanSize> {
    let state: AppState = state.inner().clone();
    let rec = load(&state, &run_id)?;
    let (_, path) = engine::worktree(&state, &rec)?;
    let files = rec.run.plan.map(|p| p.files_to_modify).unwrap_or_default();
    let (bytes, new_files) = tauri::async_runtime::spawn_blocking(move || sized(&path, &files)).await.map_err(err)?;
    Ok(PlanSize { toolbox: rec.internal.toolbox, bytes, new_files })
}

/// Forgets a run. Its workspace and changes are kept.
#[tauri::command]
pub fn toolbox_dismiss(state: State<AppState>, run_id: String) -> CmdResult<()> {
    let (_claim, _) = own(&state, &run_id)?;
    state.db().delete_toolbox_run(&run_id).map_err(err)
}

/// Starts the implement, test and review loop of an approved plan. Returns at once.
#[tauri::command]
pub async fn toolbox_implement(app: AppHandle, state: State<'_, AppState>, run_id: String, anyway: Option<bool>) -> CmdResult<()> {
    let state: AppState = state.inner().clone();
    let (claim, mut rec) = own(&state, &run_id)?;
    gate(&state, &rec.run.repo_id, "implementing a plan").map_err(err)?;
    if rec.run.state != RunState::AwaitingApproval || rec.run.plan.is_none() {
        return Err("There is no plan waiting for approval in this run.".into());
    }
    if rec.internal.source == Source::Project {
        commands_still_approved(&state, &rec.run.repo_id, &rec.internal)?;
    }
    idle_workspace(&state, &rec)?;
    signed_in(&state, &rec.internal.toolbox, anyway).await?;
    rec.internal.approved = rec.run.plan.clone().map(|plan| runs::Approved { at: crate::db::now(), plan });
    start(app, state, claim, &mut rec);
    Ok(())
}

fn idle_workspace(state: &AppState, rec: &Record) -> Result<(), String> {
    let (ws, _) = engine::worktree(state, rec)?;
    if ws.status == "running" || crate::simplify::active(&ws.id) || crate::goals::active(state, &ws.id) {
        return Err("Wait for the work in the run's workspace to finish first.".into());
    }
    Ok(())
}

fn start(app: AppHandle, state: AppState, claim: runs::Claim, rec: &mut Record) {
    rec.run.state = RunState::Preflight;
    (rec.run.resume_from, rec.run.reason) = (None, None);
    runs::publish(&app, &state, rec);
    crate::diagnostics::note(&state.home, "toolbox run started");
    launch(&app.clone(), &state.clone(), claim.run_id.clone(), engine::drive(app, state, claim, rec.clone()));
}

/// Picks up a run that was interrupted, stopped or failed, or gives one that gave up a further
/// allowance of passes, tokens and time.
#[tauri::command]
pub async fn toolbox_resume(app: AppHandle, state: State<'_, AppState>, run_id: String, anyway: Option<bool>) -> CmdResult<()> {
    let state: AppState = state.inner().clone();
    let (claim, mut rec) = own(&state, &run_id)?;
    gate(&state, &rec.run.repo_id, "resuming a run").map_err(err)?;
    if !rec.resumable() {
        return Err("This run cannot be resumed. Plan the task again.".into());
    }
    idle_workspace(&state, &rec)?;
    // Going back to the plan's approval calls no agent.
    if rec.run.plan.is_none() || rec.run.resume_from != Some(RunState::AwaitingApproval) {
        signed_in(&state, &rec.internal.toolbox, anyway).await?;
    }
    if rec.run.plan.is_none() {
        rec.run.state = RunState::Planning;
        (rec.run.resume_from, rec.run.reason) = (None, None);
        runs::publish(&app, &state, &mut rec);
        launch(&app.clone(), &state.clone(), claim.run_id.clone(), engine::plan(app, state, claim, rec));
        return Ok(());
    }
    if rec.run.resume_from == Some(RunState::AwaitingApproval) {
        rec.run.state = RunState::AwaitingApproval;
        (rec.run.resume_from, rec.run.reason) = (None, None);
        engine::settle(&app, &state, claim, rec);
        return Ok(());
    }
    if rec.run.state == RunState::Escaped {
        fresh_allowance(&mut rec);
        rec.run.max_iterations = rec.run.iteration + rec.internal.toolbox.limits.max_iterations;
        if rec.internal.next == runs::Step::Evaluate {
            rec.internal.next = runs::Step::Test;
        }
        rec.internal.polish = false;
    }
    start(app, state, claim, &mut rec);
    Ok(())
}

/// The user asked for more: history starts over and the token and time limits move up by one budget.
fn fresh_allowance(rec: &mut Record) {
    rec.internal.signatures.clear();
    rec.internal.diff_hashes.clear();
    rec.internal.ms_base = rec.internal.active_ms;
    rec.run.max_tokens = rec.internal.toolbox.limits.max_tokens.map(|n| rec.run.tokens_used + n);
}

/// Acts on a finished run: open a draft PR, commit, one more pass over the leftovers, or send a
/// follow-up message. `text` is the commit message or the follow-up.
#[tauri::command]
pub async fn toolbox_finish(app: AppHandle, state: State<'_, AppState>, run_id: String, action: HandoffAction, text: Option<String>) -> CmdResult<ToolboxRun> {
    let state: AppState = state.inner().clone();
    let (claim, mut rec) = own(&state, &run_id)?;
    gate(&state, &rec.run.repo_id, "finishing a run").map_err(err)?;
    let text = text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    if text.as_ref().is_some_and(|t| t.len() > TASK_BYTES) {
        return Err(format!("Keep it under {TASK_BYTES} characters."));
    }
    let state_now = rec.run.state;
    let left = rec.run.findings.iter().any(|f| f.status == runs::FindingStatus::Open);
    if action == HandoffAction::FixRemaining && rec.run.state == RunState::Handoff && !left {
        return Err("No findings remain.".into());
    }
    if !rec.allows(action) {
        return Err("That action is not available for this run as it stands.".into());
    }
    idle_workspace(&state, &rec)?;
    match action {
        HandoffAction::CommitLocal => {
            let result = finish::commit_local(&state, &rec, text).await?;
            rec.run.state = RunState::Complete;
            rec.run.reason = Some(result);
            rec.refresh(false);
            let run = rec.run.clone();
            engine::settle(&app, &state, claim, rec);
            Ok(run)
        }
        HandoffAction::DraftPr => {
            rec.run.reason = Some(finish::shipping_reason(finish::OPENING, rec.run.reason.as_deref()));
            rec.run.shipping = true;
            runs::publish(&app, &state, &mut rec);
            let run = rec.run.clone();
            launch(&app.clone(), &state.clone(), claim.run_id.clone(), finish::draft_pr(app, state, claim, rec, state_now));
            Ok(run)
        }
        HandoffAction::FixRemaining => {
            fresh_allowance(&mut rec);
            rec.internal.polish = true;
            rec.internal.next = runs::Step::Implement;
            rec.run.iteration += 1;
            rec.run.max_iterations = rec.run.max_iterations.max(rec.run.iteration);
            start(app, state, claim, &mut rec);
            Ok(rec.run)
        }
        HandoffAction::FollowUp => {
            let text = text.ok_or("Write the follow-up first.")?;
            let ws = rec.run.workspace_id.clone().ok_or("This run has no workspace.")?;
            // Released first: from here on the chat is an ordinary one.
            drop(claim);
            crate::send(&app, &state, &ws, text.clone(), None, text).map_err(err)?;
            rec.run.state = RunState::Complete;
            rec.run.reason = Some("Your follow-up was sent to the run's workspace; carry on there.".into());
            runs::publish(&app, &state, &mut rec);
            Ok(rec.run)
        }
    }
}

// ---- hooks ----

#[cfg(test)]
static TASKS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, tokio::task::AbortHandle>>> =
    std::sync::LazyLock::new(Default::default);

pub(crate) fn launch(app: &AppHandle, state: &AppState, run_id: String, work: impl std::future::Future<Output = ()> + Send + 'static) {
    let task = tauri::async_runtime::spawn(work);
    #[cfg(test)]
    let task = {
        let abort = task.inner().abort_handle();
        relock(&TASKS).insert(run_id.clone(), abort);
        task
    };
    let (app, state) = (app.clone(), state.clone());
    tauri::async_runtime::spawn(async move {
        let failed = matches!(task.await, Err(tauri::Error::JoinError(e)) if e.is_panic());
        if !failed {
            return;
        }
        let Ok(rec) = state.db().toolbox_run(&run_id) else { return };
        // The agent of the turn that was cut off must not go on writing.
        let session = rec.run.workspace_id.as_ref().and_then(|ws| state.sessions_lock().remove(ws));
        if let Some(session) = session {
            session.shutdown().await;
        }
        recover_run(&app, &state, rec, "Orbit hit an internal error while this run was working. Resume to continue from the same stage.");
    });
}

/// Tests only: ends the run's task as a crash would, saving nothing and running no teardown.
#[cfg(test)]
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn test_crash(run_id: &str) {
    let task = relock(&TASKS).remove(run_id);
    if let Some(task) = task {
        task.abort();
    }
}

/// Said when `/toolbox ...` turns up where only a message to an agent can go.
pub const COMMAND_REFUSED: &str = "Orbit runs /toolbox commands itself, so they are not sent to an agent. Type them in a workspace's chat box on this computer.";

/// Keeps a command meant for Orbit from reaching an agent, now or later. As `isToolboxCommand` in the window.
pub fn refuse_command(text: &str) -> anyhow::Result<()> {
    let head = text.trim_start().split(char::is_whitespace).next().unwrap_or_default();
    anyhow::ensure!(!head.eq_ignore_ascii_case("/toolbox"), COMMAND_REFUSED);
    Ok(())
}

/// What a refused message says. The window looks for it to offer taking the run over
/// (`lib/toolbox/takeover.ts`).
pub const BUSY: &str = "An Agent Toolbox run is working in this chat. Stop it first, or take it over.";

thread_local! {
    /// Set on the thread while the run hands its own message to the send path.
    static RUN_SENDING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn as_run<T>(send: impl FnOnce() -> T) -> T {
    RUN_SENDING.set(true);
    let out = send();
    RUN_SENDING.set(false);
    out
}

/// Said from the moment a run is told to stop until it has let go: ending it still shuts the agent
/// down and may roll the worktree back, so anything let in now could be lost. Must not contain
/// [`BUSY`], which offers a takeover.
pub const STOPPING: &str = "The run is stopping, try again in a moment.";

/// Refuses anyone else's message into a chat a run is working in. Every send path asks this.
pub fn admit(workspace_id: &str) -> anyhow::Result<()> {
    if RUN_SENDING.get() {
        return Ok(());
    }
    match runs::control_for_workspace(workspace_id).map(|c| c.cancelled()) {
        None | Some(Some(Cancel::TookOver)) => Ok(()),
        Some(None) => anyhow::bail!(BUSY),
        Some(Some(_)) => anyhow::bail!(STOPPING),
    }
}

/// How long a takeover waits for the run's turn, and then for the run itself, to end.
const TAKEOVER_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// The user chose to take the run over: it stops, and the chat is theirs. `end_turn` is for what
/// cannot happen beside a running turn (Ship, a goal, a new session): the turn is interrupted and
/// over by the time this returns.
#[tauri::command]
pub async fn toolbox_take_over(app: AppHandle, state: State<'_, AppState>, workspace_id: String, end_turn: Option<bool>) -> CmdResult<()> {
    let state: AppState = state.inner().clone();
    let Some(control) = runs::control_for_workspace(&workspace_id) else { return Ok(()) };
    control.cancel(Cancel::TookOver);
    if control.cancelled() != Some(Cancel::TookOver) {
        return Err(STOPPING.into());
    }
    if end_turn != Some(true) {
        return Ok(());
    }
    let running = || state.db().workspace(&workspace_id).is_ok_and(|w| w.status == "running");
    if running() {
        let session = state.sessions_lock().get(&workspace_id).cloned();
        if let Some(s) = session {
            s.send(Command::Interrupt);
        }
        let deadline = std::time::Instant::now() + TAKEOVER_WAIT;
        while running() && std::time::Instant::now() < deadline {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        // An agent that will not stop is ended, so that what was asked for can still happen.
        if running() {
            let taken = state.sessions_lock().remove(&workspace_id);
            if let Some(s) = taken {
                s.shutdown().await;
            }
            if running() {
                crate::on_agent_event(&app, &state, &workspace_id, AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: false, error: None, interrupted: true });
            }
        }
    }
    // The run's teardown may take longer; it no longer holds anything up once this wait is over.
    let deadline = std::time::Instant::now() + TAKEOVER_WAIT;
    while runs::control_for_workspace(&workspace_id).is_some() && std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    Ok(())
}

/// True while a run is working in this workspace: nothing else may rebase, rewind or check it.
pub fn busy(workspace_id: &str) -> bool {
    runs::control_for_workspace(workspace_id).is_some_and(|c| c.cancelled() != Some(Cancel::TookOver))
}

/// True while any run is working.
pub fn any_busy(state: &AppState) -> bool {
    let ids: Vec<String> = state.db().workspaces().unwrap_or_default().into_iter().map(|w| w.id).collect();
    ids.iter().any(|id| busy(id))
}

/// Cancels the run working in a workspace: it lost its trust or is being archived.
pub fn stop_workspace(workspace_id: &str, why: Cancel) {
    if let Some(c) = runs::control_for_workspace(workspace_id) {
        c.cancel(why);
    }
}

/// Stops the run in a workspace and waits for it to let go: its teardown still needs the folder.
pub async fn stop_and_wait(workspace_id: &str) {
    stop_workspace(workspace_id, Cancel::Stopped);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(600);
    while runs::control_for_workspace(workspace_id).is_some() && std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// An approval request of a run's workspace also shows in the run's output.
pub fn on_approval(app: &AppHandle, workspace_id: &str, summary: &str) {
    let Some(control) = runs::control_for_workspace(workspace_id) else { return };
    let masker = relock(&control.masker).clone().unwrap_or_default();
    if let Some(run_id) = runs::run_of(&control) {
        let line = format!("Waiting for your approval: {}. Answer it in the run's chat or the inbox; the run stays paused and its time budget keeps counting.", summary.lines().next().unwrap_or_default());
        runs::output(app, &run_id, &masker.mask(&line));
    }
}

/// A tool call's input with the run's secrets blanked, before it is stored.
pub fn mask_input(workspace_id: &str, mut input: serde_json::Value) -> serde_json::Value {
    if let Some(masker) = runs::control_for_workspace(workspace_id).and_then(|c| relock(&c.masker).clone()) {
        masker.mask_json(&mut input);
    }
    input
}

/// Called once the hub has finished with a workspace's event: a run waiting for that turn goes on.
/// True while the chat's session belongs to a run that leaves the user's connected apps out.
pub fn own_mcp_only(workspace_id: &str) -> bool {
    runs::control_for_workspace(workspace_id).is_some_and(|c| c.cancelled() != Some(Cancel::TookOver) && c.own_mcp_only.load(Ordering::SeqCst))
}

pub fn turn_over(workspace_id: &str) {
    if let Some(control) = runs::control_for_workspace(workspace_id) {
        engine::turn_over(&control);
    }
}

/// True while a run in this workspace still has something to decide: its base must not move on its own.
pub fn unfinished(state: &AppState, workspace_id: &str) -> bool {
    let runs = state.db().toolbox_runs(None).unwrap_or_default();
    runs.iter().any(|r| r.run.workspace_id.as_deref() == Some(workspace_id) && r.run.state != RunState::Complete)
}

/// Sees every agent event of a workspace a run is working in.
pub fn on_event(app: &AppHandle, workspace_id: &str, event: &AgentEvent) {
    let Some(control) = runs::control_for_workspace(workspace_id) else { return };
    if matches!(event, AgentEvent::UserMessage { .. }) {
        if !control.sending.load(Ordering::SeqCst) {
            control.cancel(Cancel::TookOver);
        }
        return;
    }
    if let Some(line) = engine::on_turn_event(&control, event) {
        let masker = relock(&control.masker).clone().unwrap_or_default();
        if let Some(run_id) = runs::run_of(&control) {
            runs::output(app, &run_id, &masker.mask(&line));
        }
    }
}

/// Secrets a run knows about are not written into its chat.
pub fn mask_event(workspace_id: &str, event: AgentEvent) -> AgentEvent {
    let Some(masker) = runs::control_for_workspace(workspace_id).and_then(|c| relock(&c.masker).clone()) else { return event };
    let Ok(mut value) = serde_json::to_value(&event) else { return event };
    masker.mask_json(&mut value);
    serde_json::from_value(value).unwrap_or(event)
}

/// At startup: whatever was being worked on was cut off. Owed teardowns run in the background.
pub fn recover(app: &AppHandle, state: &AppState) {
    // Taken first: the loop's own body needs the database.
    let runs = state.db().toolbox_runs(None).unwrap_or_default();
    for rec in runs {
        recover_run(app, state, rec, "Orbit closed while this run was working. Resume to continue from the same stage.");
    }
}

fn recover_run(app: &AppHandle, state: &AppState, mut rec: Record, reason: &str) {
    let cut_off = rec.run.state.working();
    if !cut_off && !rec.internal.teardown_owed && !rec.run.shipping {
        return;
    }
    let Ok(claim) = runs::claim(&rec.run.id, rec.run.workspace_id.as_deref()) else { return };
    if cut_off {
        rec.run.resume_from = Some(rec.run.state);
        rec.run.state = RunState::Interrupted;
        rec.run.reason = Some(reason.into());
        for lane in &mut rec.run.lanes {
            if matches!(lane.status, runs::LaneStatus::Queued | runs::LaneStatus::Running) {
                lane.status = runs::LaneStatus::Skipped;
            }
        }
    }
    if rec.run.shipping {
        lost_shipping(&mut rec);
    }
    // Saved now, so the window never shows a run as working when nothing is.
    if rec.internal.teardown_owed {
        runs::publish(app, state, &mut rec);
        tauri::async_runtime::spawn(engine::teardown_after_restart(app.clone(), state.clone(), claim, rec));
    } else {
        engine::settle(app, state, claim, rec);
    }
}

#[cfg(test)]
mod open_tests {
    use super::*;

    #[test]
    fn only_a_small_utf8_yaml_file_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let read = |name: &str, bytes: &[u8]| {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            read_yaml(&path)
        };
        assert_eq!(read("a.YML", b"\xef\xbb\xbfname: x\n").unwrap(), "name: x\n");
        assert_eq!(read("full.yaml", &vec![b'a'; YAML_BYTES as usize]).unwrap().len() as u64, YAML_BYTES);
        assert!(read("big.yaml", &vec![b'a'; YAML_BYTES as usize + 1]).unwrap_err().contains("64 KB"));
        assert!(read("b.yaml", b"\xff\xfe").unwrap_err().contains("UTF-8"));
        assert!(read("secrets.env", b"KEY=1").unwrap_err().contains(".yaml"));
        std::fs::create_dir(dir.path().join("d.yaml")).unwrap();
        assert!(read_yaml(&dir.path().join("d.yaml")).unwrap_err().contains("not a folder"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plan_is_sized_from_files_inside_the_workspace_only() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("work");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.rs"), vec![b'x'; 400]).unwrap();
        std::fs::write(root.join("big.bin"), vec![0; 300_000]).unwrap();
        std::fs::write(tmp.path().join("outside.txt"), "secret").unwrap();
        let outside = tmp.path().join("outside.txt").to_string_lossy().into_owned();
        let names: Vec<String> = ["src/a.rs", "big.bin", "src/new.rs", "../outside.txt", &outside, "src"].map(String::from).to_vec();
        assert_eq!(sized(&root, &names), (400 + SIZED_BYTES, 1));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(tmp.path(), root.join("out")).unwrap();
            assert_eq!(sized(&root, &["out/outside.txt".to_string()]), (0, 0));
        }
    }

    #[test]
    fn connected_apps_are_left_out_only_while_a_run_holds_the_chat() {
        let claim = runs::claim("apps-run", Some("apps-ws")).unwrap();
        assert!(!own_mcp_only("apps-ws"));
        claim.control.own_mcp_only.store(true, Ordering::SeqCst);
        assert!(own_mcp_only("apps-ws") && !own_mcp_only("another"));
        claim.control.cancel(Cancel::TookOver);
        assert!(!own_mcp_only("apps-ws"));
        drop(claim);
        assert!(!own_mcp_only("apps-ws"));
    }
}
