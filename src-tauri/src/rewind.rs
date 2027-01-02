//! Turn checkpoints and workspace history operations. Events are retained for audit.
use crate::agent::{AgentEvent, Command};
use crate::db::{StoredEvent, Workspace};
use crate::{create_workspace_inner, db, emit_workspace, err, git, relock, trunk, AppState, CmdResult, NewWorkspaceArgs};
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;
use crate::AppHandle;
use tauri::State;

// Reserve all participants of a merge at once, before Git or the database.
// The mutex protects bookkeeping only. It is never held while saving or rewinding.
type Owners = std::collections::HashMap<String, (std::thread::ThreadId, usize)>;
static OPERATIONS: std::sync::LazyLock<Mutex<Owners>> = std::sync::LazyLock::new(Default::default);
static RELEASED: std::sync::Condvar = std::sync::Condvar::new();
static RETIRED: std::sync::LazyLock<Mutex<HashSet<u64>>> = std::sync::LazyLock::new(|| Mutex::new(HashSet::new()));

/// Reentrant for synchronous send failures that emit TurnCompleted. A guard
/// cannot migrate to another thread or be kept across an async suspension.
pub(crate) struct OperationGuard {
    keys: Vec<String>,
    _thread: std::marker::PhantomData<std::rc::Rc<()>>,
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        let mut owners = relock(&OPERATIONS);
        for id in &self.keys {
            let (_, depth) = owners.get_mut(id).expect("reserved workspace");
            *depth -= 1;
            if *depth == 0 {
                owners.remove(id);
            }
        }
        drop(owners);
        RELEASED.notify_all();
    }
}

pub(crate) fn operation_lock(id: &str) -> OperationGuard {
    operation_locks(&[id])
}

/// Callers needing more than one workspace must request the whole set here,
/// never acquire a second unrelated workspace while holding the first.
pub(crate) fn operation_locks(ids: &[&str]) -> OperationGuard {
    let thread = std::thread::current().id();
    let mut keys: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
    keys.sort_unstable();
    keys.dedup();
    let mut owners = relock(&OPERATIONS);
    while keys.iter().any(|id| owners.get(id).is_some_and(|(owner, _)| *owner != thread)) {
        owners = RELEASED.wait(owners).unwrap_or_else(|e| e.into_inner());
    }
    for id in &keys {
        owners.entry(id.clone()).or_insert((thread, 0)).1 += 1;
    }
    OperationGuard { keys, _thread: std::marker::PhantomData }
}

pub(crate) fn retired(generation: u64) -> bool { relock(&RETIRED).contains(&generation) }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TurnPoint {
    /// The TurnCompleted sequence, not the user-message sequence.
    pub seq: i64,
    /// One based; includes historical completed turns without checkpoints.
    pub turn_index: usize,
    pub sha: String,
    pub user_text_preview: String,
}

fn preview(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect()
}

