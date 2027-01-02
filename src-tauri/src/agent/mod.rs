//! Agent layer: every supported CLI agent is driven over stdio and its output is
//! normalized into `AgentEvent`s, so the rest of the app never sees agent-specific shapes.

pub mod acp;
pub mod claude;
pub mod codex;
pub mod job;
pub mod models;
pub mod process;
pub mod provider;
pub mod transport;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::mpsc;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Claude,
    Codex,
    Antigravity,
    Grok,
}

impl AgentKind {
    /// In declaration order, which is also the order of the entries in provider.rs.
    pub const ALL: [Self; 4] = [Self::Claude, Self::Codex, Self::Antigravity, Self::Grok];
}

/// An image attached to a message or produced by a tool. `path` is an absolute file path.
/// `data` (base64) is transient: parsers fill it for images that arrive inline, and
/// `images::externalize` writes the file and drops it before an event is stored or emitted.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImageRef {
    pub path: String,
    pub media_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

/// A non-image file the user attached; `path` is absolute, under `<orbit home>/files/`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    pub path: String,
    pub name: String,
    pub media_type: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LimitWindow {
    pub kind: String,
    pub used_percent: f64,
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RateLimits {
    pub agent: AgentKind,
    pub windows: Vec<LimitWindow>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlanStatus {
    Pending,
    InProgress,
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanItem {
    pub text: String,
    pub status: PlanStatus,
}

/// Normalized event stream shared by all agents. Persisted (except deltas and live/account events) and sent to the UI.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum AgentEvent {
    RateLimits(RateLimits),
    SessionStarted { session_id: String, model: Option<String> },
    /// What the user typed. When sent via a skill, `text` holds the skill's arguments.
    UserMessage {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        origin: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        skill: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<ImageRef>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        files: Vec<FileRef>,
    },
    Orchestration { status: String, part: Option<u32>, title: Option<String>, detail: Option<String> },
    Goal { status: String, reason: Option<String>, turn: u32, max_turns: u32 },
    Checks {
        status: String, command: String, tail: Option<String>, attempt: u32, max: u32, duration_ms: Option<u64>,
        /// Hash of the change the command ran on, if it held still while it ran (change_record.rs).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        change: Option<String>,
    },
    Preview {
        image: ImageRef, url: String, width: u32,
        /// Anchors delayed screenshots to their completed turn, even if another turn has begun.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_seq: Option<i64>,
    },
    PairNotes { notes: Vec<crate::pair::PairNote> },
    /// Orbit had the agent address new PR review comments: how many it took on and how they ended.
    CommentsAddressed { total: u32, resolved: u32, replied_only: u32, pr_number: u64 },
    Info { message: String },
    TurnStarted,
    Plan { items: Vec<PlanItem>, explanation: Option<String> },
    TextDelta { text: String },
    Message { text: String },
    /// The agent's own summary of its reasoning, for the "Everything" view of a chat.
    Thinking { text: String },
    ToolCall { id: String, name: String, input: Value },
    /// Live tool input; the final ToolCall replaces it in history.
    ToolDraft { id: String, name: String, input: Value },
    ToolResult {
        id: String,
        output: String,
        is_error: bool,
        /// Images the tool returned (or the agent viewed/generated).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<ImageRef>,
    },
    TurnCompleted {
        duration_ms: Option<u64>,
        cost_usd: Option<f64>,
        is_error: bool,
        error: Option<String>,
        /// The user stopped the turn; not an error.
        #[serde(default)]
        interrupted: bool,
    },
    /// Tokens and cost of the turn that just ended, plus how full the context window is.
    /// Emitted right before that turn's `TurnCompleted`.
    Usage {
        input_tokens: u64,
        output_tokens: u64,
        cache_read_tokens: u64,
        cache_write_tokens: u64,
        /// Current context size (what the next request will carry), not the turn total.
        context_tokens: Option<u64>,
        context_window: Option<u64>,
        cost_usd: Option<f64>,
        model: Option<String>,
    },
    /// The user started a fresh agent session in this workspace; earlier context is gone.
    SessionReset,
    HandoffBrief { text: String, fallback: bool },
    HandoffProgress { active: bool },
    Error { message: String },
    Exited { code: Option<i32>, stderr: String },
}

impl AgentEvent {
    /// Drafts/deltas are live only; account rate limits are persisted globally in settings.
    pub fn is_persistent(&self) -> bool {
        !matches!(self, AgentEvent::HandoffProgress { .. } | AgentEvent::TextDelta { .. } | AgentEvent::ToolDraft { .. } | AgentEvent::RateLimits(_))
    }
}

/// A tool call the agent wants to make, held for a decision. `tool` / `input` use the names the
/// event stream already uses (`Bash`, `PowerShell`, `Write`, `Edit` with `files`, ...).
pub struct ApprovalRequest {
    pub tool: String,
    pub input: Value,
    /// Set when the agent did not say exactly what it is about to do (no full command, no file): what it
    /// did say. No allow rule can cover such a call, so the user is always asked.
    pub unclear: Option<String>,
}

/// The answer to an `ApprovalRequest`. `Deny` carries the note the agent is told, if any.
#[derive(Debug, Clone, PartialEq)]
pub enum ApprovalDecision {
    Allow,
    Deny(Option<String>),
}

pub const DEFAULT_DENY_MESSAGE: &str = "The user denied this action";

impl ApprovalDecision {
    /// What a denied agent is told: the user's note, else a plain statement.
    pub fn deny_message(note: &Option<String>) -> String {
        note.clone().unwrap_or_else(|| DEFAULT_DENY_MESSAGE.to_string())
    }
}

/// Asks the app whether a call may run. Resolves at once for non-risky calls and waits for the
/// user for risky ones (approvals.rs). Present only for approvals-mode, non-read-only sessions.
pub type ApprovalGate =
    Arc<dyn Fn(ApprovalRequest) -> std::pin::Pin<Box<dyn std::future::Future<Output = ApprovalDecision> + Send>> + Send + Sync>;

pub struct SessionConfig {
    /// Approvals mode: risky calls pause for the user's answer. None = unattended, as before.
    pub approvals: Option<ApprovalGate>,
    /// Effective MCP server snapshot, including for read-only profiles.
    pub mcp_servers: Vec<crate::mcp::McpServer>,
    /// Generated Claude config file (Codex uses the snapshot as CLI overrides).
    pub mcp_config: Option<PathBuf>,
    pub kind: AgentKind,
    pub cwd: PathBuf,
    pub model: Option<String>,
    /// Reasoning effort, already checked against the model. None sends nothing.
    pub effort: Option<String>,
    /// Agent-native session/thread id to resume.
    pub resume: Option<String>,
    /// Skill packs passed to Claude as `--plugin-dir`.
    pub plugin_dirs: Vec<PathBuf>,
    /// Extra folders the agent may access, passed to Claude as `--add-dir`.
    pub add_dirs: Vec<PathBuf>,
    /// Workspace context appended to the agent's system prompt.
    pub instructions: Option<String>,
    /// Claude loads only the MCP servers in `mcp_config`, not the user's own connectors. Set for the turns
    /// of a toolbox run, which would otherwise pay for every connector's tools.
    pub own_mcp_only: bool,
    /// Read-only role: Claude may edit only scratch files; Codex uses a read-only sandbox.
    pub readonly: bool,
    /// One plan-only message (with `readonly`): no tool that edits files or runs commands, and no
    /// MCP servers, so allow rules in the user's own settings cannot let a change through.
    pub plan_only: bool,
    /// Claude permission mode for non-readonly sessions (`bypassPermissions` | `acceptEdits`). ACP agents
    /// take the same two: everything is allowed, or only edits in the worktree.
    pub permission_mode: String,
    /// Codex sandbox for non-readonly sessions (`danger-full-access` | `workspace-write`).
    pub sandbox: String,
    /// Ollama base URL, used only when `model` is a `local:<name>` model (experimental local agents).
    pub local_url: Option<String>,
    /// Where the agent runs. `Local` is the unchanged spawn; `cwd` is a path on the target otherwise.
    pub transport: transport::Transport,
}

/// Workspace models of the form `local:<name>` run the agent against a local Ollama server.
pub const LOCAL_MODEL_PREFIX: &str = "local:";

/// The Ollama model name if `model` selects a local model.
pub fn local_model(model: &str) -> Option<&str> {
    model.strip_prefix(LOCAL_MODEL_PREFIX).filter(|m| !m.is_empty())
}

pub enum Command {
    User { text: String, images: Vec<ImageRef> },
    /// Summarise the conversation to free context. Claude takes the `/compact` slash command
    /// as a user message; Codex has a dedicated JSON-RPC method.
    Compact,
    Interrupt,
    Shutdown,
}

pub type EventSink = Arc<dyn Fn(AgentEvent) + Send + Sync>;

#[derive(Clone)]
pub struct SessionHandle {
    pub capped: bool,
    /// Started without the user's own connectors (`SessionConfig::own_mcp_only`).
    pub own_mcp_only: bool,
    /// Started for one plan-only message (`SessionConfig::plan_only`).
    pub plan_only: bool,
    tx: mpsc::UnboundedSender<Command>,
    /// Distinguishes successive sessions of one workspace, so a late exit from an old process
    /// can't evict the session that replaced it.
    pub generation: u64,
}

static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Allocates the generation for the next `spawn` (callers need it before the sink exists).
pub fn next_generation() -> u64 {
    GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

impl SessionHandle {
    /// Whether the next message can go to this session. A toolbox run's session has no connected apps,
    /// so the chat gets a new one (resuming the conversation) once the run lets go. A turn still going
    /// keeps the session it has.
    pub fn fits(&self, capped: bool, own_mcp_only: bool, running: bool, plan_only: bool) -> bool {
        // A message into a running plan-only turn stays read-only, so it may go there. The other
        // way round would let a plan-only message reach an agent that can edit.
        self.capped == capped && (self.own_mcp_only == own_mcp_only || running) && (self.plan_only == plan_only || (running && self.plan_only))
    }

    /// Returns false if the session task has already exited.
    pub fn send(&self, cmd: Command) -> bool {
        self.tx.send(cmd).is_ok()
    }

    /// Ends the session and waits until its process tree has gone (bounded).
    pub async fn shutdown(&self) {
        self.send(Command::Shutdown);
        let _ = tokio::time::timeout(std::time::Duration::from_secs(10), self.tx.closed()).await;
    }
}

pub fn spawn(cfg: SessionConfig, generation: u64, sink: EventSink) -> anyhow::Result<SessionHandle> {
    let (tx, rx) = mpsc::unbounded_channel();
    match cfg.kind.provider().connection {
        provider::Connection::ClaudeStream => claude::spawn(cfg, sink, rx)?,
        provider::Connection::CodexAppServer => codex::spawn(cfg, sink, rx)?,
        provider::Connection::Acp { .. } => acp::spawn(cfg, sink, rx)?,
    }
    Ok(SessionHandle { tx, generation, capped: false, own_mcp_only: false, plan_only: false })
}

/// Runs a session's task. If it fails with an internal error the session counts as exited, so its turn
/// ends with a reason instead of running for ever; what the task owned, the process included, goes with it.
pub(crate) fn run_session(sink: EventSink, task: impl std::future::Future<Output = ()> + Send + 'static) {
    tokio::spawn(async move {
        if tokio::spawn(task).await.is_err_and(|e| e.is_panic()) {
            sink(AgentEvent::Exited { code: Some(-1), stderr: "[orbit] An internal error in Orbit ended this session. Copy diagnostics in Settings > Storage shows where.".into() });
        }
    });
}

/// Keeps the last few stderr lines for error reporting on exit.
pub(crate) fn push_tail(tail: &mut Vec<String>, line: String) {
    tail.push(line);
    if tail.len() > 20 {
        tail.remove(0);
    }
}

#[cfg(test)]
mod session_tests {
    use super::*;

    #[tokio::test]
    async fn an_internal_error_in_a_session_ends_it_with_a_reason() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let sink: EventSink = Arc::new(move |ev| { let _ = tx.send(ev); });
        run_session(sink.clone(), async { panic!("on purpose") });
        let ev = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
        assert!(matches!(&ev, AgentEvent::Exited { code: Some(-1), stderr } if stderr.contains("internal error")), "{ev:?}");
        run_session(sink, async {});
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(rx.try_recv().is_err(), "a normal end says nothing of its own");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_without_connected_apps_is_not_reused_once_the_run_lets_go() {
        let handle = |own_mcp_only| SessionHandle { tx: mpsc::unbounded_channel().0, generation: 0, capped: false, own_mcp_only, plan_only: false };
        let (run, chat) = (handle(true), handle(false));
        assert!(run.fits(false, true, false, false) && chat.fits(false, false, false, false));
        assert!(!run.fits(false, false, false, false), "the user's own chat gets its connected apps back");
        assert!(!chat.fits(false, true, false, false));
        assert!(run.fits(false, false, true, false), "a message into a running turn goes to it");
        assert!(!chat.fits(true, false, true, false), "an access change never reuses");
        assert!(!chat.fits(false, false, true, true), "a plan-only message never joins a turn that can edit");
        let plan = SessionHandle { plan_only: true, ..handle(false) };
        assert!(plan.fits(false, false, true, false), "steering a plan-only turn keeps it read-only");
        assert!(!plan.fits(false, false, false, false), "the next message gets its usual access back");
    }
}
