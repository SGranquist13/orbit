//! A toolbox run: what the window sees, what Orbit keeps to resume it, and the one-owner rule.
use super::config::{HandoffAction, OnFailure, Severity, Source, Toolbox};
use super::exec::Masker;
use crate::agent::AgentKind;
use crate::db::{now, Db};
use crate::{relock, AppHandle, AppState};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, LazyLock, Mutex};
use tauri::Emitter;
use tokio::sync::{oneshot, watch};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RunState {
    Planning,
    AwaitingApproval,
    Preflight,
    Implementing,
    Testing,
    Reviewing,
    Handoff,
    Escaped,
    Stopped,
    Complete,
    Failed,
    Interrupted,
}

impl RunState {
    /// Something is meant to be working on it.
    pub fn working(self) -> bool {
        matches!(self, Self::Planning | Self::Preflight | Self::Implementing | Self::Testing | Self::Reviewing)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    pub summary: String,
    pub files_to_modify: Vec<String>,
    pub steps: Vec<String>,
    pub risks: Vec<String>,
    pub markdown: String,
}

impl Plan {
    pub fn render(&self) -> String {
        let mut out = format!("# Plan\n\n{}\n", self.summary.trim());
        for (title, items, numbered) in [("Files", &self.files_to_modify, false), ("Steps", &self.steps, true), ("Risks", &self.risks, false)] {
            if items.is_empty() {
                continue;
            }
            out.push_str(&format!("\n## {title}\n\n"));
            for (i, item) in items.iter().enumerate() {
                match numbered {
                    true => out.push_str(&format!("{}. {item}\n", i + 1)),
                    false => out.push_str(&format!("- {item}\n")),
                }
            }
        }
        out
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FindingStatus {
    Open,
    Fixed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub signature: String,
    pub lane: String,
    pub severity: Severity,
    pub file: String,
    pub line: Option<u32>,
    pub title: String,
    pub description: String,
    pub suggested_fix: Option<String>,
    pub status: FindingStatus,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LaneStatus {
    Queued,
    Running,
    Passed,
    Findings,
    Skipped,
    Failed,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Counts {
    pub critical: u32,
    pub high: u32,
    pub medium: u32,
    pub low: u32,
    pub nit: u32,
}

impl Counts {
    pub fn add(&mut self, severity: Severity) {
        *match severity {
            Severity::Critical => &mut self.critical,
            Severity::High => &mut self.high,
            Severity::Medium => &mut self.medium,
            Severity::Low => &mut self.low,
            Severity::Nit => &mut self.nit,
        } += 1;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LaneRun {
    pub id: String,
    pub status: LaneStatus,
    pub summary: Option<String>,
    pub counts: Counts,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TestResult {
    pub ok: bool,
    pub command: String,
    pub tail: String,
}

/// The parts of a run that use tokens.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Spend {
    Planning,
    /// Implementing and fix passes.
    Writing,
    Reviewing,
    /// Opening the draft PR.
    Shipping,
}

/// One call or turn that finished its work: what later estimates are made from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct StepCall {
    pub step: Spend,
    pub agent: AgentKind,
    pub tokens: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct StepTokens {
    pub planning: u64,
    pub writing: u64,
    pub reviewing: u64,
    pub shipping: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolboxRun {
    pub id: String,
    pub repo_id: String,
    pub workspace_id: Option<String>,
    pub toolbox_id: String,
    pub toolbox_name: String,
    pub task: String,
    pub state: RunState,
    pub resume_from: Option<RunState>,
    pub iteration: u32,
    pub max_iterations: u32,
    pub plan: Option<Plan>,
    pub lanes: Vec<LaneRun>,
    pub findings: Vec<Finding>,
    pub tests: Option<TestResult>,
    pub tokens_used: u64,
    /// `tokens_used` by step. A run saved before this was recorded has less here than it used.
    #[serde(default)]
    pub tokens_by_step: StepTokens,
    /// The planning, writing and reviewer calls that completed.
    #[serde(default)]
    pub calls: Vec<StepCall>,
    pub max_tokens: Option<u64>,
    pub active_seconds: u64,
    pub max_minutes: Option<u32>,
    pub additions: u32,
    pub deletions: u32,
    pub files: u32,
    pub reason: Option<String>,
    pub pr_url: Option<String>,
    /// What the user can do with the run right now; [`Record::refresh`] keeps both up to date.
    #[serde(default)]
    pub actions: Vec<HandoffAction>,
    #[serde(default)]
    pub can_resume: bool,
    /// The plan's markdown, which the implementer reads, says something other than its fields do.
    #[serde(default)]
    pub markdown_differs: bool,
    /// A draft PR is being opened: the state stays as it was, but the run is at work.
    #[serde(default)]
    pub shipping: bool,
    /// The agent to sign in to, when the run failed for want of it.
    #[serde(default)]
    pub sign_in: Option<crate::agent::AgentKind>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Where the engine picks up.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    #[default]
    Implement,
    Test,
    Review,
    Evaluate,
}

/// What a lane last did, for deciding whether a targeted re-review runs it again.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LaneMemory {
    pub reviewed_diff: Option<String>,
    pub blocking: bool,
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Approved {
    pub at: i64,
    pub plan: Plan,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Internal {
    /// Taken when the run was planned: later edits to the toolbox or the project do not change it.
    pub toolbox: Toolbox,
    pub source: Source,
    /// Hash of the project's toolbox as its file had it, before this run's options. None for other
    /// sources and for runs planned before this was kept.
    #[serde(default)]
    pub project_hash: Option<String>,
    #[serde(default)]
    pub next: Step,
    #[serde(default)]
    pub start_sha: Option<String>,
    /// Setup has started and teardown has not finished.
    #[serde(default)]
    pub teardown_owed: bool,
    #[serde(default)]
    pub repo_setup_started: bool,
    /// Hash of the change the test commands last passed on.
    #[serde(default)]
    pub tested: Option<String>,
    #[serde(default)]
    pub tested_at: Option<i64>,
    /// The plan as it was when the user approved it. None for runs from before this was kept.
    #[serde(default)]
    pub approved: Option<Approved>,
    #[serde(default)]
    pub signatures: Vec<String>,
    #[serde(default)]
    pub diff_hashes: Vec<String>,
    #[serde(default)]
    pub lanes: HashMap<String, LaneMemory>,
    /// Lanes whose last review was of an earlier version of the change.
    #[serde(default)]
    pub stale: Vec<String>,
    /// The optional extra pass over the remaining lows and nits.
    #[serde(default)]
    pub polish: bool,
    #[serde(default)]
    pub active_ms: u64,
    /// Spent before the current allowance began (a run resumed after it gave up).
    #[serde(default)]
    pub iteration_base: u32,
    #[serde(default)]
    pub ms_base: u64,
    /// Said on the completion card: things that limit what a clean result means.
    #[serde(default)]
    pub notes: Vec<String>,
}

impl Internal {
    pub fn new(toolbox: Toolbox, source: Source) -> Self {
        Internal {
            toolbox,
            source,
            project_hash: None,
            next: Step::Implement,
            start_sha: None,
            teardown_owed: false,
            repo_setup_started: false,
            tested: None,
            tested_at: None,
            approved: None,
            signatures: vec![],
            diff_hashes: vec![],
            lanes: HashMap::new(),
            stale: vec![],
            polish: false,
            active_ms: 0,
            iteration_base: 0,
            ms_base: 0,
            notes: vec![],
        }
    }
}

impl ToolboxRun {
    /// The only way tokens are added, so the steps add up to the total.
    pub fn spend(&mut self, step: Spend, tokens: u64) {
        self.tokens_used = self.tokens_used.saturating_add(tokens);
        let by = &mut self.tokens_by_step;
        let slot = match step {
            Spend::Planning => &mut by.planning,
            Spend::Writing => &mut by.writing,
            Spend::Reviewing => &mut by.reviewing,
            Spend::Shipping => &mut by.shipping,
        };
        *slot = slot.saturating_add(tokens);
    }

    /// Notes a completed call, its tokens already counted by [`Self::spend`].
    pub fn completed(&mut self, step: Spend, agent: AgentKind, tokens: u64) {
        if tokens > 0 {
            self.calls.push(StepCall { step, agent, tokens });
        }
    }
}

#[derive(Debug, Clone)]
pub struct Record {
    pub run: ToolboxRun,
    pub internal: Internal,
}

impl Record {
    /// A failed polish pass keeps the work that had already passed, whatever the toolbox says.
    fn rolled_back(&self) -> bool {
        self.run.state == RunState::Escaped && self.internal.toolbox.on_failure == OnFailure::Rollback && !self.internal.polish
    }

    pub fn resumable(&self) -> bool {
        matches!(self.run.state, RunState::Interrupted | RunState::Stopped | RunState::Failed) || (self.run.state == RunState::Escaped && !self.rolled_back())
    }

    pub fn allows(&self, action: HandoffAction) -> bool {
        let state = self.run.state;
        let kept = matches!(state, RunState::Handoff | RunState::Complete | RunState::Escaped) && !self.rolled_back();
        match action {
            HandoffAction::DraftPr | HandoffAction::CommitLocal => kept,
            HandoffAction::FixRemaining => state == RunState::Handoff && self.run.findings.iter().any(|f| f.status == FindingStatus::Open),
            HandoffAction::FollowUp => matches!(state, RunState::Handoff | RunState::Complete | RunState::Escaped | RunState::Stopped | RunState::Failed),
        }
    }

    /// Brings what the window may offer in line with the run. Nothing is offered while it is busy, nor
    /// what has already been done: a commit of a finished run, or a second PR.
    pub fn refresh(&mut self, busy: bool) {
        let done = |a: HandoffAction| match a {
            HandoffAction::CommitLocal => self.run.state == RunState::Complete,
            HandoffAction::DraftPr => self.run.pr_url.is_some(),
            _ => false,
        };
        let offered = self.internal.toolbox.handoff.actions.iter().copied().filter(|a| !busy && self.allows(*a) && !done(*a)).collect();
        self.run.actions = offered;
        self.run.can_resume = !busy && self.resumable();
        self.run.markdown_differs = self.run.plan.as_ref().is_some_and(|p| p.markdown.trim() != p.render().trim());
    }
}

impl Db {
    pub fn save_toolbox_run(&self, rec: &Record) -> anyhow::Result<()> {
        let r = &rec.run;
        self.conn.execute(
            // A run that settles after its project was removed must not come back.
            "INSERT INTO toolbox_runs (id, repo_id, workspace_id, run, internal, created_at, updated_at)
             SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS (SELECT 1 FROM repos WHERE id = ?2)
             ON CONFLICT(id) DO UPDATE SET workspace_id = ?3, run = ?4, internal = ?5, updated_at = ?7",
            params![r.id, r.repo_id, r.workspace_id, serde_json::to_string(r)?, serde_json::to_string(&rec.internal)?, r.created_at, r.updated_at],
        )?;
        Ok(())
    }

    pub fn toolbox_run(&self, id: &str) -> anyhow::Result<Record> {
        let row: Option<(String, String)> = self
            .conn
            .query_row("SELECT run, internal FROM toolbox_runs WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let (run, internal) = row.ok_or_else(|| anyhow::anyhow!("That run no longer exists"))?;
        Ok(Record { run: serde_json::from_str(&run)?, internal: serde_json::from_str(&internal)? })
    }

    /// Newest first. A row that cannot be read is skipped.
    pub fn toolbox_runs(&self, repo_id: Option<&str>) -> anyhow::Result<Vec<Record>> {
        let mut stmt = self.conn.prepare("SELECT run, internal FROM toolbox_runs WHERE ?1 IS NULL OR repo_id = ?1 ORDER BY created_at DESC, rowid DESC")?;
        let rows = stmt.query_map([repo_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(run, internal)| Some(Record { run: serde_json::from_str(&run).ok()?, internal: serde_json::from_str(&internal).ok()? }))
            .collect())
    }

    pub fn delete_toolbox_run(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM toolbox_runs WHERE id = ?1", [id])?;
        Ok(())
    }
}

/// Saves the run and tells the window.
pub fn publish(app: &AppHandle, state: &AppState, rec: &mut Record) {
    rec.run.updated_at = now();
    rec.refresh(control(&rec.run.id).is_some());
    let saved = state.db().save_toolbox_run(rec);
    if let Err(e) = saved {
        eprintln!("could not save toolbox run {}: {e:#}", rec.run.id);
    }
    let _ = app.emit("toolbox-run", &rec.run);
}

/// A line for the run's live output. The caller has masked it.
pub fn output(app: &AppHandle, run_id: &str, line: &str) {
    let _ = app.emit("toolbox-output", json!({ "runId": run_id, "line": line }));
}

// ---- ownership ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cancel {
    Stopped,
    TookOver,
    Untrusted,
    OutOfTime,
    /// An agent's turn crossed the token budget while it ran.
    OverBudget,
}

impl Cancel {
    pub fn reason(self) -> &'static str {
        match self {
            Cancel::Stopped => "You stopped the run. Its changes are in the run's workspace. Resume to continue.",
            Cancel::TookOver => "You sent a message to the run's workspace or started a new session in it, so the run stopped and left it to you. Resume to continue the run.",
            Cancel::Untrusted => "Stopped: the project is no longer trusted. Trust it again, then resume.",
            Cancel::OverBudget => "The token budget ran out during a turn.",
            Cancel::OutOfTime => "The time budget ran out. Raise it in the toolbox and start a new run, or resume for one more allowance.",
        }
    }
}

/// How an agent turn of the run ended, with what it said last and what it cost.
#[derive(Debug, Default)]
pub struct Turn {
    pub error: Option<String>,
    pub interrupted: bool,
    pub message: String,
    pub tokens: u64,
}

pub struct TurnWaiter {
    pub done: oneshot::Sender<Turn>,
    pub turn: Turn,
    /// The turn is over; the waiter wakes once Orbit has finished handling the event that ended it.
    pub ended: bool,
    /// Tokens the turn may use before it is stopped.
    pub limit: Option<u64>,
}

pub struct Control {
    cancel: watch::Sender<Option<Cancel>>,
    pub workspace_id: Mutex<Option<String>>,
    /// The agent turn the run is waiting for.
    pub turn: Mutex<Option<TurnWaiter>>,
    /// Set while the run itself sends a message, so it is not taken for the user's.
    pub sending: AtomicBool,
    /// The run's chat turns leave the user's connected apps out.
    pub own_mcp_only: AtomicBool,
    /// Masks what the run's own agent turns write into the chat.
    pub masker: Mutex<Option<Arc<Masker>>>,
    /// Planner and reviewer processes, to wait for before the run lets go.
    pub calls: super::agent::Calls,
}

impl Control {
    /// The first reason wins.
    pub fn cancel(&self, why: Cancel) {
        self.cancel.send_if_modified(|c| c.is_none() && {
            *c = Some(why);
            true
        });
    }

    pub fn cancelled(&self) -> Option<Cancel> {
        *self.cancel.borrow()
    }

    /// Resolves when the run is told to stop.
    pub async fn stop_requested(&self) -> Cancel {
        let mut rx = self.cancel.subscribe();
        loop {
            let why = *rx.borrow_and_update();
            if let Some(why) = why {
                return why;
            }
            if rx.changed().await.is_err() {
                return Cancel::Stopped;
            }
        }
    }
}

static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<Control>>>> = LazyLock::new(Default::default);

/// Held by whoever may change a run. Dropping it, however the work ended, releases the run.
pub struct Claim {
    pub run_id: String,
    pub control: Arc<Control>,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut all = relock(&ACTIVE);
        if all.get(&self.run_id).is_some_and(|c| Arc::ptr_eq(c, &self.control)) {
            all.remove(&self.run_id);
        }
    }
}

pub fn claim(run_id: &str, workspace_id: Option<&str>) -> Result<Claim, String> {
    let mut all = relock(&ACTIVE);
    if all.contains_key(run_id) {
        return Err("This run is busy. Wait for it, or stop it first.".into());
    }
    let control = Arc::new(Control {
        cancel: watch::channel(None).0,
        workspace_id: Mutex::new(workspace_id.map(String::from)),
        turn: Mutex::default(),
        sending: AtomicBool::new(false),
        own_mcp_only: AtomicBool::new(false),
        masker: Mutex::default(),
        calls: Default::default(),
    });
    all.insert(run_id.to_string(), control.clone());
    Ok(Claim { run_id: run_id.to_string(), control })
}

pub fn control(run_id: &str) -> Option<Arc<Control>> {
    relock(&ACTIVE).get(run_id).cloned()
}

/// The run a control belongs to.
pub fn run_of(control: &Arc<Control>) -> Option<String> {
    relock(&ACTIVE).iter().find(|(_, c)| Arc::ptr_eq(c, control)).map(|(id, _)| id.clone())
}

/// The work going on in this workspace, if a run has it.
pub fn control_for_workspace(workspace_id: &str) -> Option<Arc<Control>> {
    relock(&ACTIVE).values().find(|c| relock(&c.workspace_id).as_deref() == Some(workspace_id)).cloned()
}