/// Active event rows in sequence order. Unknown historical SHAs are never guessed.
pub fn turn_points(rows: &[StoredEvent]) -> Vec<TurnPoint> {
    let mut points = Vec::new();
    let mut user = String::new();
    let mut turn_index = 0;
    for row in rows {
        match &row.event {
            AgentEvent::UserMessage { text, skill, images, files, .. } => {
                user = preview(&db::user_preview(text.clone(), skill.clone(), images, files));
            }
            AgentEvent::TurnCompleted { .. } => {
                turn_index += 1;
                if let Some(sha) = &row.commit_sha {
                    points.push(TurnPoint { seq: row.seq, turn_index, sha: sha.clone(), user_text_preview: user.clone() });
                }
                user.clear();
            }
            _ => {}
        }
    }
    points
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RewindPreview {
    pub target: TurnPoint,
    pub files: Vec<String>,
    pub dropped_turns: Vec<TurnPoint>,
}

fn target(rows: &[StoredEvent], seq: i64) -> anyhow::Result<TurnPoint> {
    turn_points(rows).into_iter().find(|p| p.seq == seq)
        .ok_or_else(|| anyhow::anyhow!("This turn has no saved checkpoint"))
}

fn handover(rows: &[StoredEvent], kept: &TurnPoint) -> String {
    let discarded = rows.iter().filter(|r| r.seq > kept.seq).filter_map(|r| match &r.event {
        AgentEvent::UserMessage { text, skill, images, files, .. } => Some(preview(&db::user_preview(text.clone(), skill.clone(), images, files))),
        _ => None,
    }).collect::<Vec<_>>().join("; ");
    let mut note = format!(
        "The conversation and code were rewound to after turn {}. Later turns were discarded: {}.\n\nKept conversation:\n",
        kept.turn_index, if discarded.is_empty() { "(none)" } else { &discarded }
    );
    for row in rows.iter().filter(|r| r.seq <= kept.seq) {
        match &row.event {
            AgentEvent::UserMessage { text, skill, images, files, .. } => {
                note.push_str(&format!("User: {}\n", db::user_preview(text.clone(), skill.clone(), images, files)));
            }
            AgentEvent::Message { text } => note.push_str(&format!("Assistant: {text}\n")),
            _ => {}
        }
    }
    note.push_str("\nContinue from this kept context. The next user message follows:\n\n");
    note
}

fn verify_sha(path: &Path, sha: &str) -> anyhow::Result<()> {
    anyhow::ensure!((sha.len() == 40 || sha.len() == 64) && sha.bytes().all(|b| b.is_ascii_hexdigit()), "Invalid checkpoint SHA");
    git::run(path, &["cat-file", "-e", &format!("{sha}^{{commit}}")])?;
    Ok(())
}

fn changed_files(path: &Path, sha: &str) -> anyhow::Result<Vec<String>> {
    verify_sha(path, sha)?;
    let tracked = git::run_raw(path, &["diff", "--name-only", "-z", sha, "--"])?;
    let untracked = git::run_raw(path, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut files: Vec<String> = tracked.split('\0').chain(untracked.split('\0'))
        .filter(|s| !s.is_empty()).map(str::to_owned).collect();
    files.sort();
    files.dedup();
    Ok(files)
}

/// Caller holds GIT_LOCK. Save dirty work even when automatic save commits are off.
pub(crate) fn reset_to(path: &Path, sha: &str) -> anyhow::Result<()> {
    verify_sha(path, sha)?;
    trunk::commit_save_point(path, "wip: before workspace rewind")?;
    // Without a ref the replaced commits are only in the reflog, and git drops them in time.
    let head = git::run(path, &["rev-parse", "HEAD"])?;
    git::run(path, &["update-ref", &format!("refs/orbit/rewind/{head}"), &head])?;
    git::run(path, &["reset", "--hard", sha])?;
    git::run(path, &["clean", "-fd"])?;
    Ok(())
}

/// A goal or a split sends its own turns, so it would carry on from code that was taken back.
pub(crate) fn refuse_while_driven(state: &AppState, id: &str) -> CmdResult<()> {
    if crate::goals::active(state, id) {
        return Err("Pause or stop the goal before going back to an earlier turn".into());
    }
    if crate::orchestrator::active_workspace(state, id) {
        return Err("Stop the split before going back to an earlier turn".into());
    }
    Ok(())
}

#[tauri::command]
pub fn workspace_turn_points(state: State<AppState>, workspace_id: String) -> CmdResult<Vec<TurnPoint>> {
    let rows = state.db().events(&workspace_id).map_err(err)?;
    Ok(turn_points(&rows))
}

#[tauri::command]
pub fn rewind_preview(state: State<AppState>, workspace_id: String, seq: i64) -> CmdResult<RewindPreview> {
    let _operation = operation_lock(&workspace_id);
    let _git = trunk::lock();
    let (ws, rows) = {
        let db = state.db();
        (db.workspace(&workspace_id).map_err(err)?, db.events(&workspace_id).map_err(err)?)
    };
    let kept = target(&rows, seq).map_err(err)?;
    let files = changed_files(Path::new(&ws.path), &kept.sha).map_err(err)?;
    let dropped_turns = turn_points(&rows).into_iter().filter(|p| p.seq > seq).collect();
    Ok(RewindPreview { target: kept, files, dropped_turns })
}

#[tauri::command]
pub fn rewind_workspace(app: AppHandle, state: State<AppState>, workspace_id: String, seq: i64) -> CmdResult<Workspace> {
    let _operation = operation_lock(&workspace_id);
    let _git = trunk::lock();
    let (ws, rows) = {
        let db = state.db();
        (db.workspace(&workspace_id).map_err(err)?, db.events(&workspace_id).map_err(err)?)
    };
    if ws.status == "running" || crate::simplify::active(&workspace_id) || crate::toolbox::busy(&workspace_id) {
        return Err("Stop the workspace before rewinding it".into());
    }
    refuse_while_driven(&state, &workspace_id)?;
    let kept = target(&rows, seq).map_err(err)?;
    let note = handover(&rows, &kept);
    reset_to(Path::new(&ws.path), &kept.sha).map_err(err)?;
    // A check still running was for the code that is now gone: it must not ask for a fix.
    crate::turn_checks::cancel(&workspace_id);
    let ws = state.db().rewind_events(&workspace_id, seq, &note).map_err(err)?;
    let taken = state.sessions_lock().remove(&workspace_id);
    if let Some(h) = taken {
        relock(&RETIRED).insert(h.generation);
        h.send(Command::Shutdown);
    }
    state.notices_lock().remove(&workspace_id);
    emit_workspace(&app, &ws);
    Ok(ws)
}

#[tauri::command]
pub async fn branch_from_turn(app: AppHandle, state: State<'_, AppState>, workspace_id: String, seq: i64, name: Option<String>) -> CmdResult<Workspace> {
    let (ws, kept, note, asked) = {
        let _operation = operation_lock(&workspace_id);
        let db = state.db();
        let ws = db.workspace(&workspace_id).map_err(err)?;
        let asked = db.summary(&workspace_id).ok().and_then(|s| s.first_user_text).filter(|t| !t.starts_with('/')).unwrap_or_else(|| ws.name.clone());
        let rows = db.events(&workspace_id).map_err(err)?;
        let kept = target(&rows, seq).map_err(err)?;
        let note = handover(&rows, &kept);
        (ws, kept, note, asked)
    };
    let task_id = ws.task_id.clone();
    let new = create_workspace_inner(&app, &state, NewWorkspaceArgs {
            branch: None, existing_branch: false, effort: Some(ws.effort.clone().unwrap_or_default()),
        repo_id: ws.repo_id,
        name: name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("{} from turn {}", ws.name, kept.turn_index)),
        agent: ws.agent, model: ws.model, issue_number: ws.issue_number, profile: ws.profile,
        routine_id: None, branch_prefix: None, start_ref: Some(kept.sha), attempt_group: None, branch_suffix: None,
    }).await?;
    state.db().set_setting(&format!("rewind_note:{}", new.id), &note).map_err(err)?;
    // Another go at the same piece of work.
    let joined = state.db().move_to_task(&task_id, std::slice::from_ref(&new.id), Some(&asked)).map_err(err)?.pop().unwrap_or(new);
    crate::emit_workspace(&app, &joined);
    Ok(joined)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(seq: i64, event: AgentEvent, sha: Option<&str>) -> StoredEvent {
        StoredEvent { seq, ts: 0, event, commit_sha: sha.map(str::to_owned) }
    }
    fn user(seq: i64, text: &str) -> StoredEvent {
        row(seq, AgentEvent::UserMessage { text: text.into(), skill: None, images: vec![], files: vec![], origin: None }, None)
    }
    fn done(seq: i64, sha: Option<&str>) -> StoredEvent {
        row(seq, AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: false, error: None, interrupted: false }, sha)
    }

    #[test]
    fn turn_points_map_turns_to_commits() {
        let rows = vec![
            user(1, "make a"), row(2, AgentEvent::Message { text: "ok".into() }, None), done(3, Some("aaa")),
            user(4, "legacy  turn"), done(5, None),
            user(6, "make b"), done(7, Some("bbb")),
        ];
        let p = turn_points(&rows);
        assert_eq!(p.len(), 2);
        assert_eq!((p[0].seq, p[0].turn_index, p[0].sha.as_str(), p[0].user_text_preview.as_str()), (3, 1, "aaa", "make a"));
        assert_eq!((p[1].seq, p[1].turn_index, p[1].sha.as_str()), (7, 3, "bbb"));
        assert!(turn_points(&[]).is_empty());
    }

    #[test]
    fn handover_lists_discarded_turns() {
        let rows = vec![user(1, "make a"), done(2, Some("aaa")), user(3, "make b"), done(4, Some("bbb"))];
        let kept = target(&rows, 2).unwrap();
        let note = handover(&rows, &kept);
        assert!(note.contains("after turn 1") && note.contains("make b") && note.contains("User: make a"));
        assert!(target(&rows, 1).is_err());
    }
}

