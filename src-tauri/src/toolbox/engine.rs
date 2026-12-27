//! What happens between the commands: planning, and then the run itself.
use super::agent;
use super::exec::Masker;
use super::prompts;
use super::runs::{self, Claim, Record, RunState};
use crate::{emit_workspace, git, goals, trunk, AppHandle, AppState};
use std::path::{Path, PathBuf};

/// Saves the final state, releases the run, then tells the window: whoever reacts to the event
/// must not find the run still busy.
pub fn settle(app: &AppHandle, state: &AppState, claim: Claim, mut rec: Record) {
    rec.run.updated_at = crate::db::now();
    let saved = state.db().save_toolbox_run(&rec);
    if let Err(e) = saved {
        eprintln!("could not save toolbox run {}: {e:#}", rec.run.id);
    }
    drop(claim);
    let _ = tauri::Emitter::emit(app, "toolbox-run", &rec.run);
}

/// The run's workspace folder, which must be one of Orbit's own worktrees: a run never works in the
/// user's checkout.
pub fn worktree(state: &AppState, rec: &Record) -> Result<(crate::db::Workspace, PathBuf), String> {
    let id = rec.run.workspace_id.as_deref().ok_or("This run has no workspace.")?;
    let ws = state.db().live_workspace(id).map_err(|_| "The run's workspace was archived or removed. Start a new run.".to_string())?;
    let path = PathBuf::from(&ws.path);
    let real = dunce::canonicalize(&path).map_err(|_| "The run's workspace folder is missing. Restore the workspace, then resume.".to_string())?;
    let ours = dunce::canonicalize(state.home.join("worktrees")).map_err(|_| "Orbit's worktree folder is missing.".to_string())?;
    if ws.target_id.is_some() || !real.starts_with(&ours) {
        return Err("The run's workspace is not one of Orbit's own worktrees, so nothing was done.".into());
    }
    Ok((ws, path))
}

/// Puts a run's own worktree back to `sha`, after a read-only stage turned out to have written.
fn discard(path: &Path, sha: &str) -> anyhow::Result<()> {
    let _git = trunk::lock();
    git::run(path, &["reset", "--hard", sha])?;
    git::run(path, &["clean", "-fd"])?;
    Ok(())
}

/// HEAD and a fingerprint of the tree, to prove a read-only stage changed nothing.
pub fn fingerprint(path: &Path) -> (String, u64) {
    (git::run(path, &["rev-parse", "HEAD"]).unwrap_or_default(), goals::snapshot(&path.to_string_lossy()))
}

pub fn unchanged_or_discard(path: &Path, before: &(String, u64)) -> Result<(), String> {
    if fingerprint(path) == *before {
        return Ok(());
    }
    let undone = discard(path, &before.0).map(|_| "Those changes were discarded.".to_string());
    let undone = undone.unwrap_or_else(|e| format!("Undoing them failed ({e:#}); check the run's workspace."));
    Err(format!("A read-only stage changed files, which it should not be able to do. {undone}"))
}

/// The planner's half of a run: one read-only call, plus one repair if the reply cannot be used.
pub async fn plan(app: AppHandle, state: AppState, claim: Claim, mut rec: Record) {
    let control = claim.control.clone();
    let started = std::time::Instant::now();
    let work = plan_steps(&app, &state, &mut rec);
    let outcome = tokio::select! {
        done = work => done,
        why = control.stop_requested() => Err((RunState::Stopped, why.reason().to_string())),
    };
    rec.internal.active_ms += started.elapsed().as_millis() as u64;
    rec.run.active_seconds = rec.internal.active_ms / 1000;
    match outcome {
        Ok(()) => {
            rec.run.state = RunState::AwaitingApproval;
            rec.run.resume_from = None;
            rec.run.reason = Some("Read the plan, edit it if you like, then implement it. Nothing has been changed yet.".into());
        }
        Err((ends, reason)) => {
            rec.run.state = ends;
            rec.run.resume_from = Some(RunState::Planning);
            rec.run.reason = Some(reason);
        }
    }
    settle(&app, &state, claim, rec);
}

