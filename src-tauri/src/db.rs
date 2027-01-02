use crate::agent::AgentEvent;
use crate::routines::{Mode, Routine, RoutineRun};
use anyhow::Context;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::path::Path;

/// How far back `recent_prompts` looks, counted in events across all chats.
const PROMPT_SCAN_EVENTS: i64 = 50_000;

/// How much of the first message a summary carries.
const FIRST_TEXT: usize = 600;

pub struct Db {
    pub(crate) conn: Connection,
    pub(crate) transcript_fts: bool,
}

/// One-line text for a user message: `/skill args`, with `[image]` / `[file] name` / `[2 files]`
/// markers for attachments.
pub fn user_preview(text: String, skill: Option<String>, images: &[crate::agent::ImageRef], files: &[crate::agent::FileRef]) -> String {
    let mut s = match skill {
        Some(skill) if text.is_empty() => format!("/{skill}"),
        Some(skill) => format!("/{skill} {text}"),
        None => text,
    };
    let mut marks = Vec::new();
    match images.len() {
        0 => {}
        1 => marks.push("[image]".to_string()),
        n => marks.push(format!("[{n} images]")),
    }
    match files {
        [] => {}
        [f] => marks.push(format!("[file] {}", f.name)),
        fs => marks.push(format!("[{} files]", fs.len())),
    }
    for m in marks {
        if !s.is_empty() {
            s.push(' ');
        }
        s.push_str(&m);
    }
    s
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub base_branch: String,
    /// Whether code from this project may run (`trust.rs`).
    pub trusted: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub repo_id: String,
    pub name: String,
    pub branch: String,
    pub path: String,
    pub agent: String,
    pub model: Option<String>,
    /// Reasoning effort for this chat. None = the model's own default.
    #[serde(default)]
    pub effort: Option<String>,
    /// idle | running | done | error
    pub status: String,
    pub agent_session_id: Option<String>,
    pub issue_number: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
    /// Last event seq the user has seen (opened the workspace at or after it).
    pub seen_seq: i64,
    /// Last event seq at which the user dismissed this workspace from the inbox.
    pub dismissed_seq: i64,
    /// Profile id (`<plugin>:<name>`); None = builder.
    pub profile: Option<String>,
    /// Pack directory names disabled only in this workspace.
    pub disabled_packs: Vec<String>,
    /// MCP server IDs disabled only in this workspace.
    pub disabled_mcp_servers: Vec<String>,
    /// Hidden from the inbox until this time (ms epoch); 0 = not snoozed.
    pub pinned: bool,
    pub snoozed_until: i64,
    /// The last Ship gate / check run failed (cleared by a passing check or a new user message).
    pub checks_failed: bool,
    pub checks_command: Option<String>,
    pub checks_output: Option<String>,
    /// Files that conflicted when Orbit last tried to rebase onto base; empty = no known conflict.
    pub sync_conflicts: Vec<String>,
    /// Commits on `origin/<base>` this branch lacks / has on top, as of the last sync pass.
    pub behind: i64,
    pub ahead: i64,
    /// The routine that started this workspace, if any.
    pub routine_id: Option<String>,
    pub attempt_group: Option<String>,
    /// Unresolved reviewer threads on the PR that Orbit has not had addressed yet.
    pub comments_new: i64,
    /// "Addressed 3 comments, 1 left open": the last auto-address outcome, cleared on the next run.
    pub comments_note: Option<String>,
    /// The last restack of this workspace's PR stack hit a conflict and waits for the agent.
    pub stack_stuck: bool,
    /// Workspace this one waits for before starting (`after_mode`: "merged" | "done").
    pub after_workspace_id: Option<String>,
    pub after_mode: Option<String>,
    /// The prompt held back while the workspace waits; sent when the dependency is met.
    pub queued_prompt: Option<String>,
    /// Linear issue identifier (ENG-123) this workspace works on, and its url.
    pub linear_issue: Option<String>,
    pub linear_url: Option<String>,
    /// The remote target (ssh host or docker sandbox) this workspace runs on; None = this PC.
    pub target_id: Option<String>,
    /// The task this chat belongs to (`tasks.rs`); its own id unless it shares one.
    pub task_id: String,
    /// When the user last had this chat open (ms epoch).
    pub seen_at: i64,
}

impl Workspace {
    /// The task a new chat starts in: the one it was given, its attempts', else one of its own.
    pub fn own_task_id(&self) -> &str {
        if self.task_id.is_empty() { self.attempt_group.as_deref().unwrap_or(&self.id) } else { &self.task_id }
    }
}

/// What the inbox needs to know about a workspace's recent activity.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub workspace_id: String,
    pub last_seq: i64,
    pub last_activity_ts: i64,
    /// Start of the current turn, independent of the last streamed event.
    pub turn_started_at: Option<i64>,
    pub last_turn_seq: i64,
    pub last_turn_error: Option<String>,
    pub last_turn_interrupted: bool,
    pub last_assistant_text: Option<String>,
    pub last_user_text: Option<String>,
    /// The first thing that was asked here, clipped: what the chat is for.
    pub first_user_text: Option<String>,
    /// Name of the routine that started this workspace, if any.
    pub routine_name: Option<String>,
}

/// Another project folder attached to a workspace so its agent can read (or, via its own
/// worktree, edit) it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub workspace_id: String,
    pub path: String,
    /// Folder name, derived from `path`.
    pub name: String,
    pub editable: bool,
    /// Isolated worktree of the attached repo; set once the folder has been made editable.
    pub worktree_path: Option<String>,
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredEvent {
    pub commit_sha: Option<String>,
    pub seq: i64,
    pub ts: i64,
    pub event: AgentEvent,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  goal TEXT,
  waits_on TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestrations (
 id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, lead_workspace_id TEXT NOT NULL,
 prompt TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, error TEXT
);
CREATE TABLE IF NOT EXISTS orchestration_parts (
 id TEXT PRIMARY KEY, orchestration_id TEXT NOT NULL REFERENCES orchestrations(id) ON DELETE CASCADE,
 idx INTEGER NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL, agent TEXT NOT NULL,
 model TEXT, depends_on TEXT NOT NULL, files TEXT NOT NULL, checks TEXT NOT NULL,
 workspace_id TEXT, status TEXT NOT NULL, reason TEXT, merged_sha TEXT, attempts INTEGER NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(orchestration_id, idx)
);
CREATE INDEX IF NOT EXISTS orchestration_workspace ON orchestration_parts(workspace_id);

CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    objective TEXT NOT NULL,
    checks TEXT NOT NULL DEFAULT '[]',
    max_turns INTEGER NOT NULL DEFAULT 20,
    max_tokens INTEGER,
    max_minutes INTEGER DEFAULT 120,
    status TEXT NOT NULL CHECK(status IN ('running','paused','done','stuck','budget','blocked','stopped','failed')),
    reason TEXT,
    turns_used INTEGER NOT NULL DEFAULT 0,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_check TEXT,
    history TEXT NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX IF NOT EXISTS goals_active_workspace ON goals(workspace_id) WHERE status IN ('running','paused','blocked','budget','stuck');
CREATE TABLE IF NOT EXISTS memory_proposals (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK(scope IN ('user', 'repo')),
    repo_id TEXT,
    workspace_id TEXT,
    text TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'accepted', 'rejected')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS memory_proposals_pending ON memory_proposals(status, repo_id);

CREATE TABLE IF NOT EXISTS reviews (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    pr_number INTEGER NOT NULL,
    head_sha TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    json TEXT NOT NULL,
    UNIQUE(workspace_id, head_sha)
);
CREATE TABLE IF NOT EXISTS repos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  base_branch TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  name TEXT NOT NULL,
  branch TEXT NOT NULL,
  path TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  agent_session_id TEXT,
  issue_number INTEGER,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  ts INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_ws ON events(workspace_id, seq);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  path TEXT NOT NULL,
  editable INTEGER NOT NULL DEFAULT 0,
  worktree_path TEXT,
  branch TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(workspace_id, path)
);
CREATE TABLE IF NOT EXISTS attempt_groups (
  id TEXT PRIMARY KEY,
  prompt TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running', 'picked', 'cancelled')),
  winner_workspace_id TEXT,
  expected_count INTEGER NOT NULL,
  evaluating INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS attempt_entries (
  workspace_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  finished INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  cost_usd REAL,
  summary TEXT
);
CREATE INDEX IF NOT EXISTS attempt_entries_group ON attempt_entries(group_id);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  name TEXT NOT NULL,
  schedule TEXT NOT NULL,
  action TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT,
  profile TEXT,
  mode TEXT NOT NULL DEFAULT 'fresh',
  standing_workspace_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_run_at INTEGER,
  next_run_at INTEGER
);
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL,
  workspace_id TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  summary TEXT
);
CREATE INDEX IF NOT EXISTS routine_runs_routine ON routine_runs(routine_id, started_at);
CREATE TABLE IF NOT EXISTS slack_threads (
  channel TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel, thread_ts)
);
CREATE INDEX IF NOT EXISTS slack_threads_ws ON slack_threads(workspace_id);
CREATE TABLE IF NOT EXISTS stacks (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  base TEXT NOT NULL,
  layers TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ok',
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS repo_related (
  repo_id TEXT NOT NULL REFERENCES repos(id),
  path TEXT NOT NULL,
  PRIMARY KEY(repo_id, path)
);
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  agent TEXT,
  model TEXT,
  profile TEXT,
  run_as_goal INTEGER NOT NULL DEFAULT 0,
  goal_checks TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS backlog (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  text TEXT NOT NULL,
  template_id TEXT,
  vals TEXT NOT NULL DEFAULT '{}',
  agent TEXT,
  model TEXT,
  run_as_goal INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  workspace_id TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER
);
CREATE INDEX IF NOT EXISTS backlog_repo ON backlog(repo_id, status, priority);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  rule TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals(status, workspace_id);
CREATE TABLE IF NOT EXISTS targets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  ssh_host TEXT,
  ssh_port INTEGER,
  docker_image TEXT,
  remote_root TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS toolboxes (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS toolbox_bindings (
  repo_id TEXT PRIMARY KEY,
  toolbox_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS toolbox_approvals (
  repo_id TEXT PRIMARY KEY,
  hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS toolbox_runs (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  workspace_id TEXT,
  run TEXT NOT NULL,
  internal TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
";

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn workspace_from_row(r: &Row) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: r.get("id")?,
        repo_id: r.get("repo_id")?,
        name: r.get("name")?,
        branch: r.get("branch")?,
        path: r.get("path")?,
        agent: r.get("agent")?,
        model: r.get("model")?,
        effort: r.get("effort")?,
        status: r.get("status")?,
        agent_session_id: r.get("agent_session_id")?,
        issue_number: r.get("issue_number")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        seen_seq: r.get("seen_seq")?,
        dismissed_seq: r.get("dismissed_seq")?,
        profile: r.get("profile")?,
        disabled_packs: serde_json::from_str(&r.get::<_, String>("disabled_packs")?).unwrap_or_default(),
        disabled_mcp_servers: serde_json::from_str(&r.get::<_, String>("disabled_mcp_servers")?).unwrap_or_default(),
        pinned: r.get("pinned")?,
        snoozed_until: r.get("snoozed_until")?,
        checks_failed: r.get::<_, i64>("checks_failed")? != 0,
        checks_command: r.get("checks_command")?,
        checks_output: r.get("checks_output")?,
        sync_conflicts: r
            .get::<_, Option<String>>("sync_conflicts")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default(),
        behind: r.get("behind")?,
        ahead: r.get("ahead")?,
        routine_id: r.get("routine_id")?,
        attempt_group: r.get("attempt_group")?,
        comments_new: r.get("comments_new")?,
        comments_note: r.get("comments_note")?,
        stack_stuck: r.get::<_, i64>("stack_stuck")? != 0,
        after_workspace_id: r.get("after_workspace_id")?,
        after_mode: r.get("after_mode")?,
        queued_prompt: r.get("queued_prompt")?,
        linear_issue: r.get("linear_issue")?,
        linear_url: r.get("linear_url")?,
        target_id: r.get("target_id")?,
        task_id: r.get::<_, Option<String>>("task_id")?.map_or_else(|| r.get("id"), Ok)?,
        seen_at: r.get("seen_at")?,
    })
}

const ROUTINE_SELECT: &str = "SELECT routines.*, (SELECT status FROM routine_runs WHERE routine_id = routines.id ORDER BY started_at DESC, rowid DESC LIMIT 1) AS last_status FROM routines";

fn json_col<T: serde::de::DeserializeOwned>(r: &Row, col: &str) -> rusqlite::Result<T> {
    let text: String = r.get(col)?;
    serde_json::from_str(&text).map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e)))
}

fn routine_from_row(r: &Row) -> rusqlite::Result<Routine> {
    let mode: String = r.get("mode")?;
    Ok(Routine {
        id: r.get("id")?,
        repo_id: r.get("repo_id")?,
        name: r.get("name")?,
        schedule: json_col(r, "schedule")?,
        action: json_col(r, "action")?,
        agent: r.get("agent")?,
        model: r.get("model")?,
        profile: r.get("profile")?,
        mode: Mode::parse(&mode).unwrap_or(Mode::Fresh),
        standing_workspace_id: r.get("standing_workspace_id")?,
        enabled: r.get("enabled")?,
        created_at: r.get("created_at")?,
        last_run_at: r.get("last_run_at")?,
        next_run_at: r.get("next_run_at")?,
        last_status: r.get("last_status")?,
    })
}

fn run_from_row(r: &Row) -> rusqlite::Result<RoutineRun> {
    Ok(RoutineRun {
        id: r.get(0)?,
        routine_id: r.get(1)?,
        workspace_id: r.get(2)?,
        started_at: r.get(3)?,
        finished_at: r.get(4)?,
        status: r.get(5)?,
        summary: r.get(6)?,
    })
}

fn attachment_from_row(r: &Row) -> rusqlite::Result<Attachment> {
    let path: String = r.get("path")?;
    let name = Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    Ok(Attachment {
        id: r.get("id")?,
        workspace_id: r.get("workspace_id")?,
        name,
        path,
        editable: r.get::<_, i64>("editable")? != 0,
        worktree_path: r.get("worktree_path")?,
        branch: r.get("branch")?,
    })
}

/// Additive schema changes for databases created by older builds.
#[test]
fn startup_records_each_cut_off_turn_once() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("state.db");
    let db = Db::open(&path)?;
    db.insert_repo(&Repo{id:"r".into(),name:"repo".into(),path:"dir".into(),base_branch:"main".into(), trusted: true})?;
    for (id, status) in [("cut", "running"), ("done", "done"), ("idle", "idle"), ("goal", "running"), ("lead", "running"), ("part", "running")] {
        db.insert_workspace(&Workspace{id:id.into(),repo_id:"r".into(),status:status.into(),..Default::default()})?;
    }
    db.conn.execute_batch("INSERT INTO goals (id,workspace_id,objective,status,started_at,updated_at) VALUES ('g','goal','x','running',0,0);
        INSERT INTO orchestrations VALUES ('o','r','lead','p','s','running',0,0,NULL);
        INSERT INTO orchestration_parts (id,orchestration_id,idx,title,brief,agent,depends_on,files,checks,workspace_id,status,attempts,created_at,updated_at) VALUES ('p','o',0,'t','b','claude','[]','[]','[]','part','running',1,0,0);")?;
    drop(db);
    drop(Db::open(&path)?);
    let db = Db::open(&path)?;
    let events = db.events("cut")?;
    assert_eq!(events.len(), 1);
    assert!(matches!(&events[0].event, AgentEvent::TurnCompleted { interrupted: true, is_error: false, error: Some(e), .. } if e.starts_with("Orbit closed")));
    assert_eq!(db.workspace("cut")?.status, "idle");
    for id in ["done", "idle", "lead", "part"] {
        assert!(db.events(id)?.is_empty(), "{id}");
    }
    let goal = db.events("goal")?;
    assert!(matches!(goal.as_slice(), [StoredEvent { event: AgentEvent::Goal { .. }, .. }]));
    Ok(())
}

