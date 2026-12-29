//! Workspace dependencies (Wave 4.3B): "start B when A merges / finishes". The waiting workspace is
//! created idle with its prompt queued (`workspaces.queued_prompt`); this module starts it when the
//! dependency is met, after moving its still-empty worktree to the right commit.

use crate::db::Workspace;
use crate::{emit_workspace, err, git, trunk, AppState, CmdResult};
use std::path::{Path, PathBuf};
use crate::AppHandle;
use tauri::State;

pub const MODE_MERGED: &str = "merged";
pub const MODE_DONE: &str = "done";

// ---- pure logic ----

#[derive(Debug, Clone, PartialEq)]
pub enum WaitDecision {
    Wait,
    Start,
}

/// What the dependency target looks like right now.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TargetState {
    /// Its PR was just seen merged.
    pub merged: bool,
    /// Its last turn finished cleanly (workspace status "done").
    pub done: bool,
}

/// Start when the target reached the state the mode asks for. A target that is gone (archived without
/// its merge being seen) keeps the workspace waiting: the user cancels it and gets the prompt back.
pub fn decide(mode: &str, target: Option<TargetState>) -> WaitDecision {
    match (mode, target) {
        (MODE_MERGED, Some(t)) if t.merged => WaitDecision::Start,
        (MODE_DONE, Some(t)) if t.done => WaitDecision::Start,
        _ => WaitDecision::Wait,
    }
}

/// A clean turn is not "finished" while a goal or a split still has work to do there.
pub fn unfinished(goal: Option<&str>, split: Option<&str>) -> bool {
    matches!(goal, Some("running" | "blocked" | "budget" | "stuck")) || matches!(split, Some("running" | "merging" | "paused"))
}

/// The columns of a workspace that matter for dependency checks.
#[derive(Debug, Clone)]
pub struct Node {
    pub id: String,
    pub repo_id: String,
    pub after: Option<String>,
}

/// A dependency must point at an existing workspace of the same repo and must not form a cycle.
/// `new_id` is None while the workspace does not exist yet (a cycle is then impossible).
pub fn validate(new_id: Option<&str>, repo_id: &str, mode: &str, target: &str, all: &[Node]) -> Result<(), String> {
    if mode != MODE_MERGED && mode != MODE_DONE {
        return Err(format!("Unknown start mode \"{mode}\""));
    }
    let Some(t) = all.iter().find(|n| n.id == target) else { return Err("The workspace to wait for no longer exists".into()) };
    if t.repo_id != repo_id {
        return Err("A workspace can only wait for one in the same repository".into());
    }
    if new_id == Some(target) {
        return Err("A workspace cannot wait for itself".into());
    }
    if let Some(me) = new_id {
        let mut cur = t.after.clone();
        for _ in 0..=all.len() {
            let Some(id) = cur else { break };
            if id == me {
                return Err("That would make the workspaces wait for each other".into());
            }
            cur = all.iter().find(|n| n.id == id).and_then(|n| n.after.clone());
        }
    }
    Ok(())
}

fn nodes(list: &[Workspace]) -> Vec<Node> {
    list.iter().map(|w| Node { id: w.id.clone(), repo_id: w.repo_id.clone(), after: w.after_workspace_id.clone() }).collect()
}

/// Checked by `create_workspace` before the worktree exists.
pub fn check_new(state: &AppState, repo_id: &str, mode: &str, target: &str) -> Result<(), String> {
    let all = state.db().workspaces().map_err(|e| e.to_string())?;
    validate(None, repo_id, mode, target, &nodes(&all))
}

/// The ref a "done" dependent branches from: A's branch tip.
pub fn start_ref_for(state: &AppState, mode: &str, target: &str) -> Option<String> {
    if mode != MODE_DONE {
        return None;
    }
    state.db().workspace(target).ok().map(|w| w.branch)
}

// ---- git ----

/// Moves a workspace that has not started yet to `target`; refuses when it holds changes.
pub fn reset_to(worktree: &Path, target: &str) -> anyhow::Result<()> {
    if !git::is_clean(worktree) {
        anyhow::bail!("the worktree has changes");
    }
    let _g = trunk::lock();
    git::run(worktree, &["reset", "--hard", "-q", target])?;
    Ok(())
}

