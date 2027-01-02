//! Agent Client Protocol adapter (https://agentclientprotocol.com, protocol version 1): JSON-RPC over
//! stdio with any agent that serves it. One process and one ACP session per workspace. Which program
//! to start and how it differs from the others is in its `provider.rs` entry, never here.
//!
//! Orbit offers the agent no file or terminal services, so the agent uses its own tools in the worktree
//! and asks with `session/request_permission`. What an agent never asks about, Orbit can't hold back:
//! its approvals and read-only modes are the agent's promise, not something Orbit enforces.
//! ACP has no way to add to a running turn, so messages sent meanwhile wait and go together in the next one.

use super::provider::{Connection, Provider};
use super::{process, push_tail, AgentEvent, ApprovalDecision, ApprovalRequest, Command, EventSink, ImageRef, PlanItem, PlanStatus, SessionConfig};
use crate::mcp::McpServer;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio::time::Instant;

const PROTOCOL_VERSION: u64 = 1;
const AUTH_REQUIRED: i64 = -32000;
const NOT_FOUND: i64 = -32002;
/// An agent that has not got as far as a session by then never will.
const START_LIMIT: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 90 });
/// How long an agent gets to end a turn it was told to cancel.
const CANCEL_LIMIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 15 });

// ------------------------------------------------------------------ messages from the agent

/// A tool call as far as the agent has described it. Updates only carry what changed.
#[derive(Debug, Clone, Default, PartialEq)]
struct Tool {
    kind: String,
    title: String,
    raw: Value,
    paths: Vec<String>,
    /// (path, text before or None for a new file, text after)
    diffs: Vec<(String, Option<String>, String)>,
    output: String,
    raw_output: Value,
    /// The final `ToolCall` was sent, so history has it.
    told: bool,
}

const COMMAND_KEYS: [&str; 5] = ["command", "cmd", "CommandLine", "commandLine", "command_line"];
const PATH_KEYS: [&str; 7] = ["file_path", "filePath", "path", "AbsolutePath", "TargetFile", "target_file", "absolute_path"];

fn text_of(content: &Value) -> Option<&str> {
    (content["type"] == "text").then(|| content["text"].as_str()).flatten()
}

impl Tool {
    fn merge(&mut self, u: &Value) {
        let text = |k: &str| u[k].as_str().filter(|s| !s.is_empty());
        if let Some(kind) = text("kind") {
            self.kind = kind.into();
        }
        if let Some(title) = text("title") {
            self.title = title.into();
        }
        if !u["rawInput"].is_null() {
            self.raw = u["rawInput"].clone();
        }
        if !u["rawOutput"].is_null() {
            self.raw_output = u["rawOutput"].clone();
        }
        if let Some(at) = u["locations"].as_array() {
            self.paths = at.iter().filter_map(|l| l["path"].as_str().map(String::from)).collect();
        }
        if let Some(parts) = u["content"].as_array() {
            self.diffs = parts.iter().filter(|c| c["type"] == "diff").filter_map(|c| {
                Some((c["path"].as_str()?.to_string(), c["oldText"].as_str().map(String::from), c["newText"].as_str()?.to_string()))
            }).collect();
            self.output = parts.iter().filter(|c| c["type"] == "content").filter_map(|c| text_of(&c["content"])).collect::<Vec<_>>().join("\n");
        }
    }

    /// The command line, only if the agent gave it in full. A title may be shortened, so it never counts.
    fn command(&self) -> Option<String> {
        let found = COMMAND_KEYS.iter().map(|k| &self.raw[*k]).find(|v| !v.is_null())?;
        let command = match found {
            Value::String(s) => s.clone(),
            Value::Array(argv) => argv.iter().map(Value::as_str).collect::<Option<Vec<_>>>()?.join(" "),
            _ => return None,
        };
        // Programs that take the arguments apart from the command.
        let command = match self.raw["args"].as_array() {
            Some(args) => std::iter::once(Some(command.as_str())).chain(args.iter().map(Value::as_str)).collect::<Option<Vec<_>>>()?.join(" "),
            None => command,
        };
        (!command.trim().is_empty()).then_some(command)
    }

    /// Every file it names, wherever it names it.
    fn files(&self) -> Vec<String> {
        let mut all: Vec<String> = vec![];
        let named = PATH_KEYS.iter().filter_map(|k| self.raw[*k].as_str().map(String::from));
        for path in self.diffs.iter().map(|d| d.0.clone()).chain(self.paths.iter().cloned()).chain(named) {
            if !all.contains(&path) {
                all.push(path);
            }
        }
        all
    }

    /// The call under the names the rest of Orbit knows.
    fn normalized(&self) -> (String, Value) {
        let title = || if self.title.is_empty() { "Tool".to_string() } else { self.title.clone() };
        match self.kind.as_str() {
            "execute" => ("Bash".into(), json!({ "command": self.command().unwrap_or_else(title) })),
            "edit" | "delete" | "move" => match self.diffs.as_slice() {
                [(path, None, new)] => ("Write".into(), json!({ "file_path": path, "content": new })),
                [(path, Some(old), new)] => {
                    let (old, new) = changed_lines(old, new);
                    ("Edit".into(), json!({ "file_path": path, "old_string": old, "new_string": new }))
                }
                _ => ("Edit".into(), json!({ "files": self.files() })),
            },
            "read" => ("Read".into(), json!({ "file_path": self.files().first().cloned().unwrap_or_else(title) })),
            "search" => ("Grep".into(), json!({ "pattern": self.raw["pattern"].as_str().or(self.raw["query"].as_str()).map_or_else(title, String::from) })),
            "fetch" => match (self.raw["url"].as_str(), self.raw["query"].as_str()) {
                (None, Some(query)) => ("WebSearch".into(), json!({ "query": query })),
                (url, _) => ("WebFetch".into(), json!({ "url": url.map_or_else(title, String::from) })),
            },
            _ => (title(), if self.raw.is_object() { self.raw.clone() } else { json!({}) }),
        }
    }