#[test]
fn effort_column_is_added_to_an_old_database() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA).unwrap();
    conn.execute("INSERT INTO repos (id, name, path, base_branch, created_at) VALUES ('r', 'repo', 'dir', 'main', 0)", []).unwrap();
    conn.execute("INSERT INTO workspaces (id, repo_id, name, branch, path, agent, created_at, updated_at) VALUES ('w', 'r', 'task', 'b', '/w', 'claude', 0, 0)", []).unwrap();
    migrate(&conn).unwrap();
    migrate(&conn).unwrap();
    let transcript_fts = crate::transcript_search::initialize(&conn).unwrap();
    let db = Db { conn, transcript_fts };
    let ws = db.workspace("w").unwrap();
    assert_eq!(ws.effort, None);
    db.insert_workspace(&Workspace { id: "copy".into(), effort: Some("low".into()), ..ws }).unwrap();
    assert_eq!(db.workspace("copy").unwrap().effort.as_deref(), Some("low"));
}

#[test]
fn model_changes_require_an_idle_workspace() {
    let db = Db::memory();
    db.insert_repo(&Repo{id:"r".into(),name:"repo".into(),path:"dir".into(),base_branch:"main".into(), trusted: true}).unwrap();
    db.insert_workspace(&Workspace{id:"w".into(),repo_id:"r".into(),status:"idle".into(),..Default::default()}).unwrap();
    assert!(db.change_model("w",Some("--invalid"),None).is_err());
    assert_eq!(db.change_model("w",Some("sonnet"),Some("high")).unwrap().model.as_deref(),Some("sonnet"));
    assert_eq!(db.workspace("w").unwrap().effort.as_deref(),Some("high"));
    assert!(db.change_model("w",None,Some("lots")).is_err());
    assert!(db.change_model("w",Some("a b"),None).is_err());
    db.set_status("w","running").unwrap();
    assert!(db.change_model("w",None,None).is_err());
}

#[test]
fn first_run_waits_for_explicit_choice_across_restart() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("state.db");
    assert!(Db::open(&path)?.require_access().is_err());
    let db = Db::open(&path)?;
    let initial = crate::settings::Settings { access_pending: true, ..Default::default() };
    assert!(initial.patched(&serde_json::json!({"accessPending":false})).is_err());
    db.save_access(&initial)?;
    assert!(db.require_access().is_err());
    let chosen = initial.patched(&serde_json::json!({"accessPending":false,"claudePermissionMode":"acceptEdits","codexSandbox":"workspace-write","approvalsMode":"rules"})).unwrap();
    db.save_access(&chosen)?;
    drop(db);
    Db::open(&path)?.require_access()
}

#[test]
fn upgrading_from_4_adds_the_toolbox_tables_and_keeps_data() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("state.db");
    drop(Db::open(&path)?);
    let old = Connection::open(&path)?;
    old.execute_batch("DROP TABLE toolboxes; DROP TABLE toolbox_bindings; DROP TABLE toolbox_approvals; DROP TABLE toolbox_runs;
        INSERT INTO repos (id,name,path,base_branch,created_at) VALUES ('r','repo','path','main',0); PRAGMA user_version=4;")?;
    drop(old);
    let db = Db::open(&path)?;
    assert_eq!(db.repo("r")?.name, "repo");
    db.bind_toolbox("r", Some("builtin:rust"))?;
    assert_eq!(db.bound_toolbox("r")?.as_deref(), Some("builtin:rust"));
    assert_eq!(std::fs::read_dir(path.with_extension("db.backups"))?.count(), 1);
    Ok(())
}

#[test]
fn upgrading_from_5_adds_the_effort_column_and_keeps_data() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("state.db");
    drop(Db::open(&path)?);
    let old = Connection::open(&path)?;
    old.execute_batch("ALTER TABLE workspaces DROP COLUMN effort;
        INSERT INTO repos (id,name,path,base_branch,created_at) VALUES ('r','repo','path','main',0);
        INSERT INTO workspaces(id,repo_id,name,branch,path,agent,created_at,updated_at) VALUES ('w','r','task','branch','dir','claude',1,2);
        PRAGMA user_version=5;")?;
    drop(old);
    let db = Db::open(&path)?;
    let ws = &db.workspaces()?[0];
    assert_eq!((ws.name.as_str(), ws.effort.as_deref()), ("task", None));
    assert_eq!(db.change_model("w", None, Some("high"))?.effort.as_deref(), Some("high"));
    assert_eq!(std::fs::read_dir(path.with_extension("db.backups"))?.count(), 1);
    Ok(())
}