#[cfg(test)]
mod lock_tests {
    use super::{operation_lock, operation_locks, reset_to};
    use crate::{git, trunk};
    use std::{path::Path, sync::mpsc, thread, time::Duration};

    fn repository(dir: &Path) -> String {
        git::run(dir, &["init", "-q", "-b", "main"]).unwrap();
        git::run(dir, &["config", "user.name", "Test"]).unwrap();
        git::run(dir, &["config", "user.email", "test@example.com"]).unwrap();
        std::fs::write(dir.join("work.txt"), "before").unwrap();
        trunk::commit_save_point(dir, "initial").unwrap();
        let sha = git::run(dir, &["rev-parse", "HEAD"]).unwrap();
        std::fs::write(dir.join("work.txt"), "after").unwrap();
        sha
    }

    #[test]
    fn a_rewind_keeps_what_it_replaced_reachable() {
        let dir = tempfile::tempdir().unwrap();
        let before = repository(dir.path());
        std::fs::write(dir.path().join("new.txt"), "untracked").unwrap();
        reset_to(dir.path(), &before).unwrap();
        let kept = git::run(dir.path(), &["for-each-ref", "--format=%(refname)", "refs/orbit/rewind"]).unwrap();
        assert_eq!(git::run(dir.path(), &["show", &format!("{kept}:work.txt")]).unwrap(), "after");
        assert_eq!(git::run(dir.path(), &["show", &format!("{kept}:new.txt")]).unwrap(), "untracked");
        assert!(!dir.path().join("new.txt").exists());
    }