    fn result(&self) -> String {
        if !self.output.is_empty() {
            return self.output.clone();
        }
        match &self.raw_output {
            Value::Null if !self.diffs.is_empty() => self.files().join("\n"),
            Value::Null => String::new(),
            Value::String(s) => s.clone(),
            other => ["output", "stdout", "result", "error"].iter().find_map(|k| other[*k].as_str()).map_or_else(|| other.to_string(), String::from),
        }
    }

    /// What the approval rules are asked about.
    fn request(&self) -> ApprovalRequest {
        let (tool, input) = self.normalized();
        let unclear = match self.kind.as_str() {
            "execute" => self.command().is_none(),
            "edit" | "delete" | "move" => self.files().is_empty(),
            "read" | "search" | "think" | "fetch" => false,
            _ => true,
        };
        match self.kind.as_str() {
            // By every path it named, not only the one the chat shows.
            "edit" | "delete" | "move" => ApprovalRequest { tool: "Edit".into(), input: json!({ "files": self.files() }), unclear: unclear.then(|| self.described()) },
            _ => ApprovalRequest { tool, input, unclear: unclear.then(|| self.described()) },
        }
    }

    fn described(&self) -> String {
        let title = if self.title.is_empty() { "An action without a description" } else { &self.title };
        if self.raw.is_null() { title.into() } else { format!("{title}\n{}", self.raw) }
    }
}