#[test]
fn upgrading_from_6_gives_every_chat_a_task() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("state.db");
    drop(Db::open(&path)?);
    let old = Connection::open(&path)?;
    old.execute_batch("ALTER TABLE workspaces DROP COLUMN task_id; ALTER TABLE workspaces DROP COLUMN seen_at; DROP TABLE tasks;
        INSERT INTO repos (id,name,path,base_branch,created_at) VALUES ('r','repo','path','main',0);")?;
    for (id, group) in [("solo", None), ("lead", None), ("part", None), ("check", None), ("try1", Some("g")), ("try2", Some("g"))] {
        old.execute("INSERT INTO workspaces(id,repo_id,name,branch,path,agent,created_at,updated_at,attempt_group) VALUES (?1,'r',?1,'b','d','claude',1,2,?2)", params![id, group])?;
    }
    old.execute_batch("INSERT INTO orchestrations VALUES ('o','r','lead','p','s','running',0,0,NULL);
        INSERT INTO orchestration_parts (id,orchestration_id,idx,title,brief,agent,depends_on,files,checks,workspace_id,reviewer_workspace_id,status,attempts,created_at,updated_at)
            VALUES ('p','o',0,'t','b','claude','[]','[]','[]','part','check','running',1,0,0);
        PRAGMA user_version=6;")?;
    drop(old);
    let db = Db::open(&path)?;
    for (id, task) in [("solo", "solo"), ("lead", "lead"), ("part", "lead"), ("check", "lead"), ("try1", "g"), ("try2", "g")] {
        assert_eq!(db.workspace(id)?.task_id, task, "{id}");
    }
    assert!(db.workspace("solo")?.seen_at > 2);
    assert_eq!(db.workspace("solo")?.name, "solo");
    assert!(db.tasks()?.is_empty());
    Ok(())
}

/// Tables that change under the same version leave everyone's existing data without the change.
#[test]
fn a_table_change_raises_the_schema_version() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let db = Db::open(&tmp.path().join("state.db"))?;
    let mut stmt = db.conn.prepare("SELECT m.name || '.' || c.name FROM sqlite_master m, pragma_table_info(m.name) c
        WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE 'transcript_fts%' ORDER BY 1")?;
    let columns = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    let now = format!("version {SCHEMA_VERSION}\n{}\n", columns.join("\n"));
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/db-schema.txt");
    if std::env::var_os("ORBIT_WRITE_SCHEMA").is_some() { std::fs::write(&file, &now)?; }
    let saved = include_str!("../tests/fixtures/db-schema.txt").replace('\r', "");
    assert_eq!(saved, now, "Tables changed: raise SCHEMA_VERSION if the saved list has the same version, then run this test with ORBIT_WRITE_SCHEMA=1");
    Ok(())
}

#[test]
fn upgrade_040_preserves_data_and_rotates_snapshots() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("state.db");
    let old = Connection::open(&path)?;
    old.execute_batch(SCHEMA)?;
    old.execute_batch("INSERT INTO repos VALUES ('r','repo','path','main',0);
        INSERT INTO workspaces(id,repo_id,name,branch,path,agent,created_at,updated_at)
            VALUES ('w','r','task','branch','dir','codex',1,2);
        INSERT INTO routines(id,repo_id,name,schedule,action,agent,created_at)
            VALUES ('a','r','daily','daily','run','codex',3);
        INSERT INTO settings VALUES ('app_settings','{}');")?;
    drop(old);
    for i in 0..4 {
        let db = Db::open(&path)?;
        db.require_access()?;
        assert_eq!(db.workspace("w")?.pinned, i != 0);
        assert!(db.pin_workspace("w",true)?.pinned);
        assert_eq!(db.workspace("w")?.updated_at,2);
        assert_eq!(db.workspace("w")?.name, "task");
        assert_eq!(db.setting("app_settings")?.as_deref(), Some("{}"));
        assert_eq!(db.conn.query_row("SELECT name FROM routines WHERE id='a'", [], |r| r.get::<_,String>(0))?, "daily");
        assert_eq!(db.conn.query_row("PRAGMA user_version", [], |r| r.get::<_,i64>(0))?, SCHEMA_VERSION);
        if i < 3 { db.conn.pragma_update(None, "user_version", 0)?; }
    }
    let dir = path.with_extension("db.backups");
    let files = std::fs::read_dir(&dir)?.collect::<Result<Vec<_>, _>>()?;
    assert_eq!(files.len(), 3);
    for file in files {
        let backup = Connection::open(file.path())?;
        assert_eq!(backup.query_row("PRAGMA user_version", [], |r| r.get::<_,i64>(0))?, 0);
    }
    drop(Db::open(&path)?);
    assert_eq!(std::fs::read_dir(dir)?.count(), 3);
    Ok(())
}

/// `open` runs `migrate` only for a database below this. Raise it with every change to a table, or
/// Orbit cannot start on data the previous build has opened.
const SCHEMA_VERSION: i64 = 7;

fn backup_before_upgrade(conn: &Connection, path: &Path) -> anyhow::Result<()> {
    // SQLite includes committed WAL pages. Publish only a complete snapshot.
    let dir = path.with_extension("db.backups");
    std::fs::create_dir_all(&dir)?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_nanos();
    let pending = dir.join(format!("{stamp:030}.tmp"));
    let mut snapshot = Connection::open_in_memory()?;
    rusqlite::backup::Backup::new(conn, &mut snapshot)?
        .run_to_completion(128, std::time::Duration::from_millis(1), None)?;
    snapshot.execute_batch("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)")?;
    crate::secrets::migrate(&snapshot)?;
    snapshot.execute("VACUUM INTO ?1", [pending.to_str().context("invalid backup path")?])?;
    std::fs::rename(&pending, dir.join(format!("{stamp:030}.db")))?;
    let mut backups = std::fs::read_dir(dir)?
        .collect::<Result<Vec<_>, _>>()?;
    backups.retain(|entry| entry.file_name().to_string_lossy().strip_suffix(".db")
        .is_some_and(|s| s.len() == 30 && s.bytes().all(|c| c.is_ascii_digit())));
    backups.sort_by_key(|e| std::cmp::Reverse(e.file_name()));
    for old in backups.into_iter().skip(3) {
        std::fs::remove_file(old.path())?;
    }
    Ok(())
}

fn migrate(conn: &Connection) -> anyhow::Result<()> {
    let cols: Vec<String> = conn
        .prepare("PRAGMA table_info(workspaces)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<_, _>>()?;
    for (col, ddl) in [
        ("seen_seq", "ALTER TABLE workspaces ADD COLUMN seen_seq INTEGER NOT NULL DEFAULT 0"),
        ("dismissed_seq", "ALTER TABLE workspaces ADD COLUMN dismissed_seq INTEGER NOT NULL DEFAULT 0"),
        ("profile", "ALTER TABLE workspaces ADD COLUMN profile TEXT"),
        ("disabled_mcp_servers", "ALTER TABLE workspaces ADD COLUMN disabled_mcp_servers TEXT NOT NULL DEFAULT '[]'"),
        ("disabled_packs", "ALTER TABLE workspaces ADD COLUMN disabled_packs TEXT NOT NULL DEFAULT '[]'"),
        ("pinned", "ALTER TABLE workspaces ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0"),
        ("snoozed_until", "ALTER TABLE workspaces ADD COLUMN snoozed_until INTEGER NOT NULL DEFAULT 0"),
        ("checks_failed", "ALTER TABLE workspaces ADD COLUMN checks_failed INTEGER NOT NULL DEFAULT 0"),
        ("checks_command", "ALTER TABLE workspaces ADD COLUMN checks_command TEXT"),
        ("checks_output", "ALTER TABLE workspaces ADD COLUMN checks_output TEXT"),
        ("sync_conflicts", "ALTER TABLE workspaces ADD COLUMN sync_conflicts TEXT"),
        ("behind", "ALTER TABLE workspaces ADD COLUMN behind INTEGER NOT NULL DEFAULT 0"),
        ("ahead", "ALTER TABLE workspaces ADD COLUMN ahead INTEGER NOT NULL DEFAULT 0"),
        ("routine_id", "ALTER TABLE workspaces ADD COLUMN routine_id TEXT"),
        ("attempt_group", "ALTER TABLE workspaces ADD COLUMN attempt_group TEXT"),
        ("comments_seen_at", "ALTER TABLE workspaces ADD COLUMN comments_seen_at TEXT"),
        ("comments_new", "ALTER TABLE workspaces ADD COLUMN comments_new INTEGER NOT NULL DEFAULT 0"),
        ("comments_note", "ALTER TABLE workspaces ADD COLUMN comments_note TEXT"),
        ("stack_stuck", "ALTER TABLE workspaces ADD COLUMN stack_stuck INTEGER NOT NULL DEFAULT 0"),
        ("after_workspace_id", "ALTER TABLE workspaces ADD COLUMN after_workspace_id TEXT"),
        ("after_mode", "ALTER TABLE workspaces ADD COLUMN after_mode TEXT"),
        ("queued_prompt", "ALTER TABLE workspaces ADD COLUMN queued_prompt TEXT"),
        ("linear_issue", "ALTER TABLE workspaces ADD COLUMN linear_issue TEXT"),
        ("linear_url", "ALTER TABLE workspaces ADD COLUMN linear_url TEXT"),
        ("target_id", "ALTER TABLE workspaces ADD COLUMN target_id TEXT"),
        ("effort", "ALTER TABLE workspaces ADD COLUMN effort TEXT"),
    ] {
        if !cols.iter().any(|c| c == col) {
            conn.execute(ddl, [])?;
        }
    }
    for (table, col, ddl) in [
        ("goals", "test_first", "ALTER TABLE goals ADD COLUMN test_first INTEGER NOT NULL DEFAULT 0"),
        ("goals", "phase", "ALTER TABLE goals ADD COLUMN phase TEXT NOT NULL DEFAULT 'implement'"),
        ("goals", "start_sha", "ALTER TABLE goals ADD COLUMN start_sha TEXT"),
        ("goals", "red_sha", "ALTER TABLE goals ADD COLUMN red_sha TEXT"),
        ("goals", "red_tail", "ALTER TABLE goals ADD COLUMN red_tail TEXT"),
        ("goals", "red_files", "ALTER TABLE goals ADD COLUMN red_files TEXT NOT NULL DEFAULT '[]'"),
        ("goals", "test_warning_sent", "ALTER TABLE goals ADD COLUMN test_warning_sent INTEGER NOT NULL DEFAULT 0"),

        ("orchestration_parts", "base_sha", "ALTER TABLE orchestration_parts ADD COLUMN base_sha TEXT"),
        ("orchestration_parts", "reviewer_workspace_id", "ALTER TABLE orchestration_parts ADD COLUMN reviewer_workspace_id TEXT"),
        ("orchestration_parts", "review_verdict", "ALTER TABLE orchestration_parts ADD COLUMN review_verdict TEXT"),
        ("orchestration_parts", "review_findings", "ALTER TABLE orchestration_parts ADD COLUMN review_findings TEXT NOT NULL DEFAULT '[]'"),
        ("orchestration_parts", "review_rounds", "ALTER TABLE orchestration_parts ADD COLUMN review_rounds INTEGER NOT NULL DEFAULT 0"),

        ("events", "commit_sha", "ALTER TABLE events ADD COLUMN commit_sha TEXT"),
        ("events", "rewound", "ALTER TABLE events ADD COLUMN rewound INTEGER NOT NULL DEFAULT 0"),
    ] {
        let have: Vec<String> = conn.prepare(&format!("PRAGMA table_info({table})"))?.query_map([], |r| r.get::<_, String>(1))?.collect::<Result<_, _>>()?;
        if !have.iter().any(|c| c == col) {
            conn.execute(ddl, [])?;
        }
    }
    if !cols.iter().any(|c| c == "seen_at") {
        conn.execute("ALTER TABLE workspaces ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0", [])?;
        // Nothing from before the upgrade counts as news.
        conn.execute("UPDATE workspaces SET seen_at = ?1", [now()])?;
    }
    if !cols.iter().any(|c| c == "task_id") {
        conn.execute("ALTER TABLE workspaces ADD COLUMN task_id TEXT", [])?;
        // Each chat becomes a task, attempts at the same prompt share one, and a split is one task.
        conn.execute("UPDATE workspaces SET task_id = COALESCE(attempt_group, id)", [])?;
        conn.execute("UPDATE workspaces SET task_id = (
                SELECT lead.task_id FROM orchestrations o JOIN workspaces lead ON lead.id = o.lead_workspace_id
                JOIN orchestration_parts p ON p.orchestration_id = o.id
                WHERE workspaces.id IN (p.workspace_id, p.reviewer_workspace_id) LIMIT 1)
            WHERE id IN (SELECT p.workspace_id FROM orchestration_parts p JOIN orchestrations o ON o.id = p.orchestration_id JOIN workspaces lead ON lead.id = o.lead_workspace_id WHERE p.workspace_id IS NOT NULL
                UNION SELECT p.reviewer_workspace_id FROM orchestration_parts p JOIN orchestrations o ON o.id = p.orchestration_id JOIN workspaces lead ON lead.id = o.lead_workspace_id WHERE p.reviewer_workspace_id IS NOT NULL)", [])?;
    }
    // Teammates were removed before 1.0. Their tables and columns stay in older databases, unused. A
    // routine one of them owned loses its instructions and read-only setting, so it is switched off
    // rather than left to run as a plain agent.
    if conn.prepare("SELECT teammate FROM routines").is_ok() {
        conn.execute("UPDATE routines SET enabled = 0, next_run_at = NULL, teammate = NULL WHERE teammate IS NOT NULL", [])?;
    }
    let repo_cols: Vec<String> = conn
        .prepare("PRAGMA table_info(repos)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<_, _>>()?;
    for column in ["setup_script", "run_script", "copy_globs"] {
        if !repo_cols.iter().any(|c| c == column) {
            conn.execute(&format!("ALTER TABLE repos ADD COLUMN {column} TEXT"), [])?;
        }
    }
    if !repo_cols.iter().any(|c| c == "check_command") {
        conn.execute("ALTER TABLE repos ADD COLUMN check_command TEXT", [])?;
    }
    if !repo_cols.iter().any(|c| c == "auto_address") {
        conn.execute("ALTER TABLE repos ADD COLUMN auto_address TEXT", [])?;
    }
    // Projects added before trust existed keep working; rows inserted later start untrusted.
    if !repo_cols.iter().any(|c| c == "trusted") {
        conn.execute("ALTER TABLE repos ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0", [])?;
        conn.execute("UPDATE repos SET trusted = 1", [])?;
    }
    Ok(())
}

impl Db {
    fn pause_interrupted_work_on(conn: &Connection) -> anyhow::Result<()> {
        let tx = conn.unchecked_transaction()?;
        // Say why each cut-off turn ended. Running goals and splits record their own restart message.
        // Written straight to the transcript so nothing notifies, checks or saves.
        let cut_off = AgentEvent::TurnCompleted {
            duration_ms: None, cost_usd: None, is_error: false, interrupted: true,
            error: Some("Orbit closed before this turn finished. Send a message to continue the session.".into()),
        };
        tx.execute(
            "INSERT INTO events (workspace_id,ts,payload) SELECT w.id, ?1, ?2 FROM workspaces w
             WHERE w.status='running'
               AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.workspace_id=w.id AND g.status='running')
               AND NOT EXISTS (SELECT 1 FROM orchestrations o WHERE o.status IN ('running','merging','planning')
                 AND (o.lead_workspace_id=w.id OR o.id IN (SELECT orchestration_id FROM orchestration_parts p WHERE p.workspace_id=w.id OR p.reviewer_workspace_id=w.id)))",
            params![now(), serde_json::to_string(&cut_off)?],
        )?;
        let running = tx
            .prepare("SELECT * FROM goals WHERE status='running'")?
            .query_map([], Self::goal_row)?
            .collect::<Result<Vec<_>, _>>()?;
        for mut g in running {
            g.reason = Some("Orbit restarted".into());
            let event = AgentEvent::Goal {
                status: "paused".into(),
                reason: Some(crate::goals::phase_reason(&g)),
                turn: g.turns_used,
                max_turns: g.max_turns,
            };
            tx.execute(
                "INSERT INTO events (workspace_id,ts,payload) VALUES (?1,?2,?3)",
                params![g.workspace_id, now(), serde_json::to_string(&event)?],
            )?;
        }
        // `updated_at` stays: Resume counts the goal's time up to it, not the time Orbit was closed.
        tx.execute("UPDATE goals SET status='paused', reason='Orbit restarted' WHERE status='running'", [])?;
        // Checks don't survive either: give up the claim so they can be run again.
        tx.execute("UPDATE attempt_groups SET evaluating = 0 WHERE status = 'running'", [])?;
        // No agent survives a restart. Leave the part records intact so only an
        // explicit Resume command can continue work on the saved branches.
        tx.execute("UPDATE orchestrations SET status='paused', error='Orbit restarted. Review the saved work before resuming. Resume can run agents and checks.', updated_at=?1 WHERE status IN ('running','merging')", [now()])?;
        tx.execute("UPDATE orchestrations SET status='failed', error='Orbit restarted before the plan was ready. Start a new split.', updated_at=?1 WHERE status='planning'", [now()])?;
        // Agents can't survive an app restart; anything mid-run is now idle. Same transaction as the
        // transcript line above, so each cut-off turn is recorded exactly once.
        tx.execute("UPDATE workspaces SET status = 'idle' WHERE status = 'running'", [])?;
        tx.commit()?;
        Ok(())
    }

    pub fn save_goal(&self, g: &crate::goals::Goal) -> anyhow::Result<()> {
        self.conn.execute("INSERT INTO goals (id,workspace_id,objective,checks,max_turns,max_tokens,max_minutes,status,reason,turns_used,tokens_used,started_at,updated_at,last_check,history,test_first,phase,start_sha,red_sha,red_tail,red_files,test_warning_sent) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22) ON CONFLICT(id) DO UPDATE SET max_turns=excluded.max_turns,max_tokens=excluded.max_tokens,max_minutes=excluded.max_minutes,status=excluded.status,reason=excluded.reason,turns_used=excluded.turns_used,tokens_used=excluded.tokens_used,started_at=excluded.started_at,updated_at=excluded.updated_at,last_check=excluded.last_check,history=excluded.history,test_first=excluded.test_first,phase=excluded.phase,start_sha=excluded.start_sha,red_sha=excluded.red_sha,red_tail=excluded.red_tail,red_files=excluded.red_files,test_warning_sent=excluded.test_warning_sent",
            params![g.id,g.workspace_id,g.objective,serde_json::to_string(&g.checks)?,g.max_turns,g.max_tokens.map(|n| n.min(i64::MAX as u64) as i64),g.max_minutes,g.status,g.reason,g.turns_used,g.tokens_used.min(i64::MAX as u64) as i64,g.started_at,g.updated_at,g.last_check.as_ref().map(serde_json::to_string).transpose()?,serde_json::to_string(&g.history)?,g.test_first,g.phase,g.start_sha,g.red_sha,g.red_tail,serde_json::to_string(&g.red_files)?,g.test_warning_sent])?;
        Ok(())
    }
    fn goal_row(r: &Row<'_>) -> rusqlite::Result<crate::goals::Goal> {
        fn json<T: serde::de::DeserializeOwned>(r: &Row<'_>, key: &str) -> rusqlite::Result<T> {
            let s: String = r.get(key)?;
            serde_json::from_str(&s).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })
        }
        let last: Option<String> = r.get("last_check")?;
        Ok(crate::goals::Goal {
            id: r.get("id")?,
            workspace_id: r.get("workspace_id")?,
            objective: r.get("objective")?,
            checks: json(r, "checks")?,
            max_turns: r.get("max_turns")?,
            max_tokens: r.get::<_, Option<i64>>("max_tokens")?.map(|n| n as u64),
            max_minutes: r.get("max_minutes")?,
            status: r.get("status")?,
            reason: r.get("reason")?,
            turns_used: r.get("turns_used")?,
            tokens_used: r.get::<_, i64>("tokens_used")? as u64,
            started_at: r.get("started_at")?,
            updated_at: r.get("updated_at")?,
            last_check: last
                .map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(e),
                    )
                })?,
            history: json(r, "history")?,
            test_first: r.get("test_first")?,
            phase: r.get("phase")?,
            start_sha: r.get("start_sha")?,
            red_sha: r.get("red_sha")?,
            red_tail: r.get("red_tail")?,
            red_files: json(r, "red_files")?,
            test_warning_sent: r.get("test_warning_sent")?,
        })
    }
    pub fn goal(&self, id: &str) -> anyhow::Result<Option<crate::goals::Goal>> {
        Ok(self
            .conn
            .query_row("SELECT * FROM goals WHERE id=?1", [id], Self::goal_row)
            .optional()?)
    }
    pub fn goal_for_workspace(&self, id: &str) -> anyhow::Result<Option<crate::goals::Goal>> {
        Ok(self.conn.query_row("SELECT * FROM goals WHERE workspace_id=?1 ORDER BY CASE WHEN status IN ('running','paused','blocked','budget','stuck') THEN 0 ELSE 1 END, started_at DESC, rowid DESC LIMIT 1", [id], Self::goal_row).optional()?)
    }
    pub fn goals(&self) -> anyhow::Result<Vec<crate::goals::Goal>> {
        let mut stmt = self.conn.prepare("SELECT * FROM goals WHERE status IN ('running','paused','blocked','budget','stuck') OR id IN (SELECT id FROM goals ORDER BY updated_at DESC LIMIT 50) ORDER BY updated_at DESC")?;
        let rows = stmt
            .query_map([], Self::goal_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn save_review(&self, review: &crate::review::Review) -> anyhow::Result<()> {
        self.conn.execute("INSERT OR REPLACE INTO reviews (workspace_id, pr_number, head_sha, created_at, json) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![review.workspace_id, review.pr_number as i64, review.head_sha, review.created_at, serde_json::to_string(review)?])?;
        Ok(())
    }

    /// The pull request reviews of a chat, oldest first. One that cannot be read is skipped.
    pub fn reviews_for(&self, workspace_id: &str) -> anyhow::Result<Vec<crate::review::Review>> {
        let mut stmt = self.conn.prepare("SELECT json FROM reviews WHERE workspace_id = ?1 ORDER BY created_at")?;
        let rows = stmt.query_map([workspace_id], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.iter().filter_map(|json| serde_json::from_str(json).ok()).collect())
    }

    pub fn review(&self, workspace_id: &str, head_sha: Option<&str>) -> anyhow::Result<Option<crate::review::Review>> {
        let json: Option<String> = self.conn.query_row(
            "SELECT json FROM reviews WHERE workspace_id = ?1 AND (?2 IS NULL OR head_sha = ?2) ORDER BY created_at DESC, rowid DESC LIMIT 1",
            params![workspace_id, head_sha], |r| r.get(0)).optional()?;
        json.map(|s| serde_json::from_str(&s).map_err(Into::into)).transpose()
    }

    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(path).with_context(|| format!("open {}", path.display()))?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        anyhow::ensure!(version <= SCHEMA_VERSION, "Database requires a newer Orbit version");
        if version < SCHEMA_VERSION {
            let existing = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master)", [], |r| r.get::<_, bool>(0))?;
            if existing {
                backup_before_upgrade(&conn, path)?;
            }
            conn.pragma_update(None, "secure_delete", true)?;
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(SCHEMA)?;
            if !existing {
                tx.execute("INSERT INTO settings VALUES ('access_pending','1')", [])?;
            }
            crate::secrets::migrate(&tx)?;
            migrate(&tx)?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
            tx.commit()?;
            conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE)")?;
        }
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // Never fall back to unrestricted defaults if another account owns this database.
        let settings: Option<String> = conn.query_row("SELECT value FROM settings WHERE key='app_settings'", [], |r| r.get(0)).optional()?;
        if let Some(value) = settings { crate::secrets::open("app_settings", value)?; }
        Self::pause_interrupted_work_on(&conn)?;
        let transcript_fts = crate::transcript_search::initialize(&conn)?;
        Ok(Self { conn, transcript_fts })
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        migrate(&conn).unwrap();
        let transcript_fts = crate::transcript_search::initialize(&conn).unwrap();
        Self { conn, transcript_fts }
    }

    pub fn memory_insert(&self, p: &crate::memory::MemoryProposal) -> anyhow::Result<()> {
        self.conn.execute("INSERT INTO memory_proposals (id, scope, repo_id, workspace_id, text, reason, status, created_at, decided_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![p.id, p.scope, p.repo_id, p.workspace_id, p.text, p.reason, p.status, p.created_at, p.decided_at])?;
        Ok(())
    }

    fn memory_row(r: &Row<'_>) -> rusqlite::Result<crate::memory::MemoryProposal> {
        Ok(crate::memory::MemoryProposal { id: r.get(0)?, scope: r.get(1)?, repo_id: r.get(2)?, workspace_id: r.get(3)?, text: r.get(4)?, reason: r.get(5)?, status: r.get(6)?, created_at: r.get(7)?, decided_at: r.get(8)? })
    }

    pub fn memory_proposal(&self, id: &str) -> anyhow::Result<crate::memory::MemoryProposal> {
        Ok(self.conn.query_row("SELECT id, scope, repo_id, workspace_id, text, reason, status, created_at, decided_at FROM memory_proposals WHERE id=?1", [id], Self::memory_row)?)
    }

    /// A repository view includes global user proposals; no filter lists all pending proposals.
    pub fn memory_pending(&self, repo_id: Option<&str>) -> anyhow::Result<Vec<crate::memory::MemoryProposal>> {
        let mut stmt = self.conn.prepare("SELECT id, scope, repo_id, workspace_id, text, reason, status, created_at, decided_at FROM memory_proposals WHERE status='pending' AND (?1 IS NULL OR scope='user' OR repo_id=?1) ORDER BY created_at DESC, id")?;
        let rows = stmt.query_map([repo_id], Self::memory_row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }

    pub fn memory_decide(&self, id: &str, status: &str, text: Option<&str>) -> anyhow::Result<()> {
        anyhow::ensure!(matches!(status, "accepted" | "rejected"), "invalid memory decision");
        let n = self.conn.execute("UPDATE memory_proposals SET status=?2, decided_at=?3, text=COALESCE(?4, text) WHERE id=?1 AND status='pending'", params![id, status, now(), text])?;
        anyhow::ensure!(n == 1, "pending memory proposal not found");
        Ok(())
    }

    pub fn require_access(&self) -> anyhow::Result<()> {
        anyhow::ensure!(self.setting("access_pending")?.is_none(), "Choose agent access before starting a task");
        Ok(())
    }

    pub fn save_access(&self, settings: &crate::settings::Settings) -> anyhow::Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        self.set_setting(crate::settings::KEY, &serde_json::to_string(settings)?)?;
        if !settings.access_pending {
            tx.execute("DELETE FROM settings WHERE key='access_pending'", [])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn setting(&self, key: &str) -> anyhow::Result<Option<String>> {
        self.conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
            .optional()?.map(|value| crate::secrets::open(key, value)).transpose()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
            params![key, crate::secrets::seal(key, value)?],
        )?;
        Ok(())
    }

    pub fn insert_repo(&self, repo: &Repo) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO repos (id, name, path, base_branch, created_at, trusted) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![repo.id, repo.name, repo.path, repo.base_branch, now(), repo.trusted],
        )?;
        Ok(())
    }

    pub fn repos(&self) -> anyhow::Result<Vec<Repo>> {
        let mut stmt = self.conn.prepare("SELECT id, name, path, base_branch, trusted FROM repos ORDER BY name")?;
        let rows = stmt.query_map([], |r| {
            Ok(Repo { id: r.get(0)?, name: r.get(1)?, path: r.get(2)?, base_branch: r.get(3)?, trusted: r.get(4)? })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn repo(&self, id: &str) -> anyhow::Result<Repo> {
        Ok(self.conn.query_row("SELECT id, name, path, base_branch, trusted FROM repos WHERE id = ?1", [id], |r| {
            Ok(Repo { id: r.get(0)?, name: r.get(1)?, path: r.get(2)?, base_branch: r.get(3)?, trusted: r.get(4)? })
        })?)
    }

    pub fn insert_workspace(&self, ws: &Workspace) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO workspaces (id, repo_id, name, branch, path, agent, model, status, issue_number, created_at, updated_at, profile, routine_id, disabled_packs, disabled_mcp_servers, attempt_group, target_id, effort, task_id, seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
            params![
                ws.id, ws.repo_id, ws.name, ws.branch, ws.path, ws.agent, ws.model, ws.status,
                ws.issue_number, ws.created_at, ws.updated_at, ws.profile, ws.routine_id,
                serde_json::to_string(&ws.disabled_packs)?, serde_json::to_string(&ws.disabled_mcp_servers)?, ws.attempt_group, ws.target_id, ws.effort, ws.own_task_id(), ws.created_at
            ],
        )?;
        Ok(())
    }

    // ---- remote targets
    pub fn targets(&self) -> anyhow::Result<Vec<crate::targets::Target>> {
        let mut stmt = self.conn.prepare("SELECT id, kind, name, ssh_host, ssh_port, docker_image, remote_root, created_at FROM targets ORDER BY name")?;
        let rows = stmt.query_map([], crate::targets::target_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn target(&self, id: &str) -> anyhow::Result<crate::targets::Target> {
        Ok(self.conn.query_row(
            "SELECT id, kind, name, ssh_host, ssh_port, docker_image, remote_root, created_at FROM targets WHERE id = ?1",
            [id],
            crate::targets::target_from_row,
        )?)
    }

    pub fn save_target(&self, t: &crate::targets::Target) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO targets (id, kind, name, ssh_host, ssh_port, docker_image, remote_root, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET kind = ?2, name = ?3, ssh_host = ?4, ssh_port = ?5, docker_image = ?6, remote_root = ?7",
            params![t.id, t.kind, t.name, t.ssh_host, t.ssh_port, t.docker_image, t.remote_root, t.created_at],
        )?;
        Ok(())
    }

    pub fn delete_target(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM targets WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Workspaces (live or archived) still placed on a target.
    pub fn target_workspace_count(&self, id: &str) -> anyhow::Result<i64> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM workspaces WHERE target_id = ?1 AND archived = 0", [id], |r| r.get(0))?)
    }

    pub fn set_linear(&self, id: &str, identifier: &str, url: &str) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET linear_issue = ?2, linear_url = ?3, updated_at = ?4 WHERE id = ?1", params![id, identifier, url, now()])?;
        self.workspace(id)
    }

    pub fn slack_thread_add(&self, channel: &str, thread_ts: &str, workspace_id: &str, user: &str) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO slack_threads (channel, thread_ts, workspace_id, user_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![channel, thread_ts, workspace_id, user, now()],
        )?;
        Ok(())
    }

    /// (workspace id, user id) of the Slack thread, if Orbit started or adopted it.
    pub fn slack_thread(&self, channel: &str, thread_ts: &str) -> anyhow::Result<Option<(String, String)>> {
        let mut stmt = self.conn.prepare("SELECT workspace_id, user_id FROM slack_threads WHERE channel = ?1 AND thread_ts = ?2")?;
        let mut rows = stmt.query_map(params![channel, thread_ts], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.next().transpose()?)
    }

    /// (channel, thread_ts) to report back to for a workspace started from Slack.
    pub fn slack_thread_for_workspace(&self, workspace_id: &str) -> anyhow::Result<Option<(String, String)>> {
        let mut stmt = self.conn.prepare("SELECT channel, thread_ts FROM slack_threads WHERE workspace_id = ?1 ORDER BY created_at LIMIT 1")?;
        let mut rows = stmt.query_map(params![workspace_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.next().transpose()?)
    }

    pub fn workspaces(&self) -> anyhow::Result<Vec<Workspace>> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM workspaces WHERE archived = 0 ORDER BY updated_at DESC")?;
        let rows = stmt.query_map([], workspace_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn archived_workspaces(&self) -> anyhow::Result<Vec<Workspace>> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM workspaces WHERE archived = 1 ORDER BY updated_at DESC")?;
        let rows = stmt.query_map([], workspace_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn change_model(&self,id: &str,model: Option<&str>,effort: Option<&str>) -> anyhow::Result<Workspace> {
        let agent = self.workspace(id).ok().and_then(|w| crate::agent::AgentKind::parse(&w.agent));
        let valid = |m: &str| agent.map_or_else(|| crate::agent::models::valid_id(m), |a| crate::agent::models::valid_for(a, m));
        anyhow::ensure!(model.is_none_or(valid), "Choose a valid model");
        anyhow::ensure!(effort.is_none_or(crate::agent::models::valid_effort), "Choose a valid effort");
        // "" is "back to the default", which Codex has to be told; NULL is "never set".
        let updated = self.conn.execute("UPDATE workspaces SET model=?2, effort=CASE WHEN ?3 IS NULL AND effort IS NOT NULL THEN '' ELSE ?3 END WHERE id=?1 AND status!='running'",params![id,model,effort])?;
        anyhow::ensure!(updated == 1,"Wait until this workspace is idle to change models");
        self.workspace(id)
    }

    pub fn pin_workspace(&self,id: &str,pinned: bool) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET pinned=?2 WHERE id=?1", params![id,pinned])?;
        self.workspace(id)
    }

    pub fn unarchive_workspace(&self, id: &str) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET archived = 0, updated_at = ?2 WHERE id = ?1", params![id, now()])?;
        self.workspace(id)
    }

    pub fn live_workspace(&self, id: &str) -> anyhow::Result<Workspace> {
        self.conn.query_row("SELECT * FROM workspaces WHERE id = ?1 AND archived = 0", [id], workspace_from_row)
            .with_context(|| format!("Restore workspace {id} from Library before continuing"))
    }

    pub fn workspace(&self, id: &str) -> anyhow::Result<Workspace> {
        self
            .conn
            .query_row("SELECT * FROM workspaces WHERE id = ?1", [id], workspace_from_row)
            .with_context(|| format!("workspace {id} not found"))
    }

    pub fn set_status(&self, id: &str, status: &str) -> anyhow::Result<Workspace> {
        self.conn.execute(
            "UPDATE workspaces SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, status, now()],
        )?;
        self.workspace(id)
    }

    /// Display name only; the branch and worktree path never change.
    pub fn set_name(&self, id: &str, name: &str) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET name = ?2 WHERE id = ?1", params![id, name])?;
        self.workspace(id)
    }

    pub fn set_profile(&self, id: &str, profile: Option<&str>) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET profile = ?2 WHERE id = ?1", params![id, profile])?;
        self.workspace(id)
    }

    pub fn set_workspace_packs(&self, id: &str, disabled: &[String]) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET disabled_packs = ?2 WHERE id = ?1", params![id, serde_json::to_string(disabled)?])?;
        self.workspace(id)
    }

    pub fn set_workspace_mcp_servers(&self, id: &str, disabled: &[String]) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET disabled_mcp_servers = ?2 WHERE id = ?1", params![id, serde_json::to_string(disabled)?])?;
        self.workspace(id)
    }

    pub fn set_snoozed(&self, id: &str, until: i64) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET snoozed_until = ?2 WHERE id = ?1", params![id, until])?;
        self.workspace(id)
    }

    /// Records a check run's outcome. `failed` raises the inbox flag; a pass clears it.
    pub fn set_checks(&self, id: &str, failed: bool, command: &str, output: &str) -> anyhow::Result<Workspace> {
        self.conn.execute(
            "UPDATE workspaces SET checks_failed = ?2, checks_command = ?3, checks_output = ?4 WHERE id = ?1",
            params![id, failed, command, output],
        )?;
        self.workspace(id)
    }

    /// Clears the failed-checks flag; true if it was set.
    pub fn clear_checks_failed(&self, id: &str) -> anyhow::Result<bool> {
        Ok(self.conn.execute("UPDATE workspaces SET checks_failed = 0 WHERE id = ?1 AND checks_failed = 1", [id])? > 0)
    }

    pub fn set_sync(&self, id: &str, behind: i64, ahead: i64, conflicts: &[String]) -> anyhow::Result<Workspace> {
        let json = if conflicts.is_empty() { None } else { Some(serde_json::to_string(conflicts)?) };
        self.conn.execute(
            "UPDATE workspaces SET behind = ?2, ahead = ?3, sync_conflicts = ?4 WHERE id = ?1",
            params![id, behind, ahead, json],
        )?;
        self.workspace(id)
    }

    /// Per-repo override of the auto-detected check command.
    pub fn check_command(&self, repo_id: &str) -> anyhow::Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT check_command FROM repos WHERE id = ?1", [repo_id], |r| r.get::<_, Option<String>>(0))
            .optional()?
            .flatten())
    }

    pub fn set_check_command(&self, repo_id: &str, cmd: Option<&str>) -> anyhow::Result<()> {
        self.conn.execute("UPDATE repos SET check_command = ?2 WHERE id = ?1", params![repo_id, cmd])?;
        Ok(())
    }

    /// Per-repo override of the `autoAddressComments` setting (NULL = follow the setting).
    pub fn repo_auto_address(&self, repo_id: &str) -> anyhow::Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT auto_address FROM repos WHERE id = ?1", [repo_id], |r| r.get::<_, Option<String>>(0))
            .optional()?
            .flatten())
    }

    pub fn set_repo_auto_address(&self, repo_id: &str, mode: Option<&str>) -> anyhow::Result<()> {
        self.conn.execute("UPDATE repos SET auto_address = ?2 WHERE id = ?1", params![repo_id, mode])?;
        Ok(())
    }

    /// Newest comment time (ISO 8601, so it compares as text) already handed to the agent.
    pub fn comments_seen_at(&self, id: &str) -> anyhow::Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT comments_seen_at FROM workspaces WHERE id = ?1", [id], |r| r.get::<_, Option<String>>(0))
            .optional()?
            .flatten())
    }

    /// Only moves forward. `note` replaces the outcome line (None keeps it); `new_count` is the pending count.
    pub fn set_comments_state(&self, id: &str, seen_at: Option<&str>, new_count: Option<i64>, note: Option<Option<&str>>) -> anyhow::Result<Workspace> {
        if let Some(at) = seen_at {
            self.conn.execute("UPDATE workspaces SET comments_seen_at = ?2 WHERE id = ?1 AND (comments_seen_at IS NULL OR comments_seen_at < ?2)", params![id, at])?;
        }
        if let Some(n) = new_count {
            self.conn.execute("UPDATE workspaces SET comments_new = ?2 WHERE id = ?1", params![id, n])?;
        }
        if let Some(note) = note {
            self.conn.execute("UPDATE workspaces SET comments_note = ?2 WHERE id = ?1", params![id, note])?;
        }
        self.workspace(id)
    }

    pub fn stack(&self, workspace_id: &str) -> anyhow::Result<Option<crate::stacks::Stack>> {
        let row = self
            .conn
            .query_row("SELECT base, layers, state, note, created_at FROM stacks WHERE workspace_id = ?1", [workspace_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, i64>(4)?))
            })
            .optional()?;
        Ok(row.map(|(base, layers, state, note, created_at)| crate::stacks::Stack {
            workspace_id: workspace_id.to_string(),
            base,
            layers: serde_json::from_str(&layers).unwrap_or_default(),
            state,
            note,
            created_at,
        }))
    }

    pub fn save_stack(&self, s: &crate::stacks::Stack) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO stacks (workspace_id, base, layers, state, note, created_at) VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(workspace_id) DO UPDATE SET base=excluded.base, layers=excluded.layers, state=excluded.state, note=excluded.note",
            params![s.workspace_id, s.base, serde_json::to_string(&s.layers)?, s.state, s.note, s.created_at],
        )?;
        Ok(())
    }

    /// Holds `prompt` until `after` (a workspace id) is merged or done.
    pub fn set_waiting(&self, id: &str, after: &str, mode: &str, prompt: &str) -> anyhow::Result<Workspace> {
        self.conn.execute(
            "UPDATE workspaces SET after_workspace_id = ?2, after_mode = ?3, queued_prompt = ?4 WHERE id = ?1",
            params![id, after, mode, prompt],
        )?;
        self.workspace(id)
    }

    /// Clears the dependency and takes the queued prompt in one statement, so two triggers (a merge
    /// event and a sweep) can never both start the same workspace. None = nothing was waiting.
    pub fn take_waiting(&self, id: &str) -> anyhow::Result<Option<String>> {
        let prompt: Option<String> = self.conn.query_row("SELECT queued_prompt FROM workspaces WHERE id = ?1", [id], |r| r.get(0))?;
        let changed = self.conn.execute(
            "UPDATE workspaces SET after_workspace_id = NULL, after_mode = NULL, queued_prompt = NULL WHERE id = ?1 AND after_workspace_id IS NOT NULL",
            [id],
        )?;
        Ok(if changed == 1 { Some(prompt.unwrap_or_default()) } else { None })
    }

    pub fn set_stack_stuck(&self, id: &str, stuck: bool) -> anyhow::Result<Workspace> {
        self.conn.execute("UPDATE workspaces SET stack_stuck = ?2 WHERE id = ?1", params![id, stuck as i64])?;
        self.workspace(id)
    }

    pub fn repo_scripts(&self, repo_id: &str) -> anyhow::Result<crate::setup::RepoScripts> {
        Ok(self.conn.query_row(
            "SELECT setup_script, run_script, copy_globs FROM repos WHERE id = ?1", [repo_id], |r| {
                let globs: Option<String> = r.get(2)?;
                Ok(crate::setup::RepoScripts {
                    setup_script: r.get(0)?, run_script: r.get(1)?,
                    copy_globs: globs.unwrap_or_default().lines().map(String::from).collect(),
                })
            })?)
    }

    pub fn set_repo_scripts(&self, repo_id: &str, scripts: &crate::setup::RepoScripts) -> anyhow::Result<()> {
        self.conn.execute(
            "UPDATE repos SET setup_script = ?2, run_script = ?3, copy_globs = ?4 WHERE id = ?1",
            params![repo_id, scripts.setup_script, scripts.run_script, scripts.copy_globs.join("\n")],
        )?;
        Ok(())
    }

    /// The user's latest message (with its `/skill` prefix), for naming save-point commits.
    pub fn last_user_text(&self, id: &str) -> Option<String> {
        match self.latest(id, "userMessage").ok().flatten()?.event {
            AgentEvent::UserMessage { text, skill, images, files, .. } => Some(user_preview(text, skill, &images, &files)),
            _ => None,
        }
    }

    pub fn set_agent_session(&self, id: &str, session_id: &str) -> anyhow::Result<()> {
        self.conn
            .execute("UPDATE workspaces SET agent_session_id = ?2 WHERE id = ?1", params![id, session_id])?;
        Ok(())
    }

    pub fn clear_agent_session(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE workspaces SET agent_session_id = NULL WHERE id = ?1", [id])?;
        Ok(())
    }

    /// `Usage` and `SessionReset` events (one workspace, or all of them), in seq order.
    /// Payloads are serde-tagged, so a prefix LIKE finds them without parsing every event.
    pub fn usage_rows(&self, workspace_id: Option<&str>) -> anyhow::Result<Vec<crate::usage::Row>> {
        let mut stmt = self.conn.prepare(
            "SELECT workspace_id, ts, payload FROM events
             WHERE (?1 IS NULL OR workspace_id = ?1)
               AND (payload LIKE '{\"type\":\"usage\"%' OR payload LIKE '{\"type\":\"sessionReset\"%')
             ORDER BY seq",
        )?;
        let rows = stmt.query_map([workspace_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (workspace_id, ts, payload) = row?;
            if let Ok(event) = serde_json::from_str(&payload) {
                out.push(crate::usage::Row { workspace_id, ts, event });
            }
        }
        Ok(out)
    }

    /// Every workspace, archived or not, so usage history survives archiving.
    pub fn all_workspaces(&self) -> anyhow::Result<Vec<Workspace>> {
        let mut stmt = self.conn.prepare("SELECT * FROM workspaces")?;
        let rows = stmt.query_map([], workspace_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn last_seq(&self, id: &str) -> anyhow::Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM events WHERE workspace_id = ?1 AND rewound = 0", [id], |r| r.get(0))?)
    }

    /// Marks everything up to the latest event as seen. Returns the new seen seq.
    pub fn mark_seen(&self, id: &str) -> anyhow::Result<i64> {
        let seq = self.last_seq(id)?;
        self.conn
            .execute("UPDATE workspaces SET seen_seq = MAX(seen_seq, ?2), seen_at = ?3 WHERE id = ?1", params![id, seq, now()])?;
        Ok(seq)
    }

    /// Hides the workspace from the inbox until it has new activity. Returns the dismissed seq.
    pub fn dismiss(&self, id: &str) -> anyhow::Result<i64> {
        let seq = self.last_seq(id)?;
        self.conn
            .execute("UPDATE workspaces SET dismissed_seq = MAX(dismissed_seq, ?2) WHERE id = ?1", params![id, seq])?;
        Ok(seq)
    }

    /// Latest event of a given type (payloads are serde-tagged, so they start with {"type":"…").
    fn latest(&self, id: &str, kind: &str) -> anyhow::Result<Option<StoredEvent>> {
        let prefix = format!("{{\"type\":\"{kind}\"%");
        let row = self
            .conn
            .query_row(
                "SELECT seq, ts, payload FROM events WHERE workspace_id = ?1 AND rewound = 0 AND payload LIKE ?2 ORDER BY seq DESC LIMIT 1",
                params![id, prefix],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
            )
            .optional()?;
        Ok(row.and_then(|(seq, ts, payload)| serde_json::from_str(&payload).ok().map(|event| StoredEvent { seq, ts, event, commit_sha: None })))
    }

    pub fn summary(&self, id: &str) -> anyhow::Result<Summary> {
        let (last_seq, last_activity_ts) = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(seq), 0), COALESCE(MAX(ts), 0) FROM events WHERE workspace_id = ?1 AND rewound = 0",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
        let mut s = Summary { workspace_id: id.to_string(), last_seq, last_activity_ts, ..Default::default() };
        s.routine_name = self
            .conn
            .query_row(
                "SELECT r.name FROM workspaces w JOIN routines r ON r.id = w.routine_id WHERE w.id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(StoredEvent { seq, event: AgentEvent::TurnCompleted { is_error, error, interrupted, .. }, .. }) =
            self.latest(id, "turnCompleted")?
        {
            s.last_turn_seq = seq;
            s.last_turn_error = if is_error { error.or(Some("Turn failed".into())) } else { None };
            s.last_turn_interrupted = interrupted;
        }
        if s.last_seq > s.last_turn_seq {
            // Stop at the newest turn boundary. Never load a transcript to render the dashboard.
            let boundary = self.conn.query_row(
                r#"SELECT ts, payload LIKE '{"type":"turnStarted"%' FROM events
                   WHERE workspace_id = ?1 AND rewound = 0 AND seq > ?2
                   AND (payload LIKE '{"type":"turnStarted"%' OR payload LIKE '{"type":"sessionReset"%'
                        OR payload LIKE '{"type":"exited"%') ORDER BY seq DESC LIMIT 1"#,
                params![id, s.last_turn_seq],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, bool>(1)?)),
            ).optional()?;
            s.turn_started_at = boundary.and_then(|(ts, started)| started.then_some(ts));
        }
        if let Some(StoredEvent { event: AgentEvent::Message { text }, .. }) = self.latest(id, "message")? {
            s.last_assistant_text = Some(text);
        }
        if let Some(StoredEvent { event: AgentEvent::UserMessage { text, skill, images, files, .. }, .. }) = self.latest(id, "userMessage")? {
            s.last_user_text = Some(user_preview(text, skill, &images, &files));
        }
        let first: Option<String> = self.conn.query_row(
            r#"SELECT payload FROM events WHERE workspace_id = ?1 AND rewound = 0 AND payload LIKE '{"type":"userMessage"%' ORDER BY seq LIMIT 1"#,
            [id], |r| r.get(0)).optional()?;
        if let Some(AgentEvent::UserMessage { text, skill, images, files, .. }) = first.and_then(|p| serde_json::from_str(&p).ok()) {
            s.first_user_text = Some(user_preview(text, skill, &images, &files).chars().take(FIRST_TEXT).collect());
        }
        Ok(s)
    }

    pub fn attachments(&self, workspace_id: &str) -> anyhow::Result<Vec<Attachment>> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM attachments WHERE workspace_id = ?1 ORDER BY created_at, rowid")?;
        let rows = stmt.query_map([workspace_id], attachment_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn attachment(&self, id: &str) -> anyhow::Result<Attachment> {
        self
            .conn
            .query_row("SELECT * FROM attachments WHERE id = ?1", [id], attachment_from_row)
            .with_context(|| format!("attachment {id} not found"))
    }

    /// Idempotent per (workspace, path): attaching the same folder twice returns the first row.
    pub fn add_attachment(&self, workspace_id: &str, path: &str) -> anyhow::Result<Attachment> {
        self.conn.execute(
            "INSERT OR IGNORE INTO attachments (id, workspace_id, path, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![uuid::Uuid::new_v4().to_string(), workspace_id, path, now()],
        )?;
        Ok(self.conn.query_row(
            "SELECT * FROM attachments WHERE workspace_id = ?1 AND path = ?2",
            params![workspace_id, path],
            attachment_from_row,
        )?)
    }

    pub fn set_attachment_editable(
        &self,
        id: &str,
        editable: bool,
        worktree: Option<(&str, &str)>,
    ) -> anyhow::Result<Attachment> {
        self.conn.execute("UPDATE attachments SET editable = ?2 WHERE id = ?1", params![id, editable])?;
        if let Some((path, branch)) = worktree {
            self.conn.execute(
                "UPDATE attachments SET worktree_path = ?2, branch = ?3 WHERE id = ?1",
                params![id, path, branch],
            )?;
        }
        self.attachment(id)
    }

    pub fn remove_attachment(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM attachments WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Folders attached automatically to every new workspace of the repo.
    pub fn related_defaults(&self, repo_id: &str) -> anyhow::Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT path FROM repo_related WHERE repo_id = ?1 ORDER BY path")?;
        let rows = stmt.query_map([repo_id], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn set_related_default(&self, repo_id: &str, path: &str, enabled: bool) -> anyhow::Result<()> {
        if enabled {
            self.conn
                .execute("INSERT OR IGNORE INTO repo_related (repo_id, path) VALUES (?1, ?2)", params![repo_id, path])?;
        } else {
            self.conn
                .execute("DELETE FROM repo_related WHERE repo_id = ?1 AND path = ?2", params![repo_id, path])?;
        }
        Ok(())
    }

    // ---- routines

    pub fn insert_routine(&self, r: &Routine) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO routines (id, repo_id, name, schedule, action, agent, model, profile, mode, standing_workspace_id, enabled, created_at, last_run_at, next_run_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                r.id, r.repo_id, r.name, serde_json::to_string(&r.schedule)?, serde_json::to_string(&r.action)?, r.agent, r.model,
                r.profile, r.mode.as_str(), r.standing_workspace_id, r.enabled, r.created_at, r.last_run_at, r.next_run_at
            ],
        )?;
        Ok(())
    }

    /// Rewrites everything the user can edit plus the schedule state; keeps `created_at`.
    pub fn update_routine(&self, r: &Routine) -> anyhow::Result<()> {
        self.conn.execute(
            "UPDATE routines SET repo_id = ?2, name = ?3, schedule = ?4, action = ?5, agent = ?6, model = ?7, profile = ?8, mode = ?9,
             standing_workspace_id = ?10, enabled = ?11, next_run_at = ?12 WHERE id = ?1",
            params![
                r.id, r.repo_id, r.name, serde_json::to_string(&r.schedule)?, serde_json::to_string(&r.action)?, r.agent, r.model,
                r.profile, r.mode.as_str(), r.standing_workspace_id, r.enabled, r.next_run_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_routine(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM routine_runs WHERE routine_id = ?1", [id])?;
        self.conn.execute("DELETE FROM routines WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn routines(&self) -> anyhow::Result<Vec<Routine>> {
        let mut stmt = self.conn.prepare(&format!("{ROUTINE_SELECT} ORDER BY created_at"))?;
        let rows = stmt.query_map([], routine_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn routine(&self, id: &str) -> anyhow::Result<Routine> {
        self
            .conn
            .query_row(&format!("{ROUTINE_SELECT} WHERE routines.id = ?1"), [id], routine_from_row)
            .with_context(|| format!("routine {id} not found"))
    }

    pub fn set_routine_next(&self, id: &str, next: Option<i64>, enabled: bool) -> anyhow::Result<()> {
        self.conn.execute("UPDATE routines SET next_run_at = ?2, enabled = ?3 WHERE id = ?1", params![id, next, enabled])?;
        Ok(())
    }

    pub fn set_routine_last_run(&self, id: &str, ts: i64) -> anyhow::Result<()> {
        self.conn.execute("UPDATE routines SET last_run_at = ?2 WHERE id = ?1", params![id, ts])?;
        Ok(())
    }

    pub fn set_routine_standing(&self, id: &str, workspace_id: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE routines SET standing_workspace_id = ?2 WHERE id = ?1", params![id, workspace_id])?;
        Ok(())
    }

    pub fn insert_run(&self, r: &RoutineRun) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO routine_runs (id, routine_id, workspace_id, started_at, finished_at, status, summary) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![r.id, r.routine_id, r.workspace_id, r.started_at, r.finished_at, r.status, r.summary],
        )?;
        Ok(())
    }

    pub fn set_run_workspace(&self, run_id: &str, workspace_id: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE routine_runs SET workspace_id = ?2 WHERE id = ?1", params![run_id, workspace_id])?;
        Ok(())
    }

    pub fn finish_run(&self, run_id: &str, status: &str, summary: Option<&str>, at: i64) -> anyhow::Result<()> {
        self.conn.execute(
            "UPDATE routine_runs SET status = ?2, summary = ?3, finished_at = ?4 WHERE id = ?1",
            params![run_id, status, summary, at],
        )?;
        Ok(())
    }

    pub fn set_run_summary(&self, run_id: &str, summary: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE routine_runs SET summary = ?2 WHERE id = ?1", params![run_id, summary])?;
        Ok(())
    }

    /// Changes the status only if it is currently `from`; true when a row changed.
    pub fn set_run_status_if(&self, run_id: &str, from: &str, to: &str) -> anyhow::Result<bool> {
        Ok(self.conn.execute("UPDATE routine_runs SET status = ?3 WHERE id = ?1 AND status = ?2", params![run_id, from, to])? > 0)
    }

    /// Newest first.
    pub fn routine_runs(&self, routine_id: &str, limit: u32) -> anyhow::Result<Vec<RoutineRun>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, routine_id, workspace_id, started_at, finished_at, status, summary FROM routine_runs
             WHERE routine_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![routine_id, limit], run_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn running_run_for_workspace(&self, workspace_id: &str) -> anyhow::Result<Option<RoutineRun>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, routine_id, workspace_id, started_at, finished_at, status, summary FROM routine_runs
                 WHERE workspace_id = ?1 AND status = 'running' ORDER BY started_at DESC LIMIT 1",
                [workspace_id],
                run_from_row,
            )
            .optional()?)
    }

    pub fn running_runs_count(&self) -> anyhow::Result<usize> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM routine_runs WHERE status = 'running'", [], |r| r.get::<_, i64>(0))? as usize)
    }

    pub fn routine_has_running_run(&self, routine_id: &str) -> anyhow::Result<bool> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM routine_runs WHERE routine_id = ?1 AND status = 'running'",
            [routine_id],
            |r| r.get::<_, i64>(0),
        )? > 0)
    }

    /// Marks leftover `running` runs (from a previous process) as failed; returns how many.
    pub fn fail_stale_runs(&self, at: i64, why: &str) -> anyhow::Result<usize> {
        Ok(self.conn.execute(
            "UPDATE routine_runs SET status = 'error', summary = ?2, finished_at = ?1 WHERE status = 'running'",
            params![at, why],
        )?)
    }

    pub fn archive_workspace(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE workspaces SET archived = 1, updated_at = ?2 WHERE id = ?1 AND archived = 0", params![id, now()])?;
        Ok(())
    }

    /// Removes a repo and everything that points at it or at its workspaces (archived
    /// ones included) in one transaction. Child tables are found by their `workspace_id` / `repo_id`
    /// columns so tables added later are covered. Returns the deleted workspace ids.
    pub fn delete_repo_cascade(&self, repo_id: &str) -> anyhow::Result<Vec<String>> {
        let tx = self.conn.unchecked_transaction()?;
        let ws_ids: Vec<String> = {
            let mut stmt = tx.prepare("SELECT id FROM workspaces WHERE repo_id = ?1")?;
            let rows = stmt.query_map([repo_id], |r| r.get(0))?;
            rows.collect::<Result<_, _>>()?
        };
        let tables: Vec<String> = {
            let mut stmt = tx.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('repos', 'workspaces')")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<Result<_, _>>()?
        };
        for id in &ws_ids {
            tx.execute("DELETE FROM settings WHERE key IN ('postmortem:' || ?1, 'insights_pr:' || ?1, 'rewind_note:' || ?1)", [id])?;
        }
        tx.execute("DELETE FROM routine_runs WHERE routine_id IN (SELECT id FROM routines WHERE repo_id = ?1)", [repo_id])?;
        tx.execute("DELETE FROM orchestration_parts WHERE orchestration_id IN (SELECT id FROM orchestrations WHERE repo_id = ?1)", [repo_id])?;
        for table in &tables {
            let cols: Vec<String> = {
                let mut stmt = tx.prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                rows.collect::<Result<_, _>>()?
            };
            if cols.iter().any(|c| c == "workspace_id") {
                for id in &ws_ids {
                    tx.execute(&format!("DELETE FROM \"{table}\" WHERE workspace_id = ?1"), [id])?;
                }
            }
        }
        for table in &tables {
            let has_repo = {
                let mut stmt = tx.prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<Result<Vec<_>, _>>()?.iter().any(|c| c == "repo_id")
            };
            if has_repo {
                tx.execute(&format!("DELETE FROM \"{table}\" WHERE repo_id = ?1"), [repo_id])?;
            }
        }
        tx.execute("DELETE FROM workspaces WHERE repo_id = ?1", [repo_id])?;
        tx.execute("DELETE FROM repos WHERE id = ?1", [repo_id])?;
        self.drop_empty_tasks()?;
        tx.commit()?;
        Ok(ws_ids)
    }

    pub fn append_event(&self, workspace_id: &str, ev: &AgentEvent) -> anyhow::Result<StoredEvent> {
        let ts = now();
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO events (workspace_id, ts, payload) VALUES (?1, ?2, ?3)",
            params![workspace_id, ts, serde_json::to_string(ev)?],
        )?;
        let seq = self.conn.last_insert_rowid();
        self.index_transcript(seq, workspace_id, ev)?;
        tx.commit()?;
        Ok(StoredEvent { seq, ts, event: ev.clone(), commit_sha: None })
    }

    pub fn set_turn_commit(&self, workspace_id: &str, seq: i64, sha: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE events SET commit_sha = ?3 WHERE workspace_id = ?1 AND seq = ?2 AND rewound = 0", params![workspace_id, seq, sha])?;
        Ok(())
    }

    /// Keep the audit history and the next-session context in one SQLite transaction.
    pub fn rewind_events(&self, workspace_id: &str, seq: i64, note: &str) -> anyhow::Result<Workspace> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("UPDATE events SET rewound = 1 WHERE workspace_id = ?1 AND seq > ?2", params![workspace_id, seq])?;
        tx.execute("UPDATE workspaces SET agent_session_id = NULL, status = 'idle', seen_seq = MIN(seen_seq, ?2), dismissed_seq = MIN(dismissed_seq, ?2), checks_failed = 0, checks_command = NULL, checks_output = NULL, sync_conflicts = NULL, updated_at = ?3 WHERE id = ?1", params![workspace_id, seq, now()])?;
        tx.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", params![format!("rewind_note:{workspace_id}"), note])?;
        tx.commit()?;
        self.workspace(workspace_id)
    }

    /// Last plan in the current turn, retained after completion until the next turn/session.
    pub fn latest_plan(&self, workspace_id: &str) -> anyhow::Result<Option<AgentEvent>> {
        let mut stmt = self.conn.prepare(
            "SELECT payload FROM events WHERE workspace_id = ?1 AND rewound = 0 ORDER BY seq DESC",
        )?;
        let rows = stmt.query_map([workspace_id], |r| r.get::<_, String>(0))?;
        for row in rows {
            match serde_json::from_str::<AgentEvent>(&row?) {
                Ok(event @ AgentEvent::Plan { .. }) => return Ok(Some(event)),
                Ok(AgentEvent::SessionReset | AgentEvent::TurnStarted) => return Ok(None),
                _ => {}
            }
        }
        Ok(None)
    }

    /// What the user typed themselves in this project's chats, newest first, without repeats.
    pub fn recent_prompts(&self, repo_id: &str, limit: usize) -> anyhow::Result<Vec<String>> {
        self.recent_prompts_within(repo_id, limit, PROMPT_SCAN_EVENTS)
    }

    /// Only the newest `window` events are read, so a large history stays quick.
    fn recent_prompts_within(&self, repo_id: &str, limit: usize, window: i64) -> anyhow::Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT e.payload FROM events e JOIN workspaces w ON w.id = e.workspace_id \
             WHERE e.seq > (SELECT IFNULL(MAX(seq), 0) FROM events) - ?2 \
             AND w.repo_id = ?1 AND e.rewound = 0 AND e.payload LIKE '{\"type\":\"userMessage\"%' ORDER BY e.seq DESC LIMIT 1000",
        )?;
        let mut rows = stmt.query(rusqlite::params![repo_id, window])?;
        let mut out: Vec<String> = Vec::new();
        while let Some(row) = rows.next()? {
            let payload: String = row.get(0)?;
            // Messages sent by Orbit, Slack or a skill carry a mark; only plain ones are the user's words.
            if let Ok(AgentEvent::UserMessage { text, origin: None, skill: None, .. }) = serde_json::from_str(&payload) {
                let text = text.trim();
                if !text.is_empty() && text.chars().count() <= 4000 && !out.iter().any(|t| t == text) {
                    out.push(text.to_string());
                    if out.len() == limit { break; }
                }
            }
        }
        Ok(out)
    }

    pub fn events(&self, workspace_id: &str) -> anyhow::Result<Vec<StoredEvent>> {
        let mut stmt = self
            .conn
            .prepare("SELECT seq, ts, payload, commit_sha FROM events WHERE workspace_id = ?1 AND rewound = 0 ORDER BY seq")?;
        let rows = stmt.query_map([workspace_id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (seq, ts, payload, commit_sha) = row?;
            // Skip rows from older event schemas rather than failing the whole transcript.
            if let Ok(event) = serde_json::from_str(&payload) {
                out.push(StoredEvent { seq, ts, event, commit_sha });
            }
        }
        Ok(out)
    }
}