async fn plan_steps(app: &AppHandle, state: &AppState, rec: &mut Record) -> Result<(), (RunState, String)> {
    let failed = |e: String| (RunState::Failed, format!("Planning failed: {e} Resume to plan again."));
    let (ws, path) = worktree(state, rec).map_err(failed)?;
    super::gate(state, &ws.repo_id, "planning with an agent").map_err(|e| failed(format!("{e:#}")))?;
    let toolbox = rec.internal.toolbox.clone();
    let masker = Masker::load(&[&path]);
    let prompt = masker.mask(&prompts::planner(&prompts::context(&toolbox, &path), &toolbox.planner.instructions, &rec.run.task));
    let schema = prompts::plan_schema();
    let mut ask = prompt.clone();
    for attempt in 0..2 {
        runs::output(app, &rec.run.id, if attempt == 0 { "Planning (read-only)..." } else { "The plan could not be read; asking once more..." });
        let before = fingerprint(&path);
        let reply = agent::ask(state, &path, toolbox.planner.agent, toolbox.planner.model.as_deref(), &ask, &schema).await;
        unchanged_or_discard(&path, &before).map_err(failed)?;
        let reply = match reply {
            Ok(r) => r,
            Err(e) => {
                rec.run.tokens_used += e.tokens;
                return Err(failed(masker.mask(&e.message)));
            }
        };
        rec.run.tokens_used += reply.tokens;
        match prompts::parse_plan(&masker.mask(&reply.text)) {
            Ok(plan) => {
                rec.run.plan = Some(plan);
                return Ok(());
            }
            Err(problem) if attempt == 0 => ask = prompts::repair(&prompt, &masker.mask(&reply.text), &problem),
            Err(problem) => return Err(failed(format!("the planner did not return a usable plan ({problem})."))),
        }
    }
    unreachable!("the second attempt always returns")
}

/// A new worktree and workspace for a run. The repository's setup script is left for the run itself:
/// nothing may be written before the plan is approved.
pub async fn create_workspace(app: &AppHandle, state: &AppState, repo: &crate::db::Repo, toolbox: &super::config::Toolbox, task: &str) -> Result<crate::db::Workspace, String> {
    let title: String = task.trim().lines().next().unwrap_or_default().chars().take(48).collect();
    let slug = git::slugify(&format!("toolbox-{title}"));
    let suffix = &uuid::Uuid::new_v4().simple().to_string()[..4];
    let dir_name = format!("{slug}-{suffix}");
    let branch = format!("{}{dir_name}", state.branch_prefix());
    let path = state.home.join("worktrees").join(&repo.name).join(&dir_name);
    let (repo_path, base, wt, br) = (PathBuf::from(&repo.path), repo.base_branch.clone(), path.clone(), branch.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let _git = trunk::lock();
        git::create_worktree(&repo_path, &wt, &br, &base)
    })
    .await
    .map_err(crate::err)?
    .map_err(crate::err)?;
    let ts = crate::db::now();
    let ws = crate::db::Workspace {
        id: uuid::Uuid::new_v4().to_string(),
        repo_id: repo.id.clone(),
        name: format!("Toolbox: {title}"),
        branch,
        path: path.to_string_lossy().into_owned(),
        agent: match toolbox.implementer.agent {
            crate::agent::AgentKind::Claude => "claude".into(),
            crate::agent::AgentKind::Codex => "codex".into(),
        },
        model: toolbox.implementer.model.clone(),
        status: "idle".into(),
        created_at: ts,
        updated_at: ts,
        ..Default::default()
    };
    let inserted = state.db().insert_workspace(&ws);
    if let Err(e) = inserted {
        let _git = trunk::lock();
        git::discard_new_worktree(Path::new(&repo.path), &path, &ws.branch);
        return Err(crate::err(e));
    }
    crate::trust::sync_git(state);
    emit_workspace(app, &ws);
    Ok(ws)
}
