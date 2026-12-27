//! Agent Toolbox: a plan, then an unattended implement, test and review loop in a worktree of its own.
//! It drives existing parts of Orbit (workspaces, sessions, checks, save points, Ship) rather than
//! being a second engine. Every command that touches a project needs that project trusted and the
//! agent access choice made; the library of toolboxes itself needs neither, and stopping never does.
pub mod config;
mod store;

use crate::{err, AppState, CmdResult};
use config::{Source, Toolbox};
use serde::Serialize;
use std::path::Path;
use tauri::State;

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