const APPROVAL_COLS: &str = "id, workspace_id, agent, kind, summary, detail, rule, status, note, created_at, decided_at";

fn approval_from_row(r: &Row<'_>) -> rusqlite::Result<crate::approvals::Approval> {
    let detail: String = r.get("detail")?;
    Ok(crate::approvals::Approval {
        id: r.get("id")?,
        workspace_id: r.get("workspace_id")?,
        agent: r.get("agent")?,
        kind: r.get("kind")?,
        summary: r.get("summary")?,
        detail: serde_json::from_str(&detail).unwrap_or_default(),
        rule: r.get("rule")?,
        status: r.get("status")?,
        note: r.get("note")?,
        created_at: r.get("created_at")?,
        decided_at: r.get("decided_at")?,
    })
}

/// Held agent actions (approvals.rs).
impl Db {
    pub fn insert_approval(&self, a: &crate::approvals::Approval) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO approvals (id, workspace_id, agent, kind, summary, detail, rule, status, note, created_at, decided_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![a.id, a.workspace_id, a.agent, a.kind, a.summary, a.detail.to_string(), a.rule, a.status, a.note, a.created_at, a.decided_at],
        )?;
        Ok(())
    }

    pub fn approval(&self, id: &str) -> anyhow::Result<crate::approvals::Approval> {
        self.conn
            .query_row(&format!("SELECT {APPROVAL_COLS} FROM approvals WHERE id = ?1"), [id], approval_from_row)
            .with_context(|| format!("approval {id} not found"))
    }

    pub fn pending_approvals(&self) -> anyhow::Result<Vec<crate::approvals::Approval>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {APPROVAL_COLS} FROM approvals WHERE status = 'pending' ORDER BY created_at, id"))?;
        let rows = stmt.query_map([], approval_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every held or refused call of a chat, oldest first.
    pub fn approvals_for(&self, workspace_id: &str) -> anyhow::Result<Vec<crate::approvals::Approval>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {APPROVAL_COLS} FROM approvals WHERE workspace_id = ?1 ORDER BY created_at, id"))?;
        let rows = stmt.query_map([workspace_id], approval_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Records the outcome of a still-pending approval; an already decided one is left alone.
    pub fn decide_approval(&self, id: &str, status: &str, note: Option<&str>) -> anyhow::Result<()> {
        self.conn.execute(
            "UPDATE approvals SET status = ?2, note = ?3, decided_at = ?4 WHERE id = ?1 AND status = 'pending'",
            params![id, status, note, now()],
        )?;
        Ok(())
    }

    pub fn expire_pending_approvals(&self) -> anyhow::Result<()> {
        self.conn.execute("UPDATE approvals SET status = 'expired', decided_at = ?1 WHERE status = 'pending'", [now()])?;
        Ok(())
    }
}

impl Db {
    pub fn insert_attempt_group(&self, g: &crate::attempts::AttemptGroup, count: usize) -> anyhow::Result<()> {
        self.conn.execute("INSERT INTO attempt_groups (id, prompt, repo_id, created_at, status, expected_count) VALUES (?1, ?2, ?3, ?4, 'running', ?5)", params![g.id, g.prompt, g.repo_id, g.created_at, count as i64])?;
        Ok(())
    }

    pub fn running_attempt_groups(&self) -> anyhow::Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT id FROM attempt_groups WHERE status = 'running'")?;
        let ids = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(ids)
    }

    pub fn insert_attempt(&self, group: &str, workspace: &str) -> anyhow::Result<()> {
        self.conn.execute("INSERT INTO attempt_entries (workspace_id, group_id) VALUES (?1, ?2)", params![workspace, group])?;
        Ok(())
    }

    pub fn attempt_group(&self, id: &str) -> anyhow::Result<crate::attempts::AttemptGroup> {
        use crate::attempts::{Attempt, AttemptGroup};
        let mut group = self.conn.query_row("SELECT id, prompt, repo_id, created_at, status, winner_workspace_id FROM attempt_groups WHERE id = ?1", [id], |r| {
            Ok(AttemptGroup { id: r.get(0)?, prompt: r.get(1)?, repo_id: r.get(2)?, created_at: r.get(3)?, status: r.get(4)?, winner_workspace_id: r.get(5)?, workspace_ids: vec![], attempts: vec![] })
        })?;
        let mut stmt = self.conn.prepare("SELECT workspace_id, finished, duration_ms, cost_usd, summary FROM attempt_entries WHERE group_id = ?1 ORDER BY rowid")?;
        let rows = stmt.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, Option<i64>>(2)?.map(|n| n.max(0) as u64), r.get::<_, Option<f64>>(3)?, r.get::<_, Option<String>>(4)?)))?;
        for row in rows {
            let (workspace_id, finished, duration_ms, cost_usd, summary) = row?;
            group.workspace_ids.push(workspace_id.clone());
            group.attempts.push(Attempt { workspace_id, finished, duration_ms, cost_usd, summary: summary.map(|s| serde_json::from_str(&s)).transpose()? });
        }
        Ok(group)
    }

    /// Records only the initial turn; later messages cannot trigger another evaluation.
    pub fn finish_attempt(&self, workspace: &str, duration: Option<u64>, cost: Option<f64>) -> anyhow::Result<Option<String>> {
        let changed = self.conn.execute("UPDATE attempt_entries SET finished = 1, duration_ms = ?2, cost_usd = ?3 WHERE workspace_id = ?1 AND finished = 0 AND group_id IN (SELECT id FROM attempt_groups WHERE status = 'running')", params![workspace, duration.map(|n| n.min(i64::MAX as u64) as i64), cost])?;
        if changed == 0 { return Ok(None); }
        Ok(Some(self.conn.query_row("SELECT group_id FROM attempt_entries WHERE workspace_id = ?1", [workspace], |r| r.get(0))?))
    }

    pub fn claim_attempt_checks(&self, group: &str) -> anyhow::Result<bool> {
        Ok(self.conn.execute("UPDATE attempt_groups SET evaluating = 1 WHERE id = ?1 AND status = 'running' AND evaluating = 0 AND expected_count = (SELECT COUNT(*) FROM attempt_entries WHERE group_id = ?1 AND finished = 1)", [group])? == 1)
    }

    pub fn store_attempt_summary(&self, group: &str, workspace: &str, summary: &crate::attempts::AttemptSummary) -> anyhow::Result<()> {
        self.conn.execute("UPDATE attempt_entries SET summary = ?3 WHERE workspace_id = ?2 AND group_id = ?1 AND EXISTS (SELECT 1 FROM attempt_groups WHERE id = ?1 AND status = 'running')", params![group, workspace, serde_json::to_string(summary)?])?;
        Ok(())
    }

    pub fn close_attempt_group(&self, group: &str, winner: Option<&str>) -> anyhow::Result<()> {
        self.conn.execute("UPDATE attempt_groups SET status = ?2, winner_workspace_id = ?3 WHERE id = ?1 AND status = 'running'", params![group, if winner.is_some() { "picked" } else { "cancelled" }, winner])?;
        Ok(())
    }
}

