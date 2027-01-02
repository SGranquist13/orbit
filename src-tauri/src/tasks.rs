//! Tasks: one piece of work, which can hold several chats.
//!
//! Every chat belongs to exactly one task (`workspaces.task_id`). A chat started by itself is its own
//! task; attempts share one, and the parts of a split join their lead's (both done in `db.rs`). The
//! `tasks` table only has a row once something was saved about a task: the goal as the user worded it,
//! or another task it waits on. What state a task is in is never stored: the UI derives it from facts.

use crate::agent::AgentEvent;
use crate::db::{now, Db, Workspace};
use crate::{emit_workspace, err, AppHandle, AppState, CmdResult};
use anyhow::{bail, ensure};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tauri::{Emitter, State};

const MAX_GOAL: usize = 2000;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    /// The goal as saved; None = the first thing that was asked.
    pub goal: Option<String>,
    /// The task this one was marked as waiting on. A note for the user: it holds nothing back.
    pub waits_on: Option<String>,
}

/// What happened in a chat since the user last had it open.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatNews {
    pub workspace_id: String,
    pub finished: u32,
    pub failed: u32,
    pub last_error: Option<String>,
}

impl Db {
    /// Turns that ended in live chats after they were last opened; chats without any are left out.
    pub fn chat_news(&self) -> anyhow::Result<Vec<ChatNews>> {
        let mut stmt = self.conn.prepare(
            r#"SELECT e.workspace_id, e.payload FROM workspaces w JOIN events e ON e.workspace_id = w.id
               WHERE w.archived = 0 AND e.seq > w.seen_seq AND e.rewound = 0 AND e.payload LIKE '{"type":"turnCompleted"%' ORDER BY e.workspace_id, e.seq"#,
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out: Vec<ChatNews> = vec![];
        for row in rows {
            let (id, payload) = row?;
            let Ok(AgentEvent::TurnCompleted { is_error, error, interrupted, .. }) = serde_json::from_str(&payload) else { continue };
            if out.last().is_none_or(|n| n.workspace_id != id) {
                out.push(ChatNews { workspace_id: id, ..Default::default() });
            }
            let Some(news) = out.last_mut() else { continue };
            if is_error && !interrupted {
                news.failed += 1;
                news.last_error = error;
            } else if !interrupted {
                news.finished += 1;
            }
        }
        out.retain(|n| n.finished + n.failed > 0);
        Ok(out)
    }

    pub fn tasks(&self) -> anyhow::Result<Vec<Task>> {
        let mut stmt = self.conn.prepare("SELECT id, goal, waits_on FROM tasks ORDER BY id")?;
        let rows = stmt.query_map([], |r| Ok(Task { id: r.get(0)?, goal: r.get(1)?, waits_on: r.get(2)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn task_exists(&self, id: &str) -> anyhow::Result<bool> {
        Ok(self.conn.query_row("SELECT EXISTS(SELECT 1 FROM workspaces WHERE COALESCE(task_id, id) = ?1)", [id], |r| r.get(0))?)
    }

    fn ensure_task(&self, id: &str) -> anyhow::Result<()> {
        ensure!(self.task_exists(id)?, "That task no longer exists");
        self.conn.execute("INSERT OR IGNORE INTO tasks (id, created_at, updated_at) VALUES (?1, ?2, ?2)", params![id, now()])?;
        Ok(())
    }

    /// An empty goal goes back to the first thing that was asked.
    pub fn set_task_goal(&self, id: &str, goal: &str) -> anyhow::Result<()> {
        let goal = goal.trim();
        ensure!(goal.len() <= MAX_GOAL, "Keep the goal under {MAX_GOAL} characters");
        self.ensure_task(id)?;
        self.conn.execute("UPDATE tasks SET goal = ?2, updated_at = ?3 WHERE id = ?1", params![id, Some(goal).filter(|g| !g.is_empty()), now()])?;
        Ok(())
    }

    pub fn set_task_waits_on(&self, id: &str, other: Option<&str>) -> anyhow::Result<()> {
        self.ensure_task(id)?;
        if let Some(other) = other {
            ensure!(self.task_exists(other)?, "That task no longer exists");
            let mut cur = Some(other.to_string());
            let mut seen = std::collections::HashSet::new();
            while let Some(next) = cur {
                if next == id {
                    bail!("That would make the tasks wait for each other");
                }
                if !seen.insert(next.clone()) {
                    break;
                }
                cur = self.conn.query_row("SELECT waits_on FROM tasks WHERE id = ?1", [&next], |r| r.get::<_, Option<String>>(0)).optional()?.flatten();
            }
        }
        self.conn.execute("UPDATE tasks SET waits_on = ?2, updated_at = ?3 WHERE id = ?1", params![id, other, now()])?;
        Ok(())
    }

    /// Moves chats into a task. `goal` is what the task shows now, kept so that it does not change when
    /// the chat it came from is archived; a goal already saved wins.
    pub fn move_to_task(&self, id: &str, chats: &[String], goal: Option<&str>) -> anyhow::Result<Vec<Workspace>> {
        let tx = self.conn.unchecked_transaction()?;
        self.ensure_task(id)?;
        if let Some(goal) = goal.map(str::trim).filter(|g| !g.is_empty()) {
            let short: String = goal.chars().take(MAX_GOAL / 4).collect();
            self.conn.execute("UPDATE tasks SET goal = ?2 WHERE id = ?1 AND goal IS NULL", params![id, short])?;
        }
        for chat in chats {
            self.workspace(chat)?;
            self.conn.execute("UPDATE workspaces SET task_id = ?2 WHERE id = ?1", params![chat, id])?;
        }
        self.drop_empty_tasks()?;
        tx.commit()?;
        chats.iter().map(|c| self.workspace(c)).collect()
    }

    /// Gives a chat a task of its own. Always a new id: the chat may be the one its task was named after.
    pub fn separate_chat(&self, chat: &str) -> anyhow::Result<Workspace> {
        self.workspace(chat)?;
        self.conn.execute("UPDATE workspaces SET task_id = ?2 WHERE id = ?1", params![chat, uuid::Uuid::new_v4().to_string()])?;
        self.drop_empty_tasks()?;
        self.workspace(chat)
    }

    /// Rows of tasks without a chat, and marks that point at one.
    pub fn drop_empty_tasks(&self) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM tasks WHERE id NOT IN (SELECT COALESCE(task_id, id) FROM workspaces)", [])?;
        self.conn.execute("UPDATE tasks SET waits_on = NULL WHERE waits_on NOT IN (SELECT COALESCE(task_id, id) FROM workspaces)", [])?;
        Ok(())
    }
}

fn changed(app: &AppHandle, chats: &[Workspace]) {
    for ws in chats {
        emit_workspace(app, ws);
    }
    let _ = app.emit("tasks-changed", ());
}

// ---------------------------------------------------------------- the limit on waiting work

/// How many tasks wait for the user. Only the UI knows (`lib/tasks.ts` decides it), so it reports the number.
static WAITING: AtomicUsize = AtomicUsize::new(UNKNOWN);
const UNKNOWN: usize = usize::MAX;
static BOOT: LazyLock<Instant> = LazyLock::new(Instant::now);
/// Routines that came due while Orbit was closed wait this long for the first number.
const FIRST_COUNT: Duration = Duration::from_secs(60);

fn over_limit(waiting: usize, limit: u32, up: Duration) -> bool {
    limit > 0 && if waiting == UNKNOWN { up < FIRST_COUNT } else { waiting >= limit as usize }
}

/// Whether Orbit should hold work it would start by itself. Anything the user starts never asks.
pub fn holding(state: &AppState) -> bool {
    let up = BOOT.elapsed();
    over_limit(WAITING.load(Ordering::Relaxed), state.settings().attention_limit, up)
}

/// The UI reports how many tasks wait for the user. Splits that held a part go on once there is room again;
/// the backlog and routines look at their next tick.
#[tauri::command]
pub async fn tasks_waiting(app: AppHandle, state: State<'_, AppState>, count: usize) -> CmdResult<()> {
    WAITING.store(count.min(UNKNOWN - 1), Ordering::Relaxed);
    if !holding(&state) {
        crate::orchestrator::release_held(&app, &state).await;
    }
    Ok(())
}

#[tauri::command]
pub fn tasks_list(state: State<AppState>) -> CmdResult<Vec<Task>> {
    state.db().tasks().map_err(err)
}

#[tauri::command]
pub fn chat_news(state: State<AppState>) -> CmdResult<Vec<ChatNews>> {
    state.db().chat_news().map_err(err)
}

#[tauri::command]
pub fn task_set_goal(app: AppHandle, state: State<AppState>, id: String, goal: String) -> CmdResult<()> {
    state.db().set_task_goal(&id, &goal).map_err(err)?;
    changed(&app, &[]);
    Ok(())
}

#[tauri::command]
pub fn task_set_waits_on(app: AppHandle, state: State<AppState>, id: String, other: Option<String>) -> CmdResult<()> {
    state.db().set_task_waits_on(&id, other.as_deref()).map_err(err)?;
    changed(&app, &[]);
    Ok(())
}

#[tauri::command]
pub fn task_add_chats(app: AppHandle, state: State<AppState>, id: String, workspace_ids: Vec<String>, goal: Option<String>) -> CmdResult<()> {
    let moved = state.db().move_to_task(&id, &workspace_ids, goal.as_deref()).map_err(err)?;
    changed(&app, &moved);
    Ok(())
}

#[tauri::command]
pub fn task_separate_chat(app: AppHandle, state: State<AppState>, workspace_id: String) -> CmdResult<()> {
    let ws = state.db().separate_chat(&workspace_id).map_err(err)?;
    changed(&app, &[ws]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Db {
        let db = Db::memory();
        db.conn.execute("INSERT INTO repos (id,name,path,base_branch,created_at) VALUES ('r','repo','path','main',0)", []).unwrap();
        for id in ["a", "b", "c"] {
            db.insert_workspace(&Workspace { id: id.into(), repo_id: "r".into(), ..Default::default() }).unwrap();
        }
        db
    }
    #[test]
    fn work_is_held_at_the_limit_and_until_the_first_count() {
        let (early, later) = (Duration::from_secs(5), Duration::from_secs(600));
        assert!(!over_limit(4, 5, later));
        assert!(over_limit(5, 5, later));
        assert!(!over_limit(50, 0, later));
        assert!(over_limit(UNKNOWN, 5, early));
        assert!(!over_limit(UNKNOWN, 5, later));
        assert!(!over_limit(UNKNOWN, 0, early));
    }
    fn task_of(db: &Db, id: &str) -> String {
        db.workspace(id).unwrap().task_id
    }

    #[test]
    fn a_chat_is_its_own_task_and_attempts_share_one() {
        let db = db();
        assert_eq!(task_of(&db, "a"), "a");
        for id in ["x", "y"] {
            db.insert_workspace(&Workspace { id: id.into(), repo_id: "r".into(), attempt_group: Some("g".into()), ..Default::default() }).unwrap();
        }
        assert_eq!((task_of(&db, "x"), task_of(&db, "y")), ("g".into(), "g".into()));
    }

    #[test]
    fn moving_chats_keeps_the_goal_and_drops_what_is_empty() {
        let db = db();
        db.set_task_goal("b", "Old goal").unwrap();
        db.set_task_waits_on("c", Some("b")).unwrap();
        db.move_to_task("a", &["b".into()], Some("Fix the login")).unwrap();
        assert_eq!(task_of(&db, "b"), "a");
        let tasks = db.tasks().unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0], Task { id: "a".into(), goal: Some("Fix the login".into()), waits_on: None });
        assert_eq!(tasks[1].waits_on, None, "the task c waited on is gone");
        db.move_to_task("a", &["c".into()], Some("Something else")).unwrap();
        assert_eq!(db.tasks().unwrap()[0].goal.as_deref(), Some("Fix the login"));
        assert!(db.move_to_task("gone", &["a".into()], None).is_err());
    }

    #[test]
    fn a_separated_chat_gets_a_task_of_its_own() {
        let db = db();
        db.move_to_task("a", &["b".into()], None).unwrap();
        db.separate_chat("a").unwrap();
        assert_ne!(task_of(&db, "a"), "a");
        assert_eq!(task_of(&db, "b"), "a");
    }

    #[test]
    fn tasks_cannot_wait_for_each_other() {
        let db = db();
        db.set_task_waits_on("a", Some("b")).unwrap();
        db.set_task_waits_on("b", Some("c")).unwrap();
        assert!(db.set_task_waits_on("c", Some("a")).is_err());
        assert!(db.set_task_waits_on("a", Some("a")).is_err());
        db.set_task_waits_on("a", None).unwrap();
        db.set_task_waits_on("c", Some("a")).unwrap();
    }

    #[test]
    fn news_counts_turns_since_the_chat_was_open() {
        let db = db();
        let turn = |is_error: bool, interrupted: bool| AgentEvent::TurnCompleted {
            duration_ms: None, cost_usd: None, is_error, interrupted, error: is_error.then(|| "Broke".into()),
        };
        db.append_event("a", &turn(false, false)).unwrap();
        db.mark_seen("a").unwrap();
        assert!(db.chat_news().unwrap().is_empty());
        for t in [turn(false, false), turn(true, false), turn(false, true)] {
            db.append_event("a", &t).unwrap();
        }
        db.append_event("b", &turn(false, true)).unwrap();
        assert_eq!(db.chat_news().unwrap(), [ChatNews { workspace_id: "a".into(), finished: 1, failed: 1, last_error: Some("Broke".into()) }]);
        assert!(db.workspace("a").unwrap().seen_at > 0);
    }

    #[test]
    fn an_empty_goal_goes_back_to_what_was_asked() {
        let db = db();
        db.set_task_goal("a", "  Ship it ").unwrap();
        assert_eq!(db.tasks().unwrap()[0].goal.as_deref(), Some("Ship it"));
        db.set_task_goal("a", " ").unwrap();
        assert_eq!(db.tasks().unwrap()[0].goal, None);
    }
}