/// Brings the waiting workspace's worktree to the commit it should start from: the updated base after
/// a merge, A's branch tip once A is done. Failures leave it where it was; the prompt still runs.
fn prepare(ws: &Workspace, mode: &str, base: &str, target_branch: Option<&str>) {
    let path = PathBuf::from(&ws.path);
    if !path.is_dir() {
        return;
    }
    let target = if mode == MODE_DONE {
        target_branch.map(String::from)
    } else {
        let _ = git::run(&path, &["fetch", "origin", base, "--quiet"]);
        Some(trunk::base_ref(&path, base))
    };
    if let Some(t) = target {
        if let Err(e) = reset_to(&path, &t) {
            eprintln!("could not move waiting workspace {} to {t}: {e:#}", ws.name);
        }
    }
}

// ---- starting ----

/// Starts every workspace waiting on `target_id` whose `mode` matches and whose condition `ts` meets.
/// Safe to call repeatedly: a workspace is claimed once.
fn start_dependents(app: &AppHandle, state: &AppState, target_id: &str, mode: &str, ts: TargetState) {
    if mode == MODE_DONE {
        let goal = state.db().goal_for_workspace(target_id).ok().flatten();
        let split = state.db().orchestration_for_workspace(target_id).ok().flatten();
        if unfinished(goal.as_ref().map(|g| g.status.as_str()), split.as_ref().map(|o| o.status.as_str())) {
            return;
        }
    }
    let all = state.db().workspaces().unwrap_or_default();
    for w in all {
        let Some(dep_mode) = w.after_mode.as_deref() else { continue };
        if w.after_workspace_id.as_deref() != Some(target_id) || dep_mode != mode || w.queued_prompt.is_none() {
            continue;
        }
        if decide(dep_mode, Some(ts)) != WaitDecision::Start {
            continue;
        }
        let (app, state, id) = (app.clone(), state.clone(), w.id.clone());
        let target_branch = state.db().workspace(target_id).ok().map(|t| t.branch);
        // A separate task: the caller may hold the turn-completion lock `send` also takes.
        tauri::async_runtime::spawn_blocking(move || start_one(&app, &state, &id, target_branch.as_deref()));
    }
}

fn start_one(app: &AppHandle, state: &AppState, id: &str, target_branch: Option<&str>) {
    let ws = state.db().workspace(id);
    let Ok(ws) = ws else { return };
    // Claiming would drop the prompt: it stays queued until the project is trusted.
    let trusted = state.db().require_trusted_repo(&ws.repo_id, "starting the waiting task");
    if let Err(e) = trusted {
        eprintln!("{e:#}");
        return;
    }
    let mode = ws.after_mode.clone().unwrap_or_default();
    let base = state.db().repo(&ws.repo_id).map(|r| r.base_branch).unwrap_or_default();
    // Claim first so a merge event and a sweep cannot both send the prompt.
    let claimed = state.db().take_waiting(id);
    let Ok(Some(prompt)) = claimed else { return };
    prepare(&ws, &mode, &base, target_branch);
    let fresh = state.db().workspace(id);
    if let Ok(updated) = fresh {
        emit_workspace(app, &updated);
    }
    if prompt.trim().is_empty() {
        return;
    }
    if let Err(e) = crate::send(app, state, id, prompt.clone(), None, prompt) {
        eprintln!("could not start waiting workspace {}: {e:#}", ws.name);
    }
}

/// A workspace's PR was merged (before it is archived).
pub fn on_merged(app: &AppHandle, state: &AppState, ws_id: &str) {
    start_dependents(app, state, ws_id, MODE_MERGED, TargetState { merged: true, done: false });
}

/// A turn ended; a clean one lets "finishes" dependents start.
pub fn on_turn_finished(app: &AppHandle, state: &AppState, ws_id: &str, is_error: bool, interrupted: bool) {
    if is_error || interrupted {
        return;
    }
    start_dependents(app, state, ws_id, MODE_DONE, TargetState { merged: false, done: true });
}

/// A project was just trusted: starts what its distrust held back. A merge is only announced once,
/// so merged targets are looked up.
pub fn on_trusted(app: &AppHandle, state: &AppState, repo_id: &str) {
    let all = state.db().workspaces().unwrap_or_default();
    for w in all.iter().filter(|w| w.repo_id == repo_id && w.after_mode.as_deref() == Some(MODE_MERGED)) {
        let Some(target) = w.after_workspace_id.as_deref() else { continue };
        if crate::insights::is_merged(state, target) {
            on_merged(app, state, target);
        }
    }
    sweep(app, state);
}