// Orchestration definitions and live state are saved atomically, including plan edits/removals.
impl Db {
    pub fn save_orchestration(&self, o: &crate::orchestrator::OrchestrationView) -> anyhow::Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("INSERT INTO orchestrations (id,repo_id,lead_workspace_id,prompt,summary,status,created_at,updated_at,error) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,status=excluded.status,updated_at=excluded.updated_at,error=excluded.error",
            params![o.id,o.repo_id,o.lead_workspace_id,o.prompt,o.summary,o.status,o.created_at,o.updated_at,o.error])?;
        tx.execute("DELETE FROM orchestration_parts WHERE orchestration_id=?1", [&o.id])?;
        for p in &o.parts {
            tx.execute("INSERT INTO orchestration_parts (id,orchestration_id,idx,title,brief,agent,model,depends_on,files,checks,workspace_id,status,reason,merged_sha,attempts,created_at,updated_at,base_sha,reviewer_workspace_id,review_verdict,review_findings,review_rounds) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)", params![p.id,o.id,p.idx as i64,p.title,p.brief,p.agent,p.model,serde_json::to_string(&p.depends_on)?,serde_json::to_string(&p.files)?,serde_json::to_string(&p.checks)?,p.workspace_id,p.status,p.reason,p.merged_sha,p.attempts,p.created_at,p.updated_at,p.base_sha,p.reviewer_workspace_id,p.review_verdict,serde_json::to_string(&p.review_findings)?,p.review_rounds])?;
        }
        // The parts and their reviewers are the lead's task.
        tx.execute("UPDATE workspaces SET task_id = (SELECT COALESCE(task_id, id) FROM workspaces WHERE id = ?2)
            WHERE id IN (SELECT workspace_id FROM orchestration_parts WHERE orchestration_id = ?1 UNION SELECT reviewer_workspace_id FROM orchestration_parts WHERE orchestration_id = ?1)
            AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?2)", params![o.id, o.lead_workspace_id])?;
        tx.commit()?;
        Ok(())
    }
    pub fn orchestration(&self, id: &str) -> anyhow::Result<Option<crate::orchestrator::OrchestrationView>> {
        use crate::orchestrator::{OrchestrationView, Part};
        let o = self.conn.query_row("SELECT id,repo_id,lead_workspace_id,prompt,summary,status,created_at,updated_at,error FROM orchestrations WHERE id=?1", [id], |r| Ok(OrchestrationView { id:r.get(0)?,repo_id:r.get(1)?,lead_workspace_id:r.get(2)?,prompt:r.get(3)?,summary:r.get(4)?,status:r.get(5)?,created_at:r.get(6)?,updated_at:r.get(7)?,error:r.get(8)?,parts:vec![],overlaps:vec![] })).optional()?;
        let Some(mut o) = o else { return Ok(None) };
        let mut stmt = self.conn.prepare("SELECT id,idx,title,brief,agent,model,depends_on,files,checks,workspace_id,status,reason,merged_sha,attempts,created_at,updated_at,base_sha,reviewer_workspace_id,review_verdict,review_findings,review_rounds FROM orchestration_parts WHERE orchestration_id=?1 ORDER BY idx")?;
        let rows = stmt.query_map([id], |r| Ok(Part { id:r.get(0)?,idx:r.get::<_,u32>(1)? as usize,title:r.get(2)?,brief:r.get(3)?,agent:r.get(4)?,model:r.get(5)?,depends_on:json_column(r,6)?,files:json_column(r,7)?,checks:json_column(r,8)?,workspace_id:r.get(9)?,status:r.get(10)?,reason:r.get(11)?,merged_sha:r.get(12)?,attempts:r.get(13)?,created_at:r.get(14)?,updated_at:r.get(15)?,base_sha:r.get(16)?,reviewer_workspace_id:r.get(17)?,review_verdict:r.get(18)?,review_findings:json_column(r,19)?,review_rounds:r.get(20)? }))?;
        o.parts = rows.collect::<Result<_,_>>()?;
        o.overlaps = crate::orchestrator::overlaps(&o.parts);
        Ok(Some(o))
    }
    pub fn orchestrations(&self, repo: Option<&str>) -> anyhow::Result<Vec<crate::orchestrator::OrchestrationView>> {
        let mut stmt = self.conn.prepare("SELECT id FROM orchestrations WHERE (?1 IS NULL OR repo_id=?1) ORDER BY created_at DESC,rowid DESC")?;
        let ids = stmt.query_map([repo], |r| r.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()?;
        ids.iter().filter_map(|id| self.orchestration(id).transpose()).collect()
    }
    pub fn orchestration_for_workspace(&self, workspace: &str) -> anyhow::Result<Option<crate::orchestrator::OrchestrationView>> {
        let id = self.conn.query_row("SELECT id FROM orchestrations WHERE lead_workspace_id=?1 OR id IN (SELECT orchestration_id FROM orchestration_parts WHERE workspace_id=?1 OR reviewer_workspace_id=?1) ORDER BY created_at DESC LIMIT 1", [workspace], |r| r.get::<_,String>(0)).optional()?;
        match id { Some(id) => self.orchestration(&id), None => Ok(None) }
    }
}
const TEMPLATE_COLS: &str = "id, name, body, agent, model, profile, run_as_goal, goal_checks, created_at, updated_at";
const BACKLOG_COLS: &str = "id, repo_id, text, template_id, vals, agent, model, run_as_goal, priority, status, workspace_id, created_at, started_at";

