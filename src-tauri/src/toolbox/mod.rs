//! Agent Toolbox: a plan, then an unattended implement, test and review loop in a worktree of its own.
//! It drives existing parts of Orbit (workspaces, sessions, checks, save points, Ship) rather than
//! being a second engine. Every command that touches a project needs that project trusted and the
//! agent access choice made; the library of toolboxes itself needs neither, and stopping never does.
mod agent;
pub mod config;
mod engine;
mod exec;
mod prompts;
pub mod runs;
mod store;

use crate::{err, relock, AppHandle, AppState, CmdResult};
use config::{Source, Toolbox};
use runs::{Cancel, Internal, Plan, Record, RunState, ToolboxRun};
use serde::Serialize;
use std::path::Path;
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
    let (toolbox, source, problem) =
        config::resolve(Path::new(&repo.path), override_id, bound.as_deref(), |id| saved.iter().find(|t| t.id == id).cloned());
    let commands_hash = config::commands_hash(&toolbox);
    let commands = config::commands(&toolbox);
    // Built-in and saved toolboxes are the user's own; only the project's file needs a yes.
    let commands_approved = source != Source::Project || commands.is_empty() || state.db().commands_approved(repo_id, &commands_hash)?;
    Ok(Resolution { toolbox, source, commands, commands_approved, commands_hash, problem })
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

// ---- runs ----

/// Creates the run's workspace and starts the read-only planner. Returns at once.
#[tauri::command]
pub async fn toolbox_plan(app: AppHandle, state: State<'_, AppState>, repo_id: String, task: String, toolbox_id: Option<String>) -> CmdResult<ToolboxRun> {
    let state: AppState = state.inner().clone();
    let repo = gate(&state, &repo_id, "planning with an agent").map_err(err)?;
    let task = task.trim().to_string();
    if task.is_empty() {
        return Err("Describe the task to plan.".into());
    }
    if task.len() > TASK_BYTES {
        return Err(format!("Keep the task under {TASK_BYTES} characters, or point to a file in the project."));
    }
    let found = resolve(&state, &repo_id, toolbox_id.as_deref()).map_err(err)?;
    if let Some(problem) = found.problem {
        return Err(problem);
    }
    let problems = config::validate(&found.toolbox);
    if !problems.is_empty() {
        return Err(problems.join("\n"));
    }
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
        max_tokens: t.limits.max_tokens,
        active_seconds: 0,
        max_minutes: t.limits.max_minutes,
        additions: 0,
        deletions: 0,
        files: 0,
        reason: None,
        pr_url: None,
        created_at: ts,
        updated_at: ts,
    };
    let mut rec = Record { internal: Internal::new(t, found.source), run };
    let claim = runs::claim(&rec.run.id, Some(&ws.id))?;
    runs::publish(&app, &state, &mut rec);
    let started = rec.run.clone();
    tauri::async_runtime::spawn(engine::plan(app, state, claim, rec));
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
    Ok(list.into_iter().map(|r| r.run).collect())
}

/// Stops a run. Never gated: stopping must always work.
#[tauri::command]
pub fn toolbox_stop(app: AppHandle, state: State<AppState>, run_id: String) -> CmdResult<()> {
    if let Some(control) = runs::control(&run_id) {
        control.cancel(Cancel::Stopped);
        return Ok(());
    }
    let (claim, mut rec) = own(&state, &run_id)?;
    if matches!(rec.run.state, RunState::AwaitingApproval | RunState::Interrupted) {
        rec.run.resume_from = rec.run.resume_from.or(Some(rec.run.state));
        rec.run.state = RunState::Stopped;
        rec.run.reason = Some(Cancel::Stopped.reason().into());
        engine::settle(&app, &state, claim, rec);
    }
    Ok(())
}

/// Forgets a run. Its workspace and changes are kept.
#[tauri::command]
pub fn toolbox_dismiss(state: State<AppState>, run_id: String) -> CmdResult<()> {
    let (_claim, _) = own(&state, &run_id)?;
    state.db().delete_toolbox_run(&run_id).map_err(err)
}