    #[test]
    fn operation_lock_is_reentrant_and_does_not_leak_keys() {
        let outer = operation_lock("nested");
        let inner = operation_lock("nested");
        drop(outer);
        assert_eq!(crate::relock(&super::OPERATIONS)["nested"].1, 1);
        drop(inner);
        assert!(!crate::relock(&super::OPERATIONS).contains_key("nested"));
        thread::spawn(|| drop(operation_lock("nested"))).join().unwrap();
    }

    #[test]
    fn a_slow_save_allows_another_worktree_but_excludes_its_own_rewind() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let before_a = repository(a.path());
        let before_b = repository(b.path());
        let (ready, wait_ready) = mpsc::channel();
        let (release, wait_release) = mpsc::channel();
        let (completed, wait_completed) = mpsc::channel();
        let (rewound, wait_rewound) = mpsc::channel();
        let (trying, wait_trying) = mpsc::channel();
        thread::scope(|scope| {
            let path = a.path();
            scope.spawn(move || {
                let _operation = operation_lock("slow-save");
                // A slow commit-message provider still owns this workspace.
                ready.send(()).unwrap();
                wait_release.recv_timeout(Duration::from_secs(20)).unwrap();
                let _git = trunk::save_lock();
                assert!(trunk::commit_save_point(path, "wip: slow").unwrap());
            });
            wait_ready.recv().unwrap();
            let sha = &before_a;
            scope.spawn(move || {
                trying.send(()).unwrap();
                let _operation = operation_lock("slow-save");
                let _git = trunk::lock();
                assert_ne!(git::run(path, &["rev-parse", "HEAD"]).unwrap(), *sha);
                reset_to(path, sha).unwrap();
                rewound.send(()).unwrap();
            });
            wait_trying.recv().unwrap();
            let other = b.path();
            scope.spawn(move || {
                let _operation = operation_lock("fast-save");
                let _git = trunk::save_lock();
                assert!(trunk::commit_save_point(other, "wip: fast").unwrap());
                completed.send(()).unwrap();
            });
            wait_completed.recv_timeout(Duration::from_secs(10)).expect("independent save blocked");
            assert!(wait_rewound.try_recv().is_err());
            release.send(()).unwrap();
            wait_rewound.recv_timeout(Duration::from_secs(10)).unwrap();
        });
        assert_eq!(git::run(a.path(), &["rev-parse", "HEAD"]).unwrap(), before_a);
        assert_eq!(std::fs::read_to_string(a.path().join("work.txt")).unwrap(), "before");
        assert_ne!(git::run(b.path(), &["rev-parse", "HEAD"]).unwrap(), before_b);
        assert_eq!(std::fs::read_to_string(b.path().join("work.txt")).unwrap(), "after");
    }

    #[test]
    fn merge_reserves_both_participants_without_locking_unrelated_work() {
        let both = operation_locks(&["merge-part", "merge-lead", "merge-lead"]);
        let (tx, rx) = mpsc::channel();
        thread::scope(|scope| {
            for key in ["merge-lead", "merge-part", "unrelated"] {
                let tx = tx.clone();
                scope.spawn(move || {
                    let _guard = operation_lock(key);
                    tx.send(key).unwrap();
                });
            }
            assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), "unrelated");
            assert!(rx.try_recv().is_err());
            drop(both);
        });
        assert_eq!(rx.try_iter().count(), 2);
    }
}