fn template_from_row(r: &Row<'_>) -> rusqlite::Result<crate::backlog::Template> {
    Ok(crate::backlog::Template {
        id: r.get(0)?,
        name: r.get(1)?,
        body: r.get(2)?,
        agent: r.get(3)?,
        model: r.get(4)?,
        profile: r.get(5)?,
        run_as_goal: r.get::<_, i64>(6)? != 0,
        goal_checks: json_column(r, 7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn backlog_from_row(r: &Row<'_>) -> rusqlite::Result<crate::backlog::BacklogItem> {
    Ok(crate::backlog::BacklogItem {
        id: r.get(0)?,
        repo_id: r.get(1)?,
        text: r.get(2)?,
        template_id: r.get(3)?,
        values: json_column(r, 4)?,
        agent: r.get(5)?,
        model: r.get(6)?,
        run_as_goal: r.get::<_, i64>(7)? != 0,
        priority: r.get(8)?,
        status: r.get(9)?,
        workspace_id: r.get(10)?,
        created_at: r.get(11)?,
        started_at: r.get(12)?,
    })
}

/// Task templates and the backlog (backlog.rs).
impl Db {
    pub fn templates(&self) -> anyhow::Result<Vec<crate::backlog::Template>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {TEMPLATE_COLS} FROM templates ORDER BY created_at, id"))?;
        let rows = stmt.query_map([], template_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn template(&self, id: &str) -> anyhow::Result<crate::backlog::Template> {
        self.conn
            .query_row(&format!("SELECT {TEMPLATE_COLS} FROM templates WHERE id = ?1"), [id], template_from_row)
            .with_context(|| format!("template {id} not found"))
    }

    pub fn save_template(&self, t: &crate::backlog::Template) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO templates (id, name, body, agent, model, profile, run_as_goal, goal_checks, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, body=excluded.body, agent=excluded.agent, model=excluded.model,
               profile=excluded.profile, run_as_goal=excluded.run_as_goal, goal_checks=excluded.goal_checks, updated_at=excluded.updated_at",
            params![t.id, t.name, t.body, t.agent, t.model, t.profile, t.run_as_goal as i64, serde_json::to_string(&t.goal_checks)?, t.created_at, t.updated_at],
        )?;
        Ok(())
    }

    pub fn delete_template(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM templates WHERE id = ?1", [id])?;
        Ok(())
    }

    /// All items, or one repo's, in queue order (priority, then oldest).
    pub fn backlog(&self, repo: Option<&str>) -> anyhow::Result<Vec<crate::backlog::BacklogItem>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {BACKLOG_COLS} FROM backlog WHERE (?1 IS NULL OR repo_id = ?1) ORDER BY priority, created_at, id"))?;
        let rows = stmt.query_map([repo], backlog_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn backlog_item(&self, id: &str) -> anyhow::Result<crate::backlog::BacklogItem> {
        self.conn
            .query_row(&format!("SELECT {BACKLOG_COLS} FROM backlog WHERE id = ?1"), [id], backlog_from_row)
            .with_context(|| format!("backlog item {id} not found"))
    }

    pub fn backlog_queued(&self) -> anyhow::Result<Vec<crate::backlog::BacklogItem>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {BACKLOG_COLS} FROM backlog WHERE status = 'queued' ORDER BY priority, created_at, id"))?;
        let rows = stmt.query_map([], backlog_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn backlog_started(&self) -> anyhow::Result<Vec<crate::backlog::BacklogItem>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {BACKLOG_COLS} FROM backlog WHERE status = 'started' ORDER BY started_at"))?;
        let rows = stmt.query_map([], backlog_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn insert_backlog(&self, i: &crate::backlog::BacklogItem) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO backlog (id, repo_id, text, template_id, vals, agent, model, run_as_goal, priority, status, workspace_id, created_at, started_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![i.id, i.repo_id, i.text, i.template_id, serde_json::to_string(&i.values)?, i.agent, i.model, i.run_as_goal as i64, i.priority, i.status, i.workspace_id, i.created_at, i.started_at],
        )?;
        Ok(())
    }

    pub fn edit_backlog(&self, id: &str, text: &str, agent: Option<&str>, model: Option<&str>, run_as_goal: bool) -> anyhow::Result<()> {
        self.conn.execute(
            "UPDATE backlog SET text = ?2, agent = ?3, model = ?4, run_as_goal = ?5 WHERE id = ?1 AND status = 'queued'",
            params![id, text, agent, model, run_as_goal as i64],
        )?;
        Ok(())
    }

    pub fn set_backlog_priority(&self, id: &str, priority: i64) -> anyhow::Result<()> {
        self.conn.execute("UPDATE backlog SET priority = ?2 WHERE id = ?1", params![id, priority])?;
        Ok(())
    }

    pub fn set_backlog_status(&self, id: &str, status: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE backlog SET status = ?2 WHERE id = ?1", params![id, status])?;
        Ok(())
    }

    /// queued -> started in one statement, so a click and a tick can never both start the same item.
    pub fn claim_backlog(&self, id: &str, ts: i64) -> anyhow::Result<bool> {
        Ok(self.conn.execute("UPDATE backlog SET status = 'started', started_at = ?2 WHERE id = ?1 AND status = 'queued'", params![id, ts])? == 1)
    }

    pub fn unclaim_backlog(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE backlog SET status = 'queued', started_at = NULL, workspace_id = NULL WHERE id = ?1 AND status = 'started'", [id])?;
        Ok(())
    }

    pub fn link_backlog_workspace(&self, id: &str, workspace: &str) -> anyhow::Result<()> {
        self.conn.execute("UPDATE backlog SET workspace_id = ?2 WHERE id = ?1", params![id, workspace])?;
        Ok(())
    }

    /// How busy the fleet is, not counting the workspaces of started backlog items (those are counted apart).
    pub fn fleet_busy(&self) -> anyhow::Result<crate::backlog::Busy> {
        const OWN: &str = "SELECT workspace_id FROM backlog WHERE status = 'started' AND workspace_id IS NOT NULL";
        let count = |sql: &str| -> anyhow::Result<usize> { Ok(self.conn.query_row(sql, [], |r| r.get::<_, i64>(0))? as usize) };
        Ok(crate::backlog::Busy {
            running_other: count(&format!("SELECT COUNT(*) FROM workspaces WHERE status = 'running' AND archived = 0 AND id NOT IN ({OWN})"))?,
            goals: count(&format!("SELECT COUNT(*) FROM goals WHERE status = 'running' AND workspace_id NOT IN ({OWN})"))?,
            orchestrations: count("SELECT COUNT(*) FROM orchestrations WHERE status IN ('planning', 'running', 'merging')")?,
            backlog: count(&format!(
                "SELECT COUNT(*) FROM workspaces WHERE archived = 0 AND id IN ({OWN}) AND (status = 'running' OR id IN (SELECT workspace_id FROM goals WHERE status = 'running'))"
            ))?,
        })
    }

    /// When you last wrote to an agent, ignoring backlog and routine workspaces (their messages are Orbit's, not yours).
    pub fn last_user_message(&self) -> anyhow::Result<Option<i64>> {
        Ok(self.conn.query_row(
            "SELECT MAX(e.ts) FROM events e JOIN workspaces w ON w.id = e.workspace_id
             WHERE e.payload LIKE '{\"type\":\"userMessage\"%' AND e.rewound = 0 AND w.routine_id IS NULL
               AND e.workspace_id NOT IN (SELECT workspace_id FROM backlog WHERE workspace_id IS NOT NULL)",
            [],
            |r| r.get::<_, Option<i64>>(0),
        )?)
    }
}

fn json_column<T: serde::de::DeserializeOwned>(r: &Row<'_>, i: usize) -> rusqlite::Result<T> {
    let text: String = r.get(i)?;
    serde_json::from_str(&text).map_err(|e| rusqlite::Error::FromSqlConversionFailure(i, rusqlite::types::Type::Text, Box::new(e)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrading_switches_off_routines_a_teammate_owned() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "ALTER TABLE routines ADD COLUMN teammate TEXT;
             INSERT INTO repos (id, name, path, base_branch, created_at) VALUES ('r', 'repo', '/x', 'main', 0);
             INSERT INTO routines (id, repo_id, name, schedule, action, agent, mode, enabled, created_at, next_run_at, teammate) VALUES
               ('owned', 'r', 'a', '{}', '{}', 'claude', 'fresh', 1, 0, 5, 'reviewer'), ('plain', 'r', 'b', '{}', '{}', 'claude', 'fresh', 1, 0, 5, NULL);",
        )
        .unwrap();
        migrate(&conn).unwrap();
        let row = |id: &str| conn.query_row("SELECT enabled, next_run_at FROM routines WHERE id = ?1", [id], |r| Ok((r.get::<_, bool>(0)?, r.get::<_, Option<i64>>(1)?))).unwrap();
        assert_eq!(row("owned"), (false, None));
        assert_eq!(row("plain"), (true, Some(5)));
        // Switching it back on sticks: a second launch leaves it alone.
        conn.execute("UPDATE routines SET enabled = 1 WHERE id = 'owned'", []).unwrap();
        migrate(&conn).unwrap();
        assert!(row("owned").0);
    }

    #[test]
    fn recent_prompts_are_the_users_own_words_in_this_project() {
        let db = Db::memory();
        for id in ["r", "other"] {
            db.insert_repo(&Repo { id: id.into(), name: id.into(), path: format!("/{id}"), base_branch: "main".into(), trusted: true }).unwrap();
            db.insert_workspace(&Workspace { id: format!("w-{id}"), repo_id: id.into(), ..Default::default() }).unwrap();
        }
        let said = |ws: &str, text: &str, origin: Option<&str>, skill: Option<&str>| {
            let ev = AgentEvent::UserMessage { text: text.into(), origin: origin.map(Into::into), skill: skill.map(Into::into), images: vec![], files: vec![] };
            db.append_event(ws, &ev).unwrap();
        };
        said("w-r", "first", None, None);
        said("w-r", "from slack", Some("slack"), None);
        said("w-r", "args", None, Some("shipkit:ship"));
        said("w-r", "second", None, None);
        said("w-r", " first ", None, None);
        said("w-other", "elsewhere", None, None);
        assert_eq!(db.recent_prompts("r", 10).unwrap(), ["first", "second"]);
        assert_eq!(db.recent_prompts("r", 1).unwrap(), ["first"]);
        // Messages older than the scanned window are left out.
        assert!(db.recent_prompts_within("r", 10, 0).unwrap().is_empty());
    }

    #[test]
    fn targets_round_trip_and_workspaces_remember_theirs() {
        let db = Db::memory();
        let t = crate::targets::Target { id: "t1".into(), kind: "ssh".into(), name: "devbox".into(), ssh_host: Some("me@devbox".into()), ssh_port: Some(2222), docker_image: None, remote_root: "~/orbit".into(), created_at: 5 };
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true }).unwrap();
        db.save_target(&t).unwrap();
        db.save_target(&crate::targets::Target { name: "renamed".into(), ..t.clone() }).unwrap();
        assert_eq!(db.targets().unwrap(), vec![crate::targets::Target { name: "renamed".into(), ..t.clone() }]);
        db.insert_workspace(&Workspace { id: "w".into(), repo_id: "r".into(), target_id: Some("t1".into()), ..Default::default() }).unwrap();
        db.insert_workspace(&Workspace { id: "local".into(), repo_id: "r".into(), ..Default::default() }).unwrap();
        assert_eq!(db.workspace("w").unwrap().target_id.as_deref(), Some("t1"));
        assert_eq!(db.workspace("local").unwrap().target_id, None);
        assert_eq!(db.target_workspace_count("t1").unwrap(), 1);
        db.delete_target("t1").unwrap();
        assert!(db.target("t1").is_err());
    }

    #[test]
    fn memory_proposals_insert_list_and_decide() {
        let db = Db::memory();
        let mut p = crate::memory::MemoryProposal { id: "one".into(), scope: "repo".into(), repo_id: Some("r1".into()), workspace_id: Some("w1".into()), text: "Run guards".into(), reason: "trap".into(), status: "pending".into(), created_at: 1, decided_at: None };
        db.memory_insert(&p).unwrap();
        p.id = "two".into(); p.scope = "user".into(); p.repo_id = None;
        db.memory_insert(&p).unwrap();
        assert_eq!(db.memory_pending(None).unwrap().len(), 2);
        assert_eq!(db.memory_pending(Some("r2")).unwrap().len(), 1);
        assert_eq!(db.memory_pending(Some("r1")).unwrap().len(), 2);
        db.memory_decide("one", "accepted", Some("Run check:guards")).unwrap();
        let accepted = db.memory_proposal("one").unwrap();
        assert_eq!(accepted.status, "accepted");
        assert_eq!(accepted.text, "Run check:guards");
        assert!(accepted.decided_at.is_some());
        assert!(db.memory_decide("one", "rejected", None).is_err());
        db.memory_decide("two", "rejected", None).unwrap();
        assert!(db.memory_pending(None).unwrap().is_empty());
        assert!(db.memory_decide("missing", "accepted", None).is_err());
    }


    #[test]
    fn test_first_goal_migration_and_round_trip() {
        let conn = Connection::open_in_memory().unwrap();
        // SCHEMA is the original goals table; all test-first fields are migrations.
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute("INSERT INTO repos VALUES ('r', 'repo', '/repo', 'main', 0)", []).unwrap();
        conn.execute("INSERT INTO workspaces (id, repo_id, name, branch, path, agent, created_at, updated_at) VALUES ('w', 'r', 'task', 'b', '/w', 'claude', 0, 0)", []).unwrap();
        conn.execute("INSERT INTO goals (id,workspace_id,objective,status,started_at,updated_at) VALUES ('g','w','sum adds','paused',1,1)", []).unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let transcript_fts = crate::transcript_search::initialize(&conn).unwrap();
        let db = Db { conn, transcript_fts };
        let mut g = db.goal("g").unwrap().unwrap();
        assert!(!g.test_first);
        assert_eq!(g.phase, "implement");
        assert_eq!(g.start_sha, None);
        assert_eq!(g.red_sha, None);
        assert_eq!(g.red_tail, None);
        assert!(g.red_files.is_empty());
        assert!(!g.test_warning_sent);
        g.test_first = true;
        g.phase = "test".into();
        g.start_sha = Some("start".into());
        db.save_goal(&g).unwrap();
        assert_eq!(db.goal("g").unwrap(), Some(g.clone()));
        g.phase = "implement".into();
        g.red_sha = Some("red".into());
        g.red_tail = Some("expected 3, got 0".into());
        g.red_files = vec!["test.js".into(), "tests/sum.js".into()];
        g.test_warning_sent = true;
        db.save_goal(&g).unwrap();
        migrate(&db.conn).unwrap();
        assert_eq!(db.goal("g").unwrap(), Some(g.clone()));
        // Also cover INSERT with all of the new fields populated.
        g.id = "new".into();
        g.status = "done".into();
        db.save_goal(&g).unwrap();
        assert_eq!(db.goal("new").unwrap(), Some(g));
    }

    #[test]
    fn workspace_pack_migration_and_round_trip() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute("INSERT INTO repos VALUES ('r', 'repo', '/repo', 'main', 0)", []).unwrap();
        conn.execute("INSERT INTO workspaces (id, repo_id, name, branch, path, agent, created_at, updated_at) VALUES ('w', 'r', 'task', 'b', '/w', 'claude', 0, 0)", []).unwrap();
        migrate(&conn).unwrap();
        let transcript_fts = crate::transcript_search::initialize(&conn).unwrap();
        let db = Db { conn, transcript_fts };
        assert!(db.workspace("w").unwrap().disabled_packs.is_empty());
        db.set_agent_session("w", "conversation").unwrap();
        db.set_workspace_packs("w", &["shipkit".into(), "pack-with-different-plugin".into()]).unwrap();
        migrate(&db.conn).unwrap(); // Existing values survive subsequent startups.
        let ws = db.workspace("w").unwrap();
        assert_eq!(ws.disabled_packs, vec!["shipkit", "pack-with-different-plugin"]);
        assert_eq!(ws.agent_session_id.as_deref(), Some("conversation"));
        assert_eq!(serde_json::to_value(&ws).unwrap()["disabledPacks"], serde_json::json!(["shipkit", "pack-with-different-plugin"]));
        let copy = Workspace { id: "copy".into(), ..ws };
        db.insert_workspace(&copy).unwrap();
        assert_eq!(db.workspace("copy").unwrap().disabled_packs, copy.disabled_packs);
        assert!(db.set_workspace_packs("w", &[]).unwrap().disabled_packs.is_empty());
    }

    #[test]
    fn workspace_mcp_migration_and_round_trip() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute("INSERT INTO repos VALUES ('r', 'repo', '/repo', 'main', 0)", []).unwrap();
        conn.execute("INSERT INTO workspaces (id, repo_id, name, branch, path, agent, created_at, updated_at) VALUES ('w', 'r', 'task', 'b', '/w', 'claude', 0, 0)", []).unwrap();
        migrate(&conn).unwrap();
        let transcript_fts = crate::transcript_search::initialize(&conn).unwrap();
        let db = Db { conn, transcript_fts };
        assert!(db.workspace("w").unwrap().disabled_mcp_servers.is_empty());
        db.set_agent_session("w", "conversation").unwrap();
        db.set_workspace_mcp_servers("w", &["mcp-one".into(), "mcp-two".into()]).unwrap();
        migrate(&db.conn).unwrap(); // Existing values survive subsequent startups.
        let ws = db.workspace("w").unwrap();
        assert_eq!(ws.disabled_mcp_servers, vec!["mcp-one", "mcp-two"]);
        assert_eq!(ws.agent_session_id.as_deref(), Some("conversation"));
        assert_eq!(serde_json::to_value(&ws).unwrap()["disabledMcpServers"], serde_json::json!(["mcp-one", "mcp-two"]));
        let copy = Workspace { id: "copy".into(), ..ws };
        db.insert_workspace(&copy).unwrap();
        assert_eq!(db.workspace("copy").unwrap().disabled_mcp_servers, copy.disabled_mcp_servers);
        assert!(db.set_workspace_mcp_servers("w", &[]).unwrap().disabled_mcp_servers.is_empty());
    }

    #[test]
    fn archive_and_restore() {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true })
            .unwrap();
        let ws = Workspace {
            id: "w".into(), repo_id: "r".into(), name: "w".into(), branch: "b".into(), path: "/w".into(),
            agent: "claude".into(), model: None, status: "idle".into(), agent_session_id: None, issue_number: None,
            created_at: 0, updated_at: 0, seen_seq: 0, dismissed_seq: 0, profile: None, pinned: false, snoozed_until: 0,
            ..Default::default()
        };
        db.insert_workspace(&ws).unwrap();
        let before_archive = now();
        db.archive_workspace("w").unwrap();
        let archived_at = db.archived_workspaces().unwrap()[0].updated_at;
        assert!(archived_at >= before_archive && archived_at <= now());
        assert!(db.workspaces().unwrap().is_empty());
        assert_eq!(db.archived_workspaces().unwrap().len(), 1);
        db.unarchive_workspace("w").unwrap();
        assert_eq!(db.workspaces().unwrap().len(), 1);
        assert!(db.archived_workspaces().unwrap().is_empty());
        db.set_setting("app_settings", "{}").unwrap();
        assert_eq!(db.setting("app_settings").unwrap().as_deref(), Some("{}"));
    }

    #[test]
    fn linear_columns_and_slack_threads_round_trip() {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true }).unwrap();
        db.insert_workspace(&Workspace { id: "w".into(), repo_id: "r".into(), name: "w".into(), branch: "b".into(), path: "/w".into(), agent: "claude".into(), status: "idle".into(), ..Default::default() }).unwrap();
        assert_eq!(db.workspace("w").unwrap().linear_issue, None);
        let ws = db.set_linear("w", "ENG-123", "https://linear.app/a/issue/ENG-123").unwrap();
        assert_eq!((ws.linear_issue.as_deref(), ws.linear_url.as_deref()), (Some("ENG-123"), Some("https://linear.app/a/issue/ENG-123")));
        assert_eq!(db.slack_thread("C1", "1.1").unwrap(), None);
        db.slack_thread_add("C1", "1.1", "w", "U1").unwrap();
        assert_eq!(db.slack_thread("C1", "1.1").unwrap(), Some(("w".to_string(), "U1".to_string())));
        assert_eq!(db.slack_thread_for_workspace("w").unwrap(), Some(("C1".to_string(), "1.1".to_string())));
        assert_eq!(db.slack_thread_for_workspace("nope").unwrap(), None);
    }

    #[test]
    fn latest_plan_persists_and_respects_turn_and_session_boundaries() {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true }).unwrap();
        db.insert_workspace(&Workspace {
            id: "w".into(), repo_id: "r".into(), name: "w".into(), branch: "b".into(),
            path: "/w".into(), agent: "claude".into(), status: "idle".into(), ..Default::default()
        }).unwrap();
        assert_eq!(db.latest_plan("w").unwrap(), None);
        let plan = AgentEvent::Plan {
            items: vec![crate::agent::PlanItem { text: "Run checks".into(), status: crate::agent::PlanStatus::Pending }],
            explanation: Some("Verify".into()),
        };
        db.append_event("w", &AgentEvent::TurnStarted).unwrap();
        db.append_event("w", &plan).unwrap();
        assert_eq!(db.latest_plan("w").unwrap(), Some(plan.clone()));
        assert_eq!(db.events("w").unwrap().last().unwrap().event, plan);
        assert_eq!(db.latest_plan("other-workspace").unwrap(), None);
        let cleared = AgentEvent::Plan { items: vec![], explanation: None };
        db.append_event("w", &cleared).unwrap();
        db.append_event("w", &AgentEvent::Message { text: "Done".into() }).unwrap();
        db.append_event("w", &AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: false, error: None, interrupted: false }).unwrap();
        assert_eq!(db.latest_plan("w").unwrap(), Some(cleared));
        db.append_event("w", &AgentEvent::TurnStarted).unwrap();
        assert_eq!(db.latest_plan("w").unwrap(), None);
        db.append_event("w", &plan).unwrap();
        db.append_event("w", &AgentEvent::SessionReset).unwrap();
        assert_eq!(db.latest_plan("w").unwrap(), None);
    }

    #[test]
    fn events_round_trip() {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true })
            .unwrap();
        let ws = Workspace {
            id: "w".into(),
            repo_id: "r".into(),
            name: "w".into(),
            branch: "b".into(),
            path: "/w".into(),
            agent: "claude".into(),
            model: None,
            status: "idle".into(),
            agent_session_id: None,
            issue_number: None,
            created_at: 0,
            updated_at: 0,
            seen_seq: 0,
            dismissed_seq: 0,
            profile: None,
            pinned: false, snoozed_until: 0,
            ..Default::default()
        };
        db.insert_workspace(&ws).unwrap();
        db.append_event("w", &AgentEvent::UserMessage { text: "hi".into(), skill: None, images: vec![], files: vec![], origin: None }).unwrap();
        let evs = db.events("w").unwrap();
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0].event, AgentEvent::UserMessage { text: "hi".into(), skill: None, images: vec![], files: vec![], origin: None });
        assert_eq!(db.set_status("w", "running").unwrap().status, "running");

        // Elapsed time uses the real turn boundary, not a later message.
        assert_eq!(db.summary("w").unwrap().turn_started_at, None);
        db.append_event("w", &AgentEvent::TurnStarted).unwrap();
        db.append_event("w", &AgentEvent::SessionReset).unwrap();
        assert_eq!(db.summary("w").unwrap().turn_started_at, None);
        let started = db.append_event("w", &AgentEvent::TurnStarted).unwrap();
        db.append_event("w", &AgentEvent::Message { text: "Should I add tests?".into() }).unwrap();
        assert_eq!(db.summary("w").unwrap().turn_started_at, Some(started.ts));
        let done = db
            .append_event(
                "w",
                &AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: false, error: None, interrupted: false },
            )
            .unwrap();
        let s = db.summary("w").unwrap();
        assert_eq!(s.turn_started_at, None);
        assert_eq!(s.last_seq, done.seq);
        assert_eq!(s.last_turn_seq, done.seq);
        assert_eq!(s.last_assistant_text.as_deref(), Some("Should I add tests?"));
        assert_eq!(s.last_user_text.as_deref(), Some("hi"));
        assert_eq!(db.workspace("w").unwrap().seen_seq, 0);
        assert_eq!(db.mark_seen("w").unwrap(), done.seq);
        assert_eq!(db.workspace("w").unwrap().seen_seq, done.seq);
        assert_eq!(db.dismiss("w").unwrap(), done.seq);

        // Snooze round-trips and survives other updates.
        assert_eq!(db.workspace("w").unwrap().snoozed_until, 0);
        assert_eq!(db.set_snoozed("w", 1_700_000_000_000).unwrap().snoozed_until, 1_700_000_000_000);
        assert_eq!(db.set_status("w", "done").unwrap().snoozed_until, 1_700_000_000_000);
        assert_eq!(db.set_snoozed("w", 0).unwrap().snoozed_until, 0);
    }

    #[test]
    fn usage_rows_and_session_clear() {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true })
            .unwrap();
        let mk = |id: &str| Workspace {
            id: id.into(),
            repo_id: "r".into(),
            name: id.into(),
            branch: "b".into(),
            path: "/w".into(),
            agent: "claude".into(),
            model: None,
            status: "idle".into(),
            agent_session_id: None,
            issue_number: None,
            created_at: 0,
            updated_at: 0,
            seen_seq: 0,
            dismissed_seq: 0,
            profile: None,
            pinned: false, snoozed_until: 0,
            ..Default::default()
        };
        db.insert_workspace(&mk("w")).unwrap();
        db.insert_workspace(&mk("x")).unwrap();
        let usage = AgentEvent::Usage {
            input_tokens: 1,
            output_tokens: 2,
            cache_read_tokens: 3,
            cache_write_tokens: 4,
            context_tokens: Some(5),
            context_window: Some(100),
            cost_usd: Some(0.1),
            model: None,
        };
        db.append_event("w", &AgentEvent::Message { text: "noise".into() }).unwrap();
        db.append_event("w", &usage).unwrap();
        db.append_event("w", &AgentEvent::SessionReset).unwrap();
        db.append_event("x", &usage).unwrap();
        assert_eq!(db.usage_rows(Some("w")).unwrap().len(), 2);
        assert_eq!(db.usage_rows(None).unwrap().len(), 3);
        let u = crate::usage::workspace_usage("w", &db.usage_rows(Some("w")).unwrap().iter().collect::<Vec<_>>());
        assert_eq!((u.total.turns, u.session.turns, u.context_tokens), (1, 0, None));

        db.set_agent_session("w", "s1").unwrap();
        db.clear_agent_session("w").unwrap();
        assert_eq!(db.workspace("w").unwrap().agent_session_id, None);
    }

    #[test]
    fn migrate_adds_snoozed_until_to_old_db() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        // SCHEMA has no snoozed_until, so this is the "old database" shape.
        let cols = |c: &Connection| -> Vec<String> {
            c.prepare("PRAGMA table_info(workspaces)").unwrap().query_map([], |r| r.get::<_, String>(1)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert!(!cols(&conn).contains(&"snoozed_until".to_string()));
        migrate(&conn).unwrap();
        migrate(&conn).unwrap(); // idempotent
        assert!(cols(&conn).contains(&"snoozed_until".to_string()));
    }

    #[test]
    fn attachments_and_related_defaults() {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true })
            .unwrap();
        let ws = Workspace {
            id: "w".into(),
            repo_id: "r".into(),
            name: "w".into(),
            branch: "b".into(),
            path: "/w".into(),
            agent: "claude".into(),
            model: None,
            status: "idle".into(),
            agent_session_id: None,
            issue_number: None,
            created_at: 0,
            updated_at: 0,
            seen_seq: 0,
            dismissed_seq: 0,
            profile: None,
            pinned: false, snoozed_until: 0,
            ..Default::default()
        };
        db.insert_workspace(&ws).unwrap();

        let a = db.add_attachment("w", "/code/shared-ui").unwrap();
        assert_eq!((a.name.as_str(), a.editable, a.worktree_path.as_deref()), ("shared-ui", false, None));
        // Idempotent per (workspace, path).
        assert_eq!(db.add_attachment("w", "/code/shared-ui").unwrap().id, a.id);
        assert_eq!(db.attachments("w").unwrap().len(), 1);

        let e = db.set_attachment_editable(&a.id, true, Some(("/wt/shared-ui", "me/fix-1234"))).unwrap();
        assert!(e.editable);
        assert_eq!((e.worktree_path.as_deref(), e.branch.as_deref()), (Some("/wt/shared-ui"), Some("me/fix-1234")));
        // Disabling keeps the worktree so no work is lost.
        let off = db.set_attachment_editable(&a.id, false, None).unwrap();
        assert!(!off.editable);
        assert_eq!(off.worktree_path.as_deref(), Some("/wt/shared-ui"));

        db.remove_attachment(&a.id).unwrap();
        assert!(db.attachments("w").unwrap().is_empty());

        db.set_related_default("r", "/code/api", true).unwrap();
        db.set_related_default("r", "/code/api", true).unwrap();
        assert_eq!(db.related_defaults("r").unwrap(), vec!["/code/api".to_string()]);
        db.set_related_default("r", "/code/api", false).unwrap();
        assert!(db.related_defaults("r").unwrap().is_empty());
    }

    #[test]
    fn delete_repo_cascade_removes_repo_and_its_rows_only() {
        let db = Db::memory();
        for (r, w) in [("r1", "w1"), ("r2", "w2")] {
            db.conn.execute("INSERT INTO repos (id, name, path, base_branch, created_at) VALUES (?1, ?1, ?1, 'main', 0)", [r]).unwrap();
            db.conn.execute("INSERT INTO workspaces (id, repo_id, name, branch, path, agent, created_at, updated_at) VALUES (?1, ?2, 't', 'b', '/w', 'claude', 0, 0)", [w, r]).unwrap();
            db.conn.execute("INSERT INTO events (workspace_id, ts, payload) VALUES (?1, 0, '{}')", [w]).unwrap();
            db.conn.execute("INSERT INTO attachments (id, workspace_id, path, created_at) VALUES (?1, ?1, '/a', 0)", [w]).unwrap();
            db.conn.execute("INSERT INTO routines (id, repo_id, name, schedule, action, agent, created_at) VALUES (?1, ?2, 'n', '{}', '{}', 'claude', 0)", [w, r]).unwrap();
            db.conn.execute("INSERT INTO backlog (id, repo_id, text, created_at) VALUES (?1, ?2, 't', 0)", [w, r]).unwrap();
        }
        db.conn.execute("UPDATE workspaces SET archived = 1 WHERE id = 'w1'", []).unwrap();
        let ids = db.delete_repo_cascade("r1").unwrap();
        assert_eq!(ids, vec!["w1".to_string()]);
        let count = |sql: &str| db.conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT COUNT(*) FROM repos"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM workspaces"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM events"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM attachments"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM routines"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM backlog"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM repos WHERE id = 'r2'"), 1);
    }
}