/// Catches "finishes" dependents whose target was already done when they were created or missed the event.
pub fn sweep(app: &AppHandle, state: &AppState) {
    let all = state.db().workspaces().unwrap_or_default();
    for w in all.iter().filter(|w| w.status == "done") {
        start_dependents(app, state, &w.id, MODE_DONE, TargetState { merged: false, done: true });
    }
}

/// Cancel: drops the dependency and returns the held prompt for the composer.
#[tauri::command]
pub fn cancel_wait(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<Option<String>> {
    let prompt = state.db().take_waiting(&id).map_err(err)?;
    let fresh = state.db().workspace(&id);
    if let Ok(ws) = fresh {
        emit_workspace(&app, &ws);
    }
    Ok(prompt)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, repo: &str, after: Option<&str>) -> Node {
        Node { id: id.into(), repo_id: repo.into(), after: after.map(String::from) }
    }

    #[test]
    fn decisions() {
        let merged = Some(TargetState { merged: true, done: false });
        let done = Some(TargetState { merged: false, done: true });
        assert_eq!(decide(MODE_MERGED, merged), WaitDecision::Start);
        assert_eq!(decide(MODE_MERGED, done), WaitDecision::Wait);
        assert_eq!(decide(MODE_DONE, done), WaitDecision::Start);
        assert_eq!(decide(MODE_DONE, merged), WaitDecision::Wait);
        // A target that is gone, or a mode we do not know, never starts anything.
        assert_eq!(decide(MODE_MERGED, None), WaitDecision::Wait);
        assert_eq!(decide("sometime", done), WaitDecision::Wait);
    }

    #[test]
    fn a_goal_or_split_still_at_work_is_not_finished() {
        assert!(!unfinished(None, None));
        assert!(!unfinished(Some("done"), Some("done")));
        assert!(!unfinished(Some("paused"), None), "you took over and finished it yourself");
        for goal in ["running", "blocked", "budget", "stuck"] {
            assert!(unfinished(Some(goal), None), "{goal}");
        }
        assert!(unfinished(None, Some("running")));
    }

    #[test]
    fn validation() {
        let all = vec![node("a", "r", None), node("b", "r", Some("a")), node("c", "other", None)];
        assert!(validate(None, "r", MODE_MERGED, "a", &all).is_ok());
        assert!(validate(Some("n"), "r", MODE_DONE, "b", &all).is_ok());
        assert!(validate(None, "r", "later", "a", &all).unwrap_err().contains("Unknown"));
        assert!(validate(None, "r", MODE_MERGED, "zzz", &all).unwrap_err().contains("no longer exists"));
        assert!(validate(None, "r", MODE_MERGED, "c", &all).unwrap_err().contains("same repository"));
        assert!(validate(Some("a"), "r", MODE_MERGED, "a", &all).unwrap_err().contains("itself"));
        // a already waits for nothing, but b waits for a: making a wait for b closes a loop.
        assert!(validate(Some("a"), "r", MODE_MERGED, "b", &all).unwrap_err().contains("each other"));
    }

    #[test]
    fn reset_moves_a_clean_worktree_only() {
        let d = std::env::temp_dir().join(format!("orbit-deps-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        let g = |args: &[&str]| git::run(&d, args).unwrap();
        g(&["init", "-q", "-b", "main"]);
        g(&["config", "user.email", "t@example.com"]);
        g(&["config", "user.name", "Test"]);
        g(&["config", "commit.gpgsign", "false"]);
        std::fs::write(d.join("a.txt"), "one\n").unwrap();
        g(&["add", "-A"]);
        g(&["commit", "-q", "-m", "init"]);
        g(&["checkout", "-q", "-b", "feature"]);
        std::fs::write(d.join("a.txt"), "two\n").unwrap();
        g(&["commit", "-qam", "feature"]);
        let feature = g(&["rev-parse", "HEAD"]);
        g(&["checkout", "-q", "main"]);
        std::fs::write(d.join("dirty.txt"), "x\n").unwrap();
        assert!(reset_to(&d, "feature").is_err());
        std::fs::remove_file(d.join("dirty.txt")).unwrap();
        reset_to(&d, "feature").unwrap();
        assert_eq!(g(&["rev-parse", "HEAD"]), feature);
        let _ = std::fs::remove_dir_all(&d);
    }
}