/// The part of two texts that differs, with a few lines around it: some agents send whole files.
fn changed_lines(old: &str, new: &str) -> (String, String) {
    const AROUND: usize = 3;
    let (a, b): (Vec<&str>, Vec<&str>) = (old.split_inclusive('\n').collect(), new.split_inclusive('\n').collect());
    let same = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let tail = a[same..].iter().rev().zip(b[same..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (from, keep) = (same.saturating_sub(AROUND), tail.saturating_sub(AROUND));
    (a[from..a.len() - keep].concat(), b[from..b.len() - keep].concat())
}

/// Turns `session/update` notifications into events. Pure, so it can be tested with recorded streams.
#[derive(Default)]
pub struct Updates {
    text: String,
    thought: String,
    tools: HashMap<String, Tool>,
    /// Ids in the order they appeared and not finished yet.
    open: Vec<String>,
    context: Option<(u64, u64)>,
    /// What the session has cost so far, and at the start of the turn.
    cost: Option<f64>,
    cost_before: f64,
    commands: Vec<String>,
}

impl Updates {
    /// Streamed text becomes one message once something else follows it.
    fn flush(&mut self) -> Vec<AgentEvent> {
        let mut out = vec![];
        let thought = std::mem::take(&mut self.thought);
        if !thought.trim().is_empty() {
            out.push(AgentEvent::Thinking { text: thought });
        }
        let text = std::mem::take(&mut self.text);
        if !text.trim().is_empty() {
            out.push(AgentEvent::Message { text });
        }
        out
    }

    fn tell(id: &str, tool: &mut Tool) -> Option<AgentEvent> {
        (!std::mem::replace(&mut tool.told, true)).then(|| {
            let (name, input) = tool.normalized();
            AgentEvent::ToolCall { id: id.into(), name, input }
        })
    }

    pub fn parse(&mut self, u: &Value) -> Vec<AgentEvent> {
        match u["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_chunk" => {
                let Some(text) = text_of(&u["content"]).filter(|t| !t.is_empty()) else { return vec![] };
                let mut out = if self.thought.is_empty() { vec![] } else { self.flush() };
                self.text.push_str(text);
                out.push(AgentEvent::TextDelta { text: text.into() });
                out
            }
            "agent_thought_chunk" => {
                let Some(text) = text_of(&u["content"]) else { return vec![] };
                let out = if self.text.is_empty() { vec![] } else { self.flush() };
                self.thought.push_str(text);
                out
            }
            "tool_call" | "tool_call_update" => self.tool(u),
            "plan" => {
                let Some(entries) = u["entries"].as_array() else { return vec![] };
                let items = entries.iter().filter_map(|e| {
                    let status = match e["status"].as_str()? {
                        "pending" => PlanStatus::Pending,
                        "in_progress" => PlanStatus::InProgress,
                        "completed" => PlanStatus::Done,
                        _ => return None,
                    };
                    Some(PlanItem { text: e["content"].as_str()?.into(), status })
                }).collect();
                vec![AgentEvent::Plan { items, explanation: None }]
            }
            "usage_update" => {
                if let (Some(used), Some(size)) = (u["used"].as_u64(), u["size"].as_u64()) {
                    self.context = Some((used, size));
                }
                if u["cost"]["currency"] == "USD" {
                    self.cost = u["cost"]["amount"].as_f64().or(self.cost);
                }
                vec![]
            }
            "available_commands_update" => {
                self.commands = u["availableCommands"].as_array().into_iter().flatten().filter_map(|c| c["name"].as_str().map(|n| n.trim_start_matches('/').to_string())).collect();
                vec![]
            }
            _ => vec![],
        }
    }

    fn tool(&mut self, u: &Value) -> Vec<AgentEvent> {
        let Some(id) = u["toolCallId"].as_str().filter(|id| !id.is_empty()).map(String::from) else { return vec![] };
        let mut out = vec![];
        if !self.tools.contains_key(&id) {
            out = self.flush();
            self.open.push(id.clone());
        }
        let tool = self.tools.entry(id.clone()).or_default();
        tool.merge(u);
        let status = u["status"].as_str().unwrap_or_default();
        let ended = matches!(status, "completed" | "failed");
        // An edit's text often arrives with its result, and history keeps only the first version.
        let edits = matches!(tool.kind.as_str(), "edit" | "delete" | "move");
        if ended || (status == "in_progress" && !edits && !tool.raw.is_null()) {
            out.extend(Self::tell(&id, tool));
        } else if !tool.told {
            let (name, input) = tool.normalized();
            out.push(AgentEvent::ToolDraft { id: id.clone(), name, input });
        }
        if ended && self.open.contains(&id) {
            self.open.retain(|o| *o != id);
            out.push(AgentEvent::ToolResult { id, output: tool.result(), is_error: status == "failed", images: vec![] });
        }
        out
    }

    /// The call a permission request is about, with what it adds to what is already known.
    fn asked(&mut self, call: &Value) -> Option<(ApprovalRequest, Vec<AgentEvent>)> {
        let id = call["toolCallId"].as_str().filter(|id| !id.is_empty())?.to_string();
        let mut out = vec![];
        if !self.tools.contains_key(&id) {
            out = self.flush();
            self.open.push(id.clone());
        }
        let tool = self.tools.entry(id.clone()).or_default();
        tool.merge(call);
        out.extend(Self::tell(&id, tool));
        Some((tool.request(), out))
    }

    fn begin(&mut self) {
        self.cost_before = self.cost.unwrap_or(0.0);
        self.tools.clear();
        self.open.clear();
    }

    /// What is left to say when a turn ends. `usage` is the prompt result's own count, if it has one.
    fn end(&mut self, usage: &Value, model: Option<String>) -> Vec<AgentEvent> {
        let mut out = self.flush();
        for id in std::mem::take(&mut self.open) {
            if let Some(tool) = self.tools.get_mut(&id) {
                out.extend(Self::tell(&id, tool));
                out.push(AgentEvent::ToolResult { id, output: tool.result(), is_error: false, images: vec![] });
            }
        }
        let n = |k: &str| usage[k].as_u64().unwrap_or(0);
        let cost = self.cost.map(|c| (c - self.cost_before).max(0.0));
        if self.context.is_some() || usage.is_object() || cost.is_some() {
            out.push(AgentEvent::Usage {
                input_tokens: n("inputTokens"),
                output_tokens: n("outputTokens"),
                cache_read_tokens: n("cachedReadTokens"),
                cache_write_tokens: n("cachedWriteTokens"),
                context_tokens: self.context.map(|c| c.0),
                context_window: self.context.map(|c| c.1),
                cost_usd: cost,
                model,
            });
        }
        out
    }
}

// ------------------------------------------------------------------ permission

/// Picks the agent's own option for an answer. Orbit only ever answers for this one call, so an agent
/// that offers nothing but "always" is refused. None cancels the request.
fn option_for(options: &Value, allow: bool) -> Option<String> {
    let kind = if allow { "allow_once" } else { "reject_once" };
    options.as_array()?.iter().find(|o| o["kind"] == kind)?["optionId"].as_str().map(String::from)
}

fn outcome(options: &Value, allow: bool) -> Value {
    match option_for(options, allow).or_else(|| option_for(options, false)) {
        Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

/// Limited access with nobody asked: reading, and edits to files inside the worktree other than git's own.
pub fn limited_allows(req: &ApprovalRequest, cwd: &Path) -> bool {
    if req.unclear.is_some() {
        return false;
    }
    match req.tool.as_str() {
        "Read" | "Grep" => true,
        "Edit" => {
            let files: Vec<&str> = req.input["files"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let git = |f: &str| f.split(['/', '\\']).any(|p| p.eq_ignore_ascii_case(".git"));
            !files.is_empty() && files.iter().all(|f| crate::approvals::inside_worktree(f, cwd) && !git(f))
        }
        _ => false,
    }
}

// ------------------------------------------------------------------ messages to the agent

/// `mcpServers` of a new session. HTTP servers only reach agents that say they take them.
pub fn mcp_servers(servers: &[McpServer], http: bool) -> Vec<Value> {
    let pairs = |map: &std::collections::BTreeMap<String, String>| map.iter().map(|(k, v)| json!({ "name": k, "value": v })).collect::<Vec<_>>();
    servers.iter().filter(|s| http || s.transport != "http").map(|s| {
        if s.transport == "http" {
            json!({ "type": "http", "name": s.name, "url": s.url, "headers": pairs(&s.headers) })
        } else {
            json!({ "name": s.name, "command": s.command, "args": s.args, "env": pairs(&s.env) })
        }
    }).collect()
}

fn image_block(image: &ImageRef, inline: bool) -> Value {
    use base64::Engine;
    let data = inline.then(|| std::fs::read(&image.path).ok()).flatten();
    match data {
        Some(bytes) => json!({ "type": "image", "mimeType": image.media_type, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }),
        None => {
            let name = Path::new(&image.path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "image".into());
            json!({ "type": "resource_link", "name": name, "uri": format!("file:///{}", image.path.replace('\\', "/").trim_start_matches('/')), "mimeType": image.media_type })
        }
    }
}

/// The option of a category in a session's `configOptions`.
pub fn config_option<'a>(options: &'a Value, category: &str) -> Option<&'a Value> {
    let all = options.as_array()?;
    all.iter().find(|o| o["category"] == category).or_else(|| all.iter().find(|o| o["id"] == category))
}

/// (value, name, description) of every choice of an option, grouped or not.
pub fn choices(option: &Value) -> Vec<(String, String, String)> {
    let flat = option["options"].as_array().into_iter().flatten().flat_map(|o| match o["options"].as_array() {
        Some(group) => group.iter().collect::<Vec<_>>(),
        None => vec![o],
    });
    flat.filter_map(|o| {
        let value = o["value"].as_str()?.to_string();
        let name = o["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&value).to_string();
        Some((value, name, o["description"].as_str().unwrap_or_default().to_string()))
    }).collect()
}

/// The agent's own value for one of Orbit's effort levels.
pub fn effort_value(option: &Value, effort: &str) -> Option<String> {
    let names: &[&str] = match effort {
        "minimal" => &["minimal", "none"],
        "xhigh" => &["xhigh", "extra", "extra high", "extra_high"],
        other => &[other][..],
    };
    let list = choices(option);
    names.iter().find_map(|n| list.iter().find(|(v, name, _)| v.eq_ignore_ascii_case(n) || name.eq_ignore_ascii_case(n))).map(|c| c.0.clone())
}

fn error_text(err: &Value) -> String {
    let message = err["message"].as_str().unwrap_or("unknown error");
    let detail = err["data"].as_str().or_else(|| ["message", "details", "detail"].iter().find_map(|k| err["data"][*k].as_str()));
    match detail.filter(|d| !message.contains(d)) {
        Some(d) => format!("{message}: {d}"),
        None => message.into(),
    }
}

fn explain(p: &Provider, err: &Value) -> String {
    let text = error_text(err);
    let lower = text.to_ascii_lowercase();
    if err["code"] == AUTH_REQUIRED || lower.contains("authentication required") {
        return crate::signin::signed_out_message(p.kind);
    }
    let step = if ["quota", "rate limit", "usage limit", "resource_exhausted", "resource exhausted"].iter().any(|w| lower.contains(w)) {
        "Wait for the limit to reset, or switch this chat to another agent."
    } else {
        return text;
    };
    format!("{text}\n{step}")
}

// ------------------------------------------------------------------ session

enum Pending {
    Initialize,
    Authenticate,
    /// `new` is false for a resumed session, which keeps its id.
    Session { new: bool },
    Mode,
    Model,
    Effort,
    Prompt,
}

struct Rpc {
    stdin: tokio::process::ChildStdin,
    next_id: u64,
    pending: HashMap<u64, Pending>,
}

impl Rpc {
    async fn write(&mut self, mut msg: Value) {
        msg["jsonrpc"] = json!("2.0");
        let _ = self.stdin.write_all(format!("{msg}\n").as_bytes()).await;
        let _ = self.stdin.flush().await;
    }

    async fn request(&mut self, method: &str, params: Value, kind: Pending) {
        self.next_id += 1;
        self.pending.insert(self.next_id, kind);
        self.write(json!({ "id": self.next_id, "method": method, "params": params })).await;
    }
}

type Message = (String, Vec<ImageRef>);

struct State {
    cfg: SessionConfig,
    provider: &'static Provider,
    /// `agentCapabilities` of the initialize result.
    can: Value,
    session: Option<String>,
    /// The session is set up (mode, model, effort) and takes prompts.
    ready: bool,
    options: Value,
    modes: Value,
    /// Goes ahead of the first message of a new conversation: ACP has no system prompt every agent takes.
    intro: Option<String>,
    queued: Vec<Message>,
    compact_pending: bool,
    in_turn: bool,
    /// Counts turns, so an answer to an older turn's request is not used.
    turn: u64,
    cancel_by: Option<Instant>,
    /// Permission requests still to be answered: id and the agent's options.
    asking: HashMap<String, (Value, Value)>,
    answers: mpsc::UnboundedSender<Answered>,
    updates: Updates,
    started_at: Instant,
    /// Said once per session.
    told_refused: bool,
    /// Why the process is of no further use. Ends the turn with it.
    failed: Option<String>,
}

struct Answered {
    key: String,
    turn: u64,
    decision: ApprovalDecision,
}

fn ended(error: Option<String>, interrupted: bool, took: Option<Duration>) -> AgentEvent {
    AgentEvent::TurnCompleted { duration_ms: took.map(|d| d.as_millis() as u64), cost_usd: None, is_error: error.is_some(), error, interrupted }
}

pub fn args_of(provider: &Provider) -> Vec<String> {
    match provider.connection {
        Connection::Acp { args, .. } => args.iter().map(|a| a.to_string()).collect(),
        _ => vec![],
    }
}

pub fn initialize_params() -> Value {
    json!({
        "protocolVersion": PROTOCOL_VERSION,
        "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
        "clientInfo": { "name": "orbit", "title": "Orbit", "version": env!("CARGO_PKG_VERSION") },
    })
}

/// The sign-in an agent wants confirmed before a session, if it is one that needs no person: a saved
/// sign-in, or a key that is set. Orbit never starts a login by itself.
pub fn quiet_auth(provider: &Provider, methods: &Value) -> Option<&'static str> {
    let Connection::Acp { quiet_auth, .. } = provider.connection else { return None };
    let offered = |id: &str| methods.as_array().into_iter().flatten().any(|m| m["id"] == id);
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    quiet_auth.iter().find(|(id, key)| offered(id) && key.is_none_or(set)).map(|(id, _)| *id)
}

pub fn spawn(cfg: SessionConfig, sink: EventSink, mut rx: mpsc::UnboundedReceiver<Command>) -> anyhow::Result<()> {
    let provider = cfg.kind.provider();
    // Nothing here can hold an agent to read-only, so it must not start as if it did.
    anyhow::ensure!(!cfg.readonly && !cfg.plan_only, "{} can't be held to read-only, so Orbit doesn't start it in a read-only role. Choose another agent.", provider.name);
    anyhow::ensure!(!cfg.transport.is_remote(), "{} only runs on this computer for now.", provider.name);
    let mut cmd = process::command(provider.bin, &args_of(provider), &cfg.cwd)?;
    let binary = cmd.as_std().get_program().to_string_lossy().into_owned();
    let (mut child, tree) = process::spawn_tree(&mut cmd)?;
    let stdin = child.stdin.take().expect("piped stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
    let stderr = child.stderr.take().expect("piped stderr");

    let (err_tx, mut err_rx) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = err_tx.send(line);
        }
    });

    super::run_session(sink.clone(), async move {
        let mut rpc = Rpc { stdin, next_id: 0, pending: HashMap::new() };
        let (answers, mut answered) = mpsc::unbounded_channel::<Answered>();
        let mut st = State {
            intro: cfg.instructions.clone(),
            cfg, provider, can: Value::Null, session: None, ready: false, options: Value::Null, modes: Value::Null, queued: vec![], compact_pending: false,
            in_turn: false, turn: 0, cancel_by: None, asking: HashMap::new(), answers, updates: Updates::default(), started_at: Instant::now(), told_refused: false, failed: None,
        };
        let mut tail = vec![format!("[orbit] {} binary: {binary}", provider.name)];
        rpc.request("initialize", initialize_params(), Pending::Initialize).await;

        let start_by = Instant::now() + START_LIMIT;
        let mut stdout_open = true;
        // Set when stdout closes, so that other traffic can't put it off.
        let mut kill_at = Instant::now();
        let code = loop {
            let cancel_by = st.cancel_by;
            tokio::select! {
                // Our own kill reports no code; a process ended by a signal still counts as a failure.
                status = child.wait() => break status.ok().map(|s| s.code().unwrap_or(-1)),
                Some(line) = err_rx.recv() => push_tail(&mut tail, line),
                line = stdout.next_line(), if stdout_open => match line {
                    Ok(Some(line)) => handle_line(&mut rpc, &mut st, &sink, &line).await,
                    Ok(None) => {
                        stdout_open = false;
                        kill_at = Instant::now() + Duration::from_secs(5);
                    }
                    // Not UTF-8: skip the line.
                    Err(_) => {}
                },
                // A process that closed its output but stays alive can never finish a turn.
                _ = tokio::time::sleep_until(kill_at), if !stdout_open => {
                    let _ = child.kill().await;
                    break Some(-1);
                }
                _ = tokio::time::sleep_until(start_by), if !st.ready => {
                    st.failed = Some(format!("{} did not get ready in time. Check that it works in a terminal, then send your message again.", provider.name));
                }
                // Stop has to work even on an agent that ignores it: the next message starts a new process.
                _ = tokio::time::sleep_until(cancel_by.unwrap_or(start_by)), if cancel_by.is_some() => {
                    rx.close();
                    let _ = child.kill().await;
                    st.in_turn = false;
                    for ev in st.updates.end(&Value::Null, None) {
                        sink(ev);
                    }
                    sink(ended(None, true, None));
                    break None;
                }
                Some(done) = answered.recv() => answer(&mut rpc, &mut st, &sink, done).await,
                cmd = rx.recv() => match cmd {
                    Some(Command::User { text, images }) => {
                        st.queued.push((text, images));
                        next_turn(&mut rpc, &mut st, &sink).await;
                    }
                    Some(Command::Compact) => {
                        st.compact_pending = true;
                        next_turn(&mut rpc, &mut st, &sink).await;
                    }
                    Some(Command::Interrupt) => interrupt(&mut rpc, &mut st, &sink).await,
                    Some(Command::Shutdown) | None => {
                        let _ = child.kill().await;
                        break None;
                    }
                },
            }
            if let Some(error) = st.failed.take() {
                // Refuse further messages first, so the next one starts a fresh process.
                rx.close();
                let _ = child.kill().await;
                sink(ended(Some(error), false, None));
                break None;
            }
        };
        // The exit can be seen before the last lines are read, and they may end the turn.
        while code.is_some() && stdout_open {
            match tokio::time::timeout(Duration::from_millis(500), stdout.next_line()).await {
                Ok(Ok(Some(line))) => handle_line(&mut rpc, &mut st, &sink, &line).await,
                _ => break,
            }
        }
        while let Ok(Some(line)) = tokio::time::timeout(Duration::from_millis(500), err_rx.recv()).await {
            push_tail(&mut tail, line);
        }
        for ev in st.updates.flush() {
            sink(ev);
        }
        // Whatever the agent started goes with it, and before anyone is told it has gone.
        drop(tree);
        sink(AgentEvent::Exited { code, stderr: tail.join("\n") });
    });
    Ok(())
}

async fn handle_line(rpc: &mut Rpc, st: &mut State, sink: &EventSink, line: &str) {
    let Ok(msg) = serde_json::from_str::<Value>(line) else { return };
    let id = msg.get("id").filter(|id| !id.is_null());
    match (id, msg["method"].as_str()) {
        (Some(id), Some("session/request_permission")) => ask(rpc, st, sink, id.clone(), &msg["params"]).await,
        // Never "accept" something Orbit does not understand.
        (Some(id), Some(method)) => rpc.write(json!({ "id": id, "error": { "code": -32601, "message": format!("Orbit does not support {method}") } })).await,
        (Some(id), None) => {
            if let Some(kind) = id.as_u64().and_then(|i| rpc.pending.remove(&i)) {
                match msg.get("error") {
                    Some(err) => refused(rpc, st, sink, kind, err).await,
                    None => replied(rpc, st, sink, kind, &msg["result"]).await,
                }
            }
        }
        (None, Some("session/update")) => {
            // A loaded session replays its history first, which the chat already has.
            if st.session.is_none() || msg["params"]["sessionId"].as_str() != st.session.as_deref() {
                return;
            }
            let update = &msg["params"]["update"];
            if update["sessionUpdate"] == "config_option_update" {
                st.options = update["configOptions"].clone();
            }
            for ev in st.updates.parse(update) {
                sink(ev);
            }
        }
        _ => {}
    }
}

fn session_params(st: &State) -> Value {
    json!({ "cwd": st.cfg.cwd.display().to_string(), "mcpServers": mcp_servers(&st.cfg.mcp_servers, st.can["mcpCapabilities"]["http"] == true) })
}

async fn open_session(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    let mut params = session_params(st);
    if let Some(id) = &st.cfg.resume {
        let method = if !st.can["sessionCapabilities"]["resume"].is_null() {
            Some("session/resume")
        } else {
            (st.can["loadSession"] == true).then_some("session/load")
        };
        if let Some(method) = method {
            params["sessionId"] = json!(id);
            return rpc.request(method, params, Pending::Session { new: false }).await;
        }
        sink(AgentEvent::Info { message: format!("{} can't pick up an earlier conversation, so it starts this one without the messages above.", st.provider.name) });
    }
    rpc.request("session/new", params, Pending::Session { new: true }).await;
}

async fn replied(rpc: &mut Rpc, st: &mut State, sink: &EventSink, kind: Pending, result: &Value) {
    match kind {
        Pending::Initialize => {
            if result["protocolVersion"].as_u64() != Some(PROTOCOL_VERSION) {
                st.failed = Some(format!("This version of {} speaks a protocol Orbit doesn't know. Update both, then try again.", st.provider.name));
                return;
            }
            st.can = result["agentCapabilities"].clone();
            match quiet_auth(st.provider, &result["authMethods"]) {
                Some(method) => rpc.request("authenticate", json!({ "methodId": method, "_meta": { "headless": true } }), Pending::Authenticate).await,
                None => open_session(rpc, st, sink).await,
            }
        }
        Pending::Authenticate => open_session(rpc, st, sink).await,
        Pending::Session { new } => {
            let id = if new { result["sessionId"].as_str().map(String::from) } else { st.cfg.resume.clone() };
            let Some(id) = id.filter(|id| !id.is_empty()) else {
                st.failed = Some(format!("{} started without a session. Send your message again to retry.", st.provider.name));
                return;
            };
            if !new {
                st.intro = None;
            }
            st.session = Some(id);
            (st.options, st.modes) = (result["configOptions"].clone(), result["modes"].clone());
            super::models::learn(st.cfg.kind, &st.options);
            set_mode(rpc, st, sink).await;
        }
        Pending::Mode => {
            keep_options(st, result);
            set_model(rpc, st, sink).await;
        }
        Pending::Model => {
            keep_options(st, result);
            set_effort(rpc, st, sink).await;
        }
        Pending::Effort => {
            keep_options(st, result);
            open_for_prompts(rpc, st, sink).await;
        }
        Pending::Prompt => {
            let stopped = st.cancel_by.is_some();
            let problem = match result["stopReason"].as_str() {
                _ if stopped => None,
                Some("end_turn" | "cancelled") => None,
                Some("max_tokens") => Some("The reply reached the model's length limit. Ask it to carry on.".to_string()),
                Some("max_turn_requests") => Some(format!("{} reached its limit of steps for one turn. Ask it to carry on.", st.provider.name)),
                Some("refusal") => Some(format!("{} declined to carry on with this request.", st.provider.name)),
                other => Some(format!("{} ended the turn for a reason Orbit doesn't know ({}).", st.provider.name, other.unwrap_or("none given"))),
            };
            let cancelled = stopped || result["stopReason"] == "cancelled";
            finish_turn(rpc, st, sink, problem, cancelled, &result["usage"]).await;
        }
    }
}

fn keep_options(st: &mut State, result: &Value) {
    if result["configOptions"].is_array() {
        st.options = result["configOptions"].clone();
    }
}

async fn refused(rpc: &mut Rpc, st: &mut State, sink: &EventSink, kind: Pending, err: &Value) {
    let name = st.provider.name;
    match kind {
        Pending::Initialize | Pending::Authenticate | Pending::Session { .. } => {
            let text = explain(st.provider, err);
            let gone = st.cfg.resume.is_some() && matches!(kind, Pending::Session { .. }) && (err["code"] == NOT_FOUND || error_text(err).to_lowercase().contains("not found"));
            st.failed = Some(if crate::signin::is_signed_out_message(&text) {
                text
            } else if gone {
                format!("{name} no longer has this conversation: {text}\nStart a new session in this chat, then send your message again.")
            } else {
                format!("{name} could not start: {text}\nSend your message again to retry.")
            });
        }
        // Running with less caution than asked for is never an option.
        Pending::Mode => st.failed = Some(format!("{name} would not switch to asking before it acts: {}", error_text(err))),
        // Nor is another model than the one the chat shows.
        Pending::Model => st.failed = Some(format!("{name} did not take this model: {}\nChoose another model for this chat, then send your message again.", error_text(err))),
        Pending::Effort => {
            sink(AgentEvent::Info { message: format!("{name} kept its own effort level: {}", error_text(err)) });
            open_for_prompts(rpc, st, sink).await;
        }
        Pending::Prompt => {
            let stopped = st.cancel_by.is_some();
            let error = (!stopped).then(|| explain(st.provider, err));
            finish_turn(rpc, st, sink, error, stopped, &Value::Null).await;
        }
    }
}

/// Puts the session in the mode in which the agent asks, in case its own settings say otherwise.
async fn set_mode(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    let Connection::Acp { ask_mode, .. } = st.provider.connection else { return };
    if let Some(wanted) = ask_mode {
        if let Some(option) = config_option(&st.options, "mode").filter(|o| choices(o).iter().any(|c| c.0 == wanted)) {
            if option["currentValue"] != wanted {
                let params = json!({ "sessionId": st.session, "configId": option["id"], "value": wanted });
                return rpc.request("session/set_config_option", params, Pending::Mode).await;
            }
        } else if st.modes["availableModes"].as_array().is_some_and(|m| m.iter().any(|m| m["id"] == wanted)) && st.modes["currentModeId"] != wanted {
            let params = json!({ "sessionId": st.session, "modeId": wanted });
            return rpc.request("session/set_mode", params, Pending::Mode).await;
        }
    }
    set_model(rpc, st, sink).await;
}

async fn set_model(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    if let Some(model) = st.cfg.model.clone().filter(|m| !m.is_empty()) {
        match config_option(&st.options, "model") {
            Some(option) if option["currentValue"] != model => {
                let params = json!({ "sessionId": st.session, "configId": option["id"], "value": model });
                return rpc.request("session/set_config_option", params, Pending::Model).await;
            }
            Some(_) => {}
            None => {
                st.failed = Some(format!("{} doesn't let other apps choose its model. Set this chat's model to Default, then send your message again.", st.provider.name));
                return;
            }
        }
    }
    set_effort(rpc, st, sink).await;
}

async fn set_effort(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    if let (Some(effort), Some(option)) = (&st.cfg.effort, config_option(&st.options, "thought_level")) {
        if let Some(value) = effort_value(option, effort).filter(|v| option["currentValue"] != v.as_str()) {
            let params = json!({ "sessionId": st.session, "configId": option["id"], "value": value });
            return rpc.request("session/set_config_option", params, Pending::Effort).await;
        }
    }
    open_for_prompts(rpc, st, sink).await;
}

fn current_model(st: &State) -> Option<String> {
    config_option(&st.options, "model").and_then(|o| o["currentValue"].as_str()).map(String::from)
}

async fn open_for_prompts(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    st.ready = true;
    sink(AgentEvent::SessionStarted { session_id: st.session.clone().unwrap_or_default(), model: current_model(st) });
    next_turn(rpc, st, sink).await;
}

/// Starts a turn with everything that is waiting, unless one is running.
async fn next_turn(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    if !st.ready || st.in_turn {
        return;
    }
    let mut blocks = vec![];
    if std::mem::take(&mut st.compact_pending) {
        if st.updates.commands.iter().any(|c| c == "compact") {
            blocks.push(json!({ "type": "text", "text": "/compact" }));
        } else {
            sink(AgentEvent::Info { message: format!("{} doesn't offer other apps a way to compact a conversation. Start a new session to free context.", st.provider.name) });
        }
    }
    // A slash command has to stand alone.
    if blocks.is_empty() {
        let inline = st.can["promptCapabilities"]["image"] == true;
        let waiting = std::mem::take(&mut st.queued);
        if waiting.is_empty() {
            return;
        }
        if let Some(intro) = st.intro.take() {
            blocks.push(json!({ "type": "text", "text": format!("<orbit_workspace_context>\n{intro}\n</orbit_workspace_context>") }));
        }
        for (text, images) in waiting {
            if !text.is_empty() || images.is_empty() {
                blocks.push(json!({ "type": "text", "text": text }));
            }
            blocks.extend(images.iter().map(|i| image_block(i, inline)));
        }
    }
    st.in_turn = true;
    st.turn += 1;
    st.started_at = Instant::now();
    st.updates.begin();
    sink(AgentEvent::TurnStarted);
    rpc.request("session/prompt", json!({ "sessionId": st.session, "prompt": blocks }), Pending::Prompt).await;
}

async fn finish_turn(rpc: &mut Rpc, st: &mut State, sink: &EventSink, error: Option<String>, interrupted: bool, usage: &Value) {
    st.in_turn = false;
    st.cancel_by = None;
    cancel_questions(rpc, st).await;
    for ev in st.updates.end(usage, current_model(st)) {
        sink(ev);
    }
    sink(ended(error, interrupted, Some(st.started_at.elapsed())));
    next_turn(rpc, st, sink).await;
}

async fn interrupt(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    let waiting = std::mem::take(&mut st.queued).len();
    st.compact_pending = false;
    // They are in the transcript, so say that the agent never got them.
    if waiting > 0 {
        let what = if waiting == 1 { "your last message".to_string() } else { format!("your last {waiting} messages") };
        sink(AgentEvent::Info { message: format!("Stopped before {} received {what}. Send again anything you still want done.", st.provider.name) });
    }
    if st.in_turn {
        if st.cancel_by.is_none() {
            st.cancel_by = Some(Instant::now() + CANCEL_LIMIT);
            rpc.write(json!({ "method": "session/cancel", "params": { "sessionId": st.session } })).await;
            // The protocol asks for this: nothing it is waiting on may go ahead.
            cancel_questions(rpc, st).await;
        }
    } else if waiting > 0 {
        // The message never reached the agent, so nothing else will end its turn.
        sink(ended(None, true, None));
    }
}

async fn cancel_questions(rpc: &mut Rpc, st: &mut State) {
    for (id, _) in std::mem::take(&mut st.asking).into_values() {
        rpc.write(json!({ "id": id, "result": { "outcome": { "outcome": "cancelled" } } })).await;
    }
}

async fn ask(rpc: &mut Rpc, st: &mut State, sink: &EventSink, id: Value, params: &Value) {
    let options = params["options"].clone();
    let ours = st.in_turn && st.cancel_by.is_none() && params["sessionId"].as_str() == st.session.as_deref();
    let Some((request, events)) = ours.then(|| st.updates.asked(&params["toolCall"])).flatten() else {
        // Unreadable, or about nothing the user asked for, so it cannot be shown to them.
        rpc.write(json!({ "id": id, "result": outcome(&options, false) })).await;
        return;
    };
    for ev in events {
        sink(ev);
    }
    if let Some(gate) = st.cfg.approvals.clone() {
        let (key, answers, turn) = (id.to_string(), st.answers.clone(), st.turn);
        st.asking.insert(key.clone(), (id, options));
        tokio::spawn(async move {
            let decision = gate(request).await;
            let _ = answers.send(Answered { key, turn, decision });
        });
        return;
    }
    let allow = st.cfg.permission_mode == "bypassPermissions" || limited_allows(&request, &st.cfg.cwd);
    if !allow && !std::mem::replace(&mut st.told_refused, true) {
        sink(AgentEvent::Info { message: format!("{} asked to do something its limited access doesn't cover, and Orbit refused. To be asked instead, turn on approvals in Settings > Agents.", st.provider.name) });
    }
    rpc.write(json!({ "id": id, "result": outcome(&options, allow) })).await;
}

/// Writes the user's decision back. ACP has no room for the note of a refusal, so it follows as a message.
async fn answer(rpc: &mut Rpc, st: &mut State, sink: &EventSink, done: Answered) {
    if done.turn != st.turn {
        return;
    }
    let Some((id, options)) = st.asking.remove(&done.key) else { return };
    let allow = done.decision == ApprovalDecision::Allow;
    if allow && option_for(&options, true).is_none() {
        sink(AgentEvent::Info { message: format!("{} only offered to allow this for good, so Orbit refused it.", st.provider.name) });
    }
    rpc.write(json!({ "id": id, "result": outcome(&options, allow) })).await;
    if let ApprovalDecision::Deny(Some(note)) = done.decision.clone() {
        // Only what the user wrote is worth a turn of its own.
        if crate::approvals::is_own_note(&note) {
            return;
        }
        st.queued.push((format!("The user did not approve that action: {note}"), vec![]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_counts_only_when_it_is_whole() {
        let tool = |raw: Value| Tool { kind: "execute".into(), title: "rm x".into(), raw, ..Default::default() };
        for (raw, command) in [
            (json!({ "command": "ls -la" }), Some("ls -la")),
            (json!({ "CommandLine": "ls" }), Some("ls")),
            (json!({ "command": ["git", "push"] }), Some("git push")),
            (json!({ "command": "git", "args": ["push", "-f"] }), Some("git push -f")),
            (json!({ "command": ["git", 1] }), None),
            (json!({ "command": "git", "args": [{}] }), None),
            (json!({ "command": " " }), None),
            (json!({ "shell": "ls" }), None),
            (Value::Null, None),
        ] {
            let t = tool(raw.clone());
            assert_eq!(t.command().as_deref(), command, "{raw}");
            assert_eq!(t.request().unclear.is_some(), command.is_none(), "{raw}");
        }
    }

    #[test]
    fn an_edit_is_judged_by_every_file_it_names_and_unknown_kinds_are_unclear() {
        let mut t = Tool::default();
        t.merge(&json!({ "kind": "edit", "title": "Edit", "rawInput": { "path": "c" }, "locations": [{ "path": "b" }], "content": [{ "type": "diff", "path": "a", "oldText": "x", "newText": "y" }] }));
        let r = t.request();
        assert_eq!((r.tool.as_str(), &r.input, r.unclear), ("Edit", &json!({ "files": ["a", "b", "c"] }), None));
        for kind in ["", "other", "switch_mode", "brand_new"] {
            assert!(Tool { kind: kind.into(), ..Default::default() }.request().unclear.is_some(), "{kind}");
        }
    }

    #[test]
    fn a_whole_file_diff_is_cut_to_what_changed() {
        let old: String = (0..50).map(|i| format!("line {i}\n")).collect();
        let new = old.replace("line 25\n", "changed\n");
        let (a, b) = changed_lines(&old, &new);
        assert_eq!((a.lines().count(), b.lines().count()), (7, 7));
        assert!(a.contains("line 25") && b.contains("changed"));
        assert_eq!(changed_lines("a", "a\nb"), ("a".into(), "a\nb".into()));
        assert_eq!(changed_lines("x\nx\n", "x\n"), ("x\nx\n".into(), "x\n".into()));
    }

    #[test]
    fn mcp_servers_take_the_protocols_shape() {
        let server = |transport: &str| McpServer { id: "1".into(), name: "n".into(), transport: transport.into(), command: "npx".into(), args: vec!["x".into()],
            env: [("A".to_string(), "1".to_string())].into(), url: Some("https://x".into()), headers: [("H".to_string(), "2".to_string())].into(), enabled: true };
        let all = [server("stdio"), server("http")];
        assert_eq!(mcp_servers(&all, true), [
            json!({ "name": "n", "command": "npx", "args": ["x"], "env": [{ "name": "A", "value": "1" }] }),
            json!({ "type": "http", "name": "n", "url": "https://x", "headers": [{ "name": "H", "value": "2" }] }),
        ]);
        assert_eq!(mcp_servers(&all, false).len(), 1);
    }

    #[test]
    fn effort_levels_find_the_agents_own_names() {
        let option = json!({ "id": "t", "category": "thought_level", "options": [{ "value": "1", "name": "None" }, { "value": "2", "name": "High" }, { "value": "3", "name": "Extra" }] });
        for (effort, value) in [("minimal", Some("1")), ("high", Some("2")), ("xhigh", Some("3")), ("max", None)] {
            assert_eq!(effort_value(&option, effort).as_deref(), value, "{effort}");
        }
    }
}
