//! Codex adapter: `codex app-server` speaks JSON-RPC over stdio. One process per session,
//! one thread per workspace. Messages sent mid-turn use `turn/steer`.

use super::{process, push_tail, AgentEvent, AgentKind, ApprovalDecision, ApprovalRequest, Command, EventSink, ImageRef, LimitWindow, RateLimits, SessionConfig};
use serde_json::{json, Value};
use std::collections::HashMap;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

/// Workspaces are isolated worktrees and shipping needs network (git push, gh), so the
/// agent runs unsandboxed and never asks for approval.
const APPROVAL_POLICY: &str = "never";
/// Approvals mode: Codex asks for everything outside its known-safe commands, and Orbit answers
/// the harmless ones itself (`approvals::classify`). With `on-request` the unsandboxed agent would
/// almost never ask, so nothing would reach Orbit.
const APPROVAL_POLICY_ASK: &str = "untrusted";
const SANDBOX_READONLY: &str = "read-only";

/// The `approvalPolicy` sent in thread/start: `never` (today's behaviour) unless approvals mode gates this session.
pub fn approval_policy(cfg: &SessionConfig) -> &'static str {
    if cfg.approvals.is_some() && !cfg.readonly { APPROVAL_POLICY_ASK } else { APPROVAL_POLICY }
}

/// A server -> client approval request, normalized to what `approvals::classify` reads.
#[derive(Debug, Clone, PartialEq)]
pub struct ApprovalAsk {
    /// `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, or the legacy
    /// `execCommandApproval` / `applyPatchApproval`.
    pub method: String,
    pub tool: String,
    pub input: Value,
}

/// Maps an approval request to a tool call. `file_items` holds the paths of fileChange items seen
/// so far (the v2 file-change request only carries the item id). None = not an approval request,
/// or one that never needs asking (input written to a terminal).
pub fn parse_approval_request(method: &str, p: &Value, file_items: &HashMap<String, Vec<String>>) -> Option<ApprovalAsk> {
    let (tool, input) = match method {
        "item/commandExecution/requestApproval" => {
            if p["kind"] == "writeStdin" {
                return None;
            }
            ("Bash", json!({ "command": p["command"].as_str().unwrap_or_default(), "cwd": p["cwd"] }))
        }
        "item/fileChange/requestApproval" => {
            let mut files = p["itemId"].as_str().and_then(|id| file_items.get(id)).cloned().unwrap_or_default();
            if let Some(root) = p["grantRoot"].as_str() {
                files.push(root.to_string());
            }
            ("Edit", json!({ "files": files }))
        }
        "execCommandApproval" => {
            let argv: Vec<&str> = p["command"].as_array()?.iter().filter_map(|a| a.as_str()).collect();
            ("Bash", json!({ "command": argv.join(" "), "cwd": p["cwd"] }))
        }
        "applyPatchApproval" => {
            let files: Vec<&String> = p["fileChanges"].as_object()?.keys().collect();
            ("Edit", json!({ "files": files }))
        }
        _ => return None,
    };
    Some(ApprovalAsk { method: method.to_string(), tool: tool.to_string(), input })
}

/// The JSON-RPC `result` that answers an approval request. The legacy methods use `ReviewDecision`,
/// the v2 ones `CommandExecutionApprovalDecision` / `FileChangeApprovalDecision` (`decline` keeps
/// the turn going, so the agent can try another way).
pub fn approval_result(method: &str, decision: &ApprovalDecision) -> Value {
    let legacy = matches!(method, "execCommandApproval" | "applyPatchApproval");
    let decision = match (legacy, decision) {
        (false, ApprovalDecision::Allow) => json!("accept"),
        (false, ApprovalDecision::Deny(_)) => json!("decline"),
        (true, ApprovalDecision::Allow) => json!("approved"),
        (true, ApprovalDecision::Deny(note)) => json!({ "denied": { "rejection": ApprovalDecision::deny_message(note) } }),
    };
    json!({ "decision": decision })
}

/// Maps one server notification to normalized events. Pure, so it is fixture-testable.
pub fn parse_notification(method: &str, p: &Value) -> Vec<AgentEvent> {
    match method {
        "account/rateLimits/updated" => parse_rate_limits(p).into_iter().map(AgentEvent::RateLimits).collect(),
        "turn/started" => vec![AgentEvent::TurnStarted],
        "turn/plan/updated" => {
            let Some(plan) = p["plan"].as_array() else { return vec![] };
            let items = plan.iter().filter_map(|step| {
                let status = match step["status"].as_str()? {
                    "pending" => super::PlanStatus::Pending,
                    "inProgress" => super::PlanStatus::InProgress,
                    "completed" => super::PlanStatus::Done,
                    _ => return None,
                };
                Some(super::PlanItem { text: step["step"].as_str()?.into(), status })
            }).collect();
            vec![AgentEvent::Plan { items, explanation: p["explanation"].as_str().map(String::from) }]
        }
        "item/agentMessage/delta" => vec![AgentEvent::TextDelta {
            text: p["delta"].as_str().unwrap_or_default().to_string(),
        }],
        "item/fileChange/patchUpdated" => vec![AgentEvent::ToolDraft {
            id: p["itemId"].as_str().unwrap_or_default().to_string(),
            name: "Edit".into(),
            input: json!({ "files": change_paths(p), "changes": p["changes"] }),
        }],
        "item/started" => item_started(&p["item"]).into_iter().collect(),
        "item/completed" => item_completed(&p["item"]).into_iter().collect(),
        "turn/completed" => {
            let turn = &p["turn"];
            let failed = turn["status"] == "failed";
            vec![AgentEvent::TurnCompleted {
                duration_ms: None,
                cost_usd: None,
                is_error: failed,
                error: failed.then(|| turn_error(&turn["error"])),
                interrupted: turn["status"] == "interrupted",
            }]
        }
        "error" if p["willRetry"] == true => vec![AgentEvent::Error {
            message: format!("{} (retrying)", error_message(&p["error"])),
        }],
        _ => vec![],
    }
}

/// Shared by the account notification and the initial account/rateLimits/read response.
fn parse_rate_limits(p: &Value) -> Option<RateLimits> {
    let limits = p.get("rateLimits")?.as_object()?;
    let windows = ["primary", "secondary"].into_iter().filter_map(|slot| {
        let window = limits.get(slot)?;
        let kind = match window["windowDurationMins"].as_i64() {
            Some(300) => "fiveHour".into(),
            Some(10080) => "weekly".into(),
            Some(mins) => format!("{mins}Minutes"),
            None => slot.into(),
        };
        Some(LimitWindow {
            kind,
            used_percent: window["usedPercent"].as_f64()?.clamp(0.0, 100.0),
            resets_at: window["resetsAt"].as_i64(),
        })
    }).collect();
    Some(RateLimits { agent: AgentKind::Codex, windows, status: None })
}

/// Stateful wrapper over `parse_notification` that adds `Usage`. Codex streams
/// `thread/tokenUsage/updated` after each API call of a turn (`last` = that call, `total` =
/// whole thread), so a turn's usage is the sum of `last` across its updates; the context size
/// is the latest call's total. `Usage` is emitted just before the turn's `TurnCompleted`.
#[derive(Default)]
pub struct CodexParser {
    in_turn: bool,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    context: Option<u64>,
    window: Option<u64>,
    pub model: Option<String>,
}

impl CodexParser {
    pub fn parse(&mut self, method: &str, p: &Value) -> Vec<AgentEvent> {
        match method {
            "turn/started" => {
                self.in_turn = true;
                (self.input, self.output, self.cache_read, self.cache_write) = (0, 0, 0, 0);
            }
            "thread/tokenUsage/updated" => {
                let usage = &p["tokenUsage"];
                let last = &usage["last"];
                let n = |k: &str| last[k].as_u64().unwrap_or(0);
                // OpenAI counts cached/written tokens inside `inputTokens`; report them separately.
                let (cached, written) = (n("cachedInputTokens"), n("cacheWriteInputTokens"));
                let (input, output) = (n("inputTokens").saturating_sub(cached + written), n("outputTokens"));
                self.context = last["totalTokens"].as_u64().or(self.context);
                self.window = usage["modelContextWindow"].as_u64().or(self.window);
                if self.in_turn {
                    self.input += input;
                    self.output += output;
                    self.cache_read += cached;
                    self.cache_write += written;
                } else {
                    // Outside a turn (e.g. after a compaction): only the context size changed.
                    return vec![self.usage_event(0, 0, 0, 0)];
                }
            }
            "turn/completed" => {
                self.in_turn = false;
                let mut out = vec![self.usage_event(self.input, self.output, self.cache_read, self.cache_write)];
                out.extend(parse_notification(method, p));
                return out;
            }
            _ => {}
        }
        parse_notification(method, p)
    }

    fn usage_event(&self, input: u64, output: u64, cache_read: u64, cache_write: u64) -> AgentEvent {
        AgentEvent::Usage {
            input_tokens: input,
            output_tokens: output,
            cache_read_tokens: cache_read,
            cache_write_tokens: cache_write,
            context_tokens: self.context,
            context_window: self.window,
            // Codex runs on the ChatGPT plan, so there is no per-token cost.
            cost_usd: None,
            model: self.model.clone(),
        }
    }
}

fn item_started(item: &Value) -> Option<AgentEvent> {
    let id = item["id"].as_str()?.to_string();
    let (name, input) = match item["type"].as_str()? {
        "commandExecution" => ("Bash".to_string(), json!({ "command": item["command"] })),
        "fileChange" => ("Edit".to_string(), json!({ "files": change_paths(item) })),
        "mcpToolCall" => (
            format!("{}/{}", item["server"].as_str()?, item["tool"].as_str()?),
            item["arguments"].clone(),
        ),
        "webSearch" => ("WebSearch".to_string(), json!({ "query": item["query"] })),
        "imageView" => ("ViewImage".to_string(), json!({ "path": item["path"] })),
        "imageGeneration" => ("GenerateImage".to_string(), json!({ "prompt": item["revisedPrompt"] })),
        _ => return None,
    };
    Some(AgentEvent::ToolCall { id, name, input })
}

fn item_completed(item: &Value) -> Option<AgentEvent> {
    let id = item["id"].as_str()?.to_string();
    match item["type"].as_str()? {
        "agentMessage" => Some(AgentEvent::Message { text: item["text"].as_str()?.to_string() }),
        // Only the summary: raw reasoning (`content`) is never kept.
        "reasoning" => {
            let text = item["summary"].as_array()?.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n");
            (!text.trim().is_empty()).then_some(AgentEvent::Thinking { text })
        }
        "commandExecution" => Some(AgentEvent::ToolResult {
            id,
            output: item["aggregatedOutput"].as_str().unwrap_or_default().to_string(),
            is_error: item["exitCode"].as_i64().is_some_and(|c| c != 0) || item["status"] == "failed",
            images: vec![],
        }),
        "fileChange" => Some(AgentEvent::ToolResult {
            id,
            output: change_paths(item).join("\n"),
            is_error: item["status"] != "completed",
            images: vec![],
        }),
        "mcpToolCall" => Some(AgentEvent::ToolResult {
            id,
            output: if item["error"].is_null() {
                item["result"]["content"].to_string()
            } else {
                error_message(&item["error"])
            },
            is_error: !item["error"].is_null(),
            images: vec![],
        }),
        "webSearch" => Some(AgentEvent::ToolResult { id, output: String::new(), is_error: false, images: vec![] }),
        "imageView" => {
            let path = item["path"].as_str()?;
            Some(AgentEvent::ToolResult { id, output: path.to_string(), is_error: false, images: image_refs(Some(path)) })
        }
        "imageGeneration" => Some(AgentEvent::ToolResult {
            id,
            output: item["revisedPrompt"].as_str().unwrap_or_default().to_string(),
            is_error: item["status"] == "failed" || !item["failure"].is_null(),
            images: image_refs(item["savedPath"].as_str()),
        }),
        _ => None,
    }
}

/// An image on disk as an `ImageRef`, if the extension is a supported image type.
fn image_refs(path: Option<&str>) -> Vec<ImageRef> {
    path.and_then(|p| {
        let media_type = crate::images::media_type_for_path(std::path::Path::new(p))?;
        Some(ImageRef { path: p.to_string(), media_type: media_type.to_string(), data: None })
    })
    .into_iter()
    .collect()
}

fn change_paths(item: &Value) -> Vec<String> {
    item["changes"]
        .as_array()
        .map(|cs| cs.iter().filter_map(|c| c["path"].as_str().map(String::from)).collect())
        .unwrap_or_default()
}

/// Codex wraps API errors as a JSON string in `message`; unwrap `detail` when present.
fn error_message(err: &Value) -> String {
    let msg = err["message"].as_str().unwrap_or("unknown error");
    serde_json::from_str::<Value>(msg)
        .ok()
        .and_then(|v| v["detail"].as_str().map(String::from))
        .unwrap_or_else(|| msg.to_string())
}

/// A failed turn's message, followed by what the user can do about the failures Orbit recognises.
fn turn_error(err: &Value) -> String {
    let message = error_message(err);
    match next_step(err["codexErrorInfo"].as_str(), &message) {
        Some(step) => format!("{message}\n{step}"),
        None => message,
    }
}

fn next_step(info: Option<&str>, message: &str) -> Option<&'static str> {
    let text = message.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if info == Some("usageLimitExceeded") || has(&["usage limit"]) {
        Some("Wait for the limit to reset, or switch this chat to another agent.")
    } else if info == Some("unauthorized") || has(&["401 unauthorized", "not logged in"]) {
        Some("Run `codex login` in a terminal, then send your message again.")
    } else if info == Some("contextWindowExceeded") {
        Some("Compact this chat or start a new session, then send your message again.")
    } else if has(&["no rollout found", "thread not found"]) {
        Some("Start a new session in this chat, then send your message again.")
    } else if has(&["model"]) && has(&["not supported", "does not exist", "not found"]) {
        Some("Choose another model for this chat, then send your message again.")
    } else {
        None
    }
}

fn failed_turn(error: String) -> AgentEvent {
    AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: true, error: Some(error), interrupted: false }
}

/// Codex `UserInput[]`: a text item (omitted when empty and there are images) plus one
/// `localImage` item per image.
fn user_input(text: &str, images: &[ImageRef]) -> Value {
    let mut items = Vec::new();
    if !text.is_empty() || images.is_empty() {
        items.push(json!({ "type": "text", "text": text, "text_elements": [] }));
    }
    items.extend(images.iter().map(|i| json!({ "type": "localImage", "path": i.path })));
    Value::Array(items)
}

enum Pending {
    Initialize,
    Thread,
    Turn,
    /// Keeps the message: a turn that ends while it is on the way refuses it.
    Steer(String, Vec<ImageRef>),
    RateLimits,
    Other,
}

struct Rpc {
    stdin: tokio::process::ChildStdin,
    next_id: u64,
    pending: HashMap<u64, Pending>,
}

impl Rpc {
    async fn write(&mut self, msg: Value) {
        let _ = self.stdin.write_all(format!("{msg}\n").as_bytes()).await;
        let _ = self.stdin.flush().await;
    }

    async fn request(&mut self, method: &str, params: Value, kind: Pending) {
        self.next_id += 1;
        self.pending.insert(self.next_id, kind);
        self.write(json!({ "id": self.next_id, "method": method, "params": params })).await;
    }
}

struct State {
    cfg: SessionConfig,
    thread_id: Option<String>,
    turn_id: Option<String>,
    /// A turn/start was sent but its id is not known yet.
    turn_starting: bool,
    /// Stop was pressed before the starting turn had an id.
    interrupt_pending: bool,
    /// Compaction was asked for before the thread was ready.
    compact_pending: bool,
    /// The thread could not be started, so the process is of no further use.
    start_failed: bool,
    /// Why it failed, for the turn that ends with it.
    queued_error: String,
    queued: Vec<(String, Vec<ImageRef>)>,
    parser: CodexParser,
    /// Paths of fileChange items by item id: the v2 file-change approval request carries only the id.
    file_items: HashMap<String, Vec<String>>,
    /// Approval answers coming back from the user (approvals mode), see `answer_approval`.
    answers: mpsc::UnboundedSender<Answered>,
}

/// An approval the user has decided, ready to be written back to Codex.
struct Answered {
    id: Value,
    method: String,
    decision: ApprovalDecision,
    /// The turn that asked.
    turn_id: Option<String>,
}

/// `codex app-server`, plus the built-in Ollama provider for a `local:<name>` model.
pub fn app_server_args(cfg: &SessionConfig) -> Vec<String> {
    let mut a = vec!["app-server".to_string()];
    a.extend(crate::mcp::codex_args(&cfg.mcp_servers));
    if cfg.model.as_deref().and_then(super::local_model).is_some() {
        a.extend(["-c".into(), "model_provider=\"ollama\"".into()]);
    }
    a
}

pub fn spawn(cfg: SessionConfig, sink: EventSink, mut rx: mpsc::UnboundedReceiver<Command>) -> anyhow::Result<()> {
    let mut cmd = process::command_via(&cfg.transport, "codex", &app_server_args(&cfg), &cfg.cwd)?;
    if let (Some(url), true) = (&cfg.local_url, cfg.model.as_deref().and_then(super::local_model).is_some()) {
        // Codex's built-in `ollama` provider defaults to localhost:11434; a custom URL goes via its env override.
        if url.trim_end_matches('/') != "http://localhost:11434" {
            cmd.env("CODEX_OSS_BASE_URL", format!("{}/v1", url.trim_end_matches('/')));
        }
    }
    let binary = (!cfg.transport.is_remote()).then(|| cmd.as_std().get_program().to_string_lossy().into_owned());
    let (mut child, tree) = process::spawn_tree(&mut cmd)?;
    let stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    #[cfg(all(test, windows))]
    let stdout = crate::agent_tests::stand_in_stdout(stdout);
    let mut stdout = BufReader::new(stdout).lines();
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
        let mut st = State { cfg, thread_id: None, turn_id: None, turn_starting: false, interrupt_pending: false, compact_pending: false, start_failed: false, queued_error: String::new(), queued: vec![], parser: CodexParser::default(), file_items: HashMap::new(), answers };
        let mut tail = Vec::new();
        // So an early exit says which binary it was (shows in the error turn and the transcript).
        if let Some(program) = binary {
            tail.push(format!("[orbit] codex binary: {program}"));
        }

        rpc.request(
            "initialize",
            json!({ "clientInfo": { "name": "orbit", "title": "Orbit", "version": env!("CARGO_PKG_VERSION") }, "capabilities": null }),
            Pending::Initialize,
        )
        .await;

        let mut stdout_open = true;
        // Set when stdout closes, so that other traffic can't put it off.
        let mut kill_at = tokio::time::Instant::now();
        let code = loop {
            tokio::select! {
                // Our own kill reports no code; a process ended by a signal still counts as a failure.
                status = child.wait() => break status.ok().map(|s| s.code().unwrap_or(-1)),
                Some(line) = err_rx.recv() => push_tail(&mut tail, line),
                line = stdout.next_line(), if stdout_open => match line {
                    Ok(Some(line)) => handle_line(&mut rpc, &mut st, &sink, &line).await,
                    Ok(None) => {
                        stdout_open = false;
                        kill_at = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                    }
                    // Not UTF-8: skip the line.
                    Err(_) => {}
                },
                // A process that closed its output but stays alive can never finish a turn.
                _ = tokio::time::sleep_until(kill_at), if !stdout_open => {
                    let _ = child.kill().await;
                    break Some(-1);
                }
                Some(done) = answered.recv() => answer_approval(&mut rpc, &mut st, done).await,
                cmd = rx.recv() => match cmd {
                    // Behind anything still waiting, so messages arrive in the order they were sent.
                    Some(Command::User { text, images }) if !st.queued.is_empty() => st.queued.push((text, images)),
                    Some(Command::User { text, images }) => send_user(&mut rpc, &mut st, text, images).await,
                    Some(Command::Compact) => compact(&mut rpc, &mut st).await,
                    Some(Command::Interrupt) => interrupt(&mut rpc, &mut st, &sink).await,
                    Some(Command::Shutdown) | None => {
                        let _ = child.kill().await;
                        break None;
                    }
                },
            }
            if st.start_failed {
                // Refuse further messages first, so the next one starts a fresh process.
                rx.close();
                let _ = child.kill().await;
                sink(failed_turn(std::mem::take(&mut st.queued_error)));
                break None;
            }
        };
        // The exit can be seen before the last lines are read, and they may end the turn.
        while code.is_some() && stdout_open {
            match tokio::time::timeout(std::time::Duration::from_millis(500), stdout.next_line()).await {
                Ok(Ok(Some(line))) => handle_line(&mut rpc, &mut st, &sink, &line).await,
                _ => break,
            }
        }
        while let Ok(Some(line)) = tokio::time::timeout(std::time::Duration::from_millis(500), err_rx.recv()).await {
            push_tail(&mut tail, line);
        }
        // Whatever the agent started goes with it, and before anyone is told it has gone.
        drop(tree);
        sink(AgentEvent::Exited { code, stderr: tail.join("\n") });
    });
    Ok(())
}

async fn handle_line(rpc: &mut Rpc, st: &mut State, sink: &EventSink, line: &str) {
    if let Ok(msg) = serde_json::from_str::<Value>(line) {
        handle_message(rpc, st, sink, msg).await;
    }
}

async fn compact(rpc: &mut Rpc, st: &mut State) {
    match &st.thread_id {
        Some(thread) => rpc.request("thread/compact/start", json!({ "threadId": thread }), Pending::Other).await,
        None => st.compact_pending = true,
    }
}

async fn interrupt(rpc: &mut Rpc, st: &mut State, sink: &EventSink) {
    let waiting = !st.queued.is_empty();
    // They are in the transcript, so say that Codex never got them.
    if waiting {
        sink(AgentEvent::Info { message: format!("Stopped before Codex received {}. Send again anything you still want done.", messages(st.queued.len())) });
    }
    st.queued.clear();
    if st.turn_id.is_some() {
        send_interrupt(rpc, st).await;
    } else if st.turn_starting {
        st.interrupt_pending = true;
    } else if st.thread_id.is_none() && waiting {
        // The message never reached Codex, so nothing else will end its turn.
        sink(AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: false, error: None, interrupted: true });
    }
}

fn messages(n: usize) -> String {
    if n == 1 { "your last message".into() } else { format!("your last {n} messages") }
}

async fn send_interrupt(rpc: &mut Rpc, st: &mut State) {
    if let (Some(thread), Some(turn)) = (&st.thread_id, &st.turn_id) {
        let params = json!({ "threadId": thread, "turnId": turn });
        st.interrupt_pending = false;
        rpc.request("turn/interrupt", params, Pending::Other).await;
    }
}

/// Codex keeps a turn's effort for the turns after it, and takes none when a thread starts.
fn turn_params(cfg: &SessionConfig, thread: &str, input: Value) -> Value {
    let mut params = json!({ "threadId": thread, "input": input });
    if let Some(effort) = &cfg.effort {
        params["effort"] = json!(effort);
    }
    params
}

async fn send_user(rpc: &mut Rpc, st: &mut State, text: String, images: Vec<ImageRef>) {
    let Some(thread) = st.thread_id.clone() else {
        st.queued.push((text, images));
        return;
    };
    match (&st.turn_id, st.turn_starting) {
        (Some(turn), _) => {
            let params = json!({ "threadId": thread, "input": user_input(&text, &images), "expectedTurnId": turn });
            rpc.request("turn/steer", params, Pending::Steer(text, images)).await;
        }
        (None, true) => st.queued.push((text, images)),
        (None, false) => {
            st.turn_starting = true;
            let params = turn_params(&st.cfg, &thread, user_input(&text, &images));
            rpc.request("turn/start", params, Pending::Turn).await;
        }
    }
}

async fn handle_message(rpc: &mut Rpc, st: &mut State, sink: &EventSink, msg: Value) {
    let method = msg["method"].as_str();
    match (msg.get("id").filter(|id| !id.is_null()), method) {
        // Server -> client request (approvals, user input). In approvals mode the approval requests
        // go to the gate; everything else, and every request when unattended, is accepted.
        (Some(id), Some(method)) => {
            let approval = matches!(method, "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "execCommandApproval" | "applyPatchApproval");
            if !approval {
                // Never "accept" something Orbit does not understand.
                rpc.write(json!({ "id": id, "error": { "code": -32601, "message": format!("Orbit does not support {method}") } })).await;
                return;
            }
            let Some(gate) = st.cfg.approvals.clone().filter(|_| !st.cfg.readonly) else {
                rpc.write(json!({ "id": id, "result": { "decision": "accept" } })).await;
                return;
            };
            match parse_approval_request(method, &msg["params"], &st.file_items) {
                Some(ask) => {
                    let (id, answers, turn_id) = (id.clone(), st.answers.clone(), st.turn_id.clone());
                    tokio::spawn(async move {
                        let decision = gate(ApprovalRequest { tool: ask.tool, input: ask.input, unclear: None }).await;
                        let _ = answers.send(Answered { id, method: ask.method, decision, turn_id });
                    });
                }
                // Input to an already approved terminal is never asked about.
                None if msg["params"]["kind"] == "writeStdin" => rpc.write(json!({ "id": id, "result": { "decision": "accept" } })).await,
                // Unreadable, so it cannot be shown to the user.
                None => rpc.write(json!({ "id": id, "result": approval_result(method, &ApprovalDecision::Deny(None)) })).await,
            }
        }
        // Response to one of our requests.
        (Some(id), None) => {
            let kind = id.as_u64().and_then(|i| rpc.pending.remove(&i)).unwrap_or(Pending::Other);
            if let Some(err) = msg.get("error") {
                match kind {
                    Pending::Initialize | Pending::Thread => {
                        let step = next_step(None, &error_message(err)).unwrap_or("Send your message again to retry.");
                        st.queued_error = format!("Codex could not start: {}\n{step}", error_message(err));
                        st.start_failed = true;
                    }
                    Pending::Turn => {
                        st.turn_starting = false;
                        st.interrupt_pending = false;
                        let mut error = turn_error(err);
                        // The refused message is reported by the error itself; these were waiting behind it.
                        if !st.queued.is_empty() {
                            error.push_str(&format!("\nCodex also never received {}. Send again anything you still want done.", messages(st.queued.len())));
                        }
                        st.queued.clear();
                        sink(failed_turn(error));
                    }
                    Pending::Steer(text, images) => {
                        st.queued.push((text, images));
                        if error_message(err).contains("no active turn") {
                            st.turn_id = None;
                        }
                        if st.turn_id.is_none() {
                            flush_queue(rpc, st).await;
                        }
                    }
                    // Accounts without plan limits (an API key) refuse this; nothing is wrong.
                    Pending::RateLimits => {}
                    Pending::Other => sink(AgentEvent::Error { message: error_message(err) }),
                }
                return;
            }
            let result = &msg["result"];
            match kind {
                Pending::Initialize => {
                    rpc.write(json!({ "method": "initialized" })).await;
                    let mut params = json!({
                        "cwd": st.cfg.cwd.display().to_string(),
                        "approvalPolicy": approval_policy(&st.cfg),
                        "sandbox": if st.cfg.readonly { SANDBOX_READONLY } else { st.cfg.sandbox.as_str() },
                        "persistExtendedHistory": false,
                    });
                    if let Some(model) = &st.cfg.model {
                        params["model"] = json!(super::local_model(model).unwrap_or(model));
                    }
                    if let Some(text) = &st.cfg.instructions {
                        params["developerInstructions"] = json!(text);
                    }
                    if let Some(id) = &st.cfg.resume {
                        params["threadId"] = json!(id);
                        rpc.request("thread/resume", params, Pending::Thread).await;
                    } else {
                        params["experimentalRawEvents"] = json!(false);
                        rpc.request("thread/start", params, Pending::Thread).await;
                    }
                }
                Pending::Thread => {
                    let id = result["thread"]["id"].as_str().unwrap_or_default().to_string();
                    st.thread_id = Some(id.clone());
                    st.parser.model = result["model"].as_str().map(String::from);
                    sink(AgentEvent::SessionStarted { session_id: id, model: result["model"].as_str().map(String::from) });
                    rpc.request("account/rateLimits/read", json!({}), Pending::RateLimits).await;
                    if std::mem::take(&mut st.compact_pending) {
                        compact(rpc, st).await;
                    }
                    flush_queue(rpc, st).await;
                }
                Pending::Turn => {
                    st.turn_starting = false;
                    if let Some(id) = result["turn"]["id"].as_str() {
                        st.turn_id = Some(id.to_string());
                    }
                    if st.interrupt_pending {
                        send_interrupt(rpc, st).await;
                    }
                    flush_queue(rpc, st).await;
                }
                Pending::RateLimits => {
                    if let Some(limits) = parse_rate_limits(result) {
                        sink(AgentEvent::RateLimits(limits));
                    }
                }
                Pending::Steer(..) | Pending::Other => {}
            }
        }
        // Notification.
        (None, Some(method)) => {
            let params = &msg["params"];
            if matches!(method, "item/started" | "item/fileChange/patchUpdated") {
                let item = if method == "item/started" { &params["item"] } else { params };
                let id = if method == "item/started" { item["id"].as_str() } else { params["itemId"].as_str() };
                if let (Some(id), true) = (id, method != "item/started" || item["type"] == "fileChange") {
                    st.file_items.insert(id.to_string(), change_paths(item));
                }
            }
            match method {
                "turn/started" => st.turn_id = params["turn"]["id"].as_str().map(String::from),
                "turn/completed" => {
                    st.turn_id = None;
                    st.file_items.clear();
                }
                _ => {}
            }
            for ev in st.parser.parse(method, params) {
                sink(ev);
            }
            if method == "turn/completed" {
                flush_queue(rpc, st).await;
            }
        }
        (None, None) => {}
    }
}

/// Writes the user's decision back to Codex. A denial with a note also steers the turn with it,
/// since Codex's `decline` carries no text.
async fn answer_approval(rpc: &mut Rpc, st: &mut State, done: Answered) {
    rpc.write(json!({ "id": done.id, "result": approval_result(&done.method, &done.decision) })).await;
    // Only into the turn that asked: once it is over, steering would start a turn nobody asked for.
    if st.turn_id.is_none() || st.turn_id != done.turn_id {
        return;
    }
    if let ApprovalDecision::Deny(Some(note)) = done.decision {
        send_user(rpc, st, format!("The user did not approve that action: {note}"), vec![]).await;
    }
}

/// Sends queued messages: the first starts a turn, the rest steer it once its id is known.
async fn flush_queue(rpc: &mut Rpc, st: &mut State) {
    while !st.queued.is_empty() && !st.turn_starting {
        let (text, images) = st.queued.remove(0);
        send_user(rpc, st, text, images).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approval_fixture() -> Vec<(String, Value)> {
        // Synthetic, built from codex-cli 0.163.0 app-server generate-ts: ServerRequest.ts,
        // v2/CommandExecutionRequestApprovalParams.ts, v2/FileChangeRequestApprovalParams.ts,
        // ExecCommandApprovalParams.ts, ApplyPatchApprovalParams.ts.
        include_str!("../../tests/fixtures/codex_approvals_synthetic.jsonl")
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .map(|v| (v["method"].as_str().unwrap().to_string(), v["params"].clone()))
            .collect()
    }

    #[test]
    fn reasoning_keeps_only_the_summary() {
        let item = json!({ "id": "r1", "type": "reasoning", "summary": ["Read the test.", "Then fix it."], "content": ["raw"] });
        assert_eq!(item_completed(&item), Some(AgentEvent::Thinking { text: "Read the test.\n\nThen fix it.".into() }));
        assert_eq!(item_completed(&json!({ "id": "r2", "type": "reasoning", "summary": [], "content": ["raw"] })), None);
    }

    #[test]
    fn turn_start_carries_effort_only_when_set() {
        let mut cfg = cfg_with(false, false);
        assert!(turn_params(&cfg, "t", json!([])).get("effort").is_none());
        cfg.effort = Some("xhigh".into());
        assert_eq!(turn_params(&cfg, "t", json!([])), json!({ "threadId": "t", "input": [], "effort": "xhigh" }));
    }

    fn cfg_with(approvals: bool, readonly: bool) -> SessionConfig {
        SessionConfig {
            kind: super::super::AgentKind::Codex, cwd: ".".into(), model: None, effort: None, resume: None,
            plugin_dirs: vec![], add_dirs: vec![], instructions: None, own_mcp_only: false, readonly, plan_only: false,
            permission_mode: "bypassPermissions".into(), sandbox: "danger-full-access".into(), local_url: None, transport: Default::default(),
            mcp_servers: vec![], mcp_config: None,
            approvals: approvals.then(|| -> super::super::ApprovalGate { std::sync::Arc::new(|_| Box::pin(async { ApprovalDecision::Allow })) }),
        }
    }

    #[test]
    fn approval_policy_is_never_unless_approvals_gate_the_session() {
        assert_eq!(approval_policy(&cfg_with(false, false)), "never");
        assert_eq!(approval_policy(&cfg_with(false, true)), "never");
        assert_eq!(approval_policy(&cfg_with(true, false)), "untrusted");
        // Read-only keeps today's setup even if a gate were present.
        assert_eq!(approval_policy(&cfg_with(true, true)), "never");
        // The app-server arguments are the same either way.
        assert_eq!(app_server_args(&cfg_with(true, false)), app_server_args(&cfg_with(false, false)));
        assert_eq!(app_server_args(&cfg_with(false, false)), vec!["app-server".to_string()]);
    }

    #[test]
    fn approval_requests_normalize_to_tool_calls() {
        let mut items = HashMap::new();
        let mut asks = vec![];
        for (method, params) in approval_fixture() {
            if method == "item/started" {
                items.insert(params["item"]["id"].as_str().unwrap().to_string(), change_paths(&params["item"]));
            } else {
                let ask = parse_approval_request(&method, &params, &items).map(|a| (a.tool, a.input));
                asks.push((method, ask));
            }
        }
        assert_eq!(asks[0], ("item/commandExecution/requestApproval".into(), Some(("Bash".into(), json!({ "command": "git push --force origin main", "cwd": r"C:\work\repo" })))));
        // Input written to an existing terminal is never asked about.
        assert_eq!(asks[1], ("item/commandExecution/requestApproval".into(), None));
        // The v2 file-change request has only the item id; the paths come from item/started.
        assert_eq!(asks[2].1, Some(("Edit".into(), json!({ "files": [r"C:\Temp\out.txt", "src/a.rs"] }))));
        let legacy_exec = asks[3].1.clone().unwrap();
        assert_eq!(legacy_exec.0, "Bash");
        assert_eq!(legacy_exec.1["command"], r"powershell.exe -Command Remove-Item -Recurse -Force C:\Temp\x");
        assert_eq!(asks[4].1, Some(("Edit".into(), json!({ "files": [r"C:\Temp\patched.txt"] }))));
        // User-input and other server requests are not approvals.
        assert_eq!(asks[5], ("item/tool/requestUserInput".into(), None));
    }

    #[test]
    fn approval_results_use_each_methods_decision_type() {
        let deny = ApprovalDecision::Deny(None);
        assert_eq!(approval_result("item/commandExecution/requestApproval", &ApprovalDecision::Allow), json!({ "decision": "accept" }));
        assert_eq!(approval_result("item/fileChange/requestApproval", &deny), json!({ "decision": "decline" }));
        assert_eq!(approval_result("execCommandApproval", &ApprovalDecision::Allow), json!({ "decision": "approved" }));
        assert_eq!(
            approval_result("applyPatchApproval", &ApprovalDecision::Deny(Some("no".into()))),
            json!({ "decision": { "denied": { "rejection": "no" } } })
        );
        assert_eq!(approval_result("execCommandApproval", &deny)["decision"]["denied"]["rejection"], "The user denied this action");
    }

    #[test]
    fn user_input_has_local_images() {
        let img = ImageRef { path: "/h/images/w/ab.png".into(), media_type: "image/png".into(), data: None };
        assert_eq!(
            user_input("look", std::slice::from_ref(&img)),
            json!([{"type":"text","text":"look","text_elements":[]},{"type":"localImage","path":"/h/images/w/ab.png"}])
        );
        assert_eq!(user_input("", &[img]), json!([{"type":"localImage","path":"/h/images/w/ab.png"}]));
        assert_eq!(user_input("hi", &[]), json!([{"type":"text","text":"hi","text_elements":[]}]));
    }

    #[test]
    fn image_view_item_maps_to_tool_call_and_result() {
        let item = json!({ "type": "imageView", "id": "iv1", "path": "/w/shot.png" });
        assert_eq!(item_started(&item), Some(AgentEvent::ToolCall { id: "iv1".into(), name: "ViewImage".into(), input: json!({"path":"/w/shot.png"}) }));
        assert_eq!(item_completed(&item), Some(AgentEvent::ToolResult {
            id: "iv1".into(),
            output: "/w/shot.png".into(),
            is_error: false,
            images: vec![ImageRef { path: "/w/shot.png".into(), media_type: "image/png".into(), data: None }],
        }));
    }

    #[test]
    fn file_change_patch_updated_draft() {
        // Hand-written from FileChangePatchUpdatedNotification; no recorded Codex stream exists.
        let params = json!({
            "threadId":"thread-1", "turnId":"turn-1", "itemId":"edit-1",
            "changes":[
                {"path":"src/main.rs","kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-old\n+new"},
                {"path":"poem.txt","kind":{"type":"add"},"diff":"+hello"}
            ]
        });
        let events = CodexParser::default().parse("item/fileChange/patchUpdated", &params);
        assert_eq!(events, vec![AgentEvent::ToolDraft {
            id: "edit-1".into(), name: "Edit".into(),
            input: json!({"files":["src/main.rs","poem.txt"],"changes":params["changes"]}),
        }]);
        assert!(!events[0].is_persistent());
        let wire = serde_json::to_value(&events[0]).unwrap();
        assert_eq!(wire["type"], "toolDraft");
        assert_eq!(serde_json::from_value::<AgentEvent>(wire).unwrap(), events[0]);
        let final_call = item_started(&json!({"id":"edit-1","type":"fileChange","changes":params["changes"]})).unwrap();
        assert!(final_call.is_persistent());
        assert!(matches!(final_call, AgentEvent::ToolCall { input, .. } if input["files"] == json!(["src/main.rs","poem.txt"])));
        assert!(!AgentEvent::TextDelta { text:"hi".into() }.is_persistent());
    }

    #[test]
    fn plan_updates_normalize_generated_protocol() {
        // Synthetic, built from codex-cli 0.163.0 app-server generate-ts:
        // v2/TurnPlanUpdatedNotification.ts, TurnPlanStep.ts, TurnPlanStepStatus.ts.
        let events = parse_fixture("codex_plan_synthetic.jsonl");
        assert_eq!(events.len(), 2);
        let wire = serde_json::to_value(&events[0]).unwrap();
        assert_eq!(wire, json!({"type":"plan","explanation":"Verify the change","items":[
            {"text":"Inspect code","status":"done"},
            {"text":"Write tests","status":"inProgress"},
            {"text":"Run checks","status":"pending"}
        ]}));
        assert!(events[0].is_persistent());
        assert_eq!(serde_json::from_value::<AgentEvent>(wire).unwrap(), events[0]);
        assert_eq!(events[1], AgentEvent::Plan { items: vec![], explanation: None });
    }

    #[test]
    fn mcp_overrides_are_passed_even_for_readonly_sessions() {
        let server: crate::mcp::McpServer = serde_json::from_value(json!({
            "id":"one", "name":"docs", "transport":"http", "url":"https://example.com/mcp", "enabled":true
        })).unwrap();
        let cfg = SessionConfig {
            kind: super::super::AgentKind::Codex, cwd: ".".into(), model: None, effort: None, resume: None,
            plugin_dirs: vec![], add_dirs: vec![], instructions: None, own_mcp_only: false, readonly: true, plan_only: false,
            permission_mode: "bypassPermissions".into(), sandbox: "danger-full-access".into(), local_url: None, transport: Default::default(), approvals: None,
            mcp_servers: vec![server.clone()], mcp_config: None,
        };
        let mut expected = vec!["app-server".to_string()];
        expected.extend(crate::mcp::codex_args(&[server]));
        assert_eq!(app_server_args(&cfg), expected);
        assert_eq!(app_server_args(&SessionConfig { readonly: false, ..cfg }), expected);
    }

    fn parse_fixture(name: &str) -> Vec<AgentEvent> {
        let mut parser = CodexParser::default();
        let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(path)
            .unwrap()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|m| m.get("id").is_none())
            .flat_map(|m| parser.parse(m["method"].as_str().unwrap_or_default(), &m["params"]))
            .collect()
    }

    #[test]
    fn account_rate_limits_from_generated_protocol_fixture() {
        // Synthetic, not a real recording: built strictly from codex-cli 0.163.0
        // `codex app-server generate-ts` v2 AccountRateLimitsUpdatedNotification,
        // GetAccountRateLimitsResponse, RateLimitSnapshot and RateLimitWindow types.
        let source = include_str!("../../tests/fixtures/codex_rate_limits.jsonl");
        let messages: Vec<Value> = source.lines().map(|s| serde_json::from_str(s).unwrap()).collect();
        let events = parse_fixture("codex_rate_limits.jsonl");
        assert_eq!(events.len(), 2);
        let AgentEvent::RateLimits(limits) = &events[0] else { panic!("rate limits"); };
        assert_eq!(limits, &RateLimits {
            agent: AgentKind::Codex,
            windows: vec![
                LimitWindow { kind: "fiveHour".into(), used_percent: 88.0, resets_at: Some(1791520200) },
                LimitWindow { kind: "weekly".into(), used_percent: 31.0, resets_at: Some(1791594000) },
            ],
            status: None,
        });
        // The read response passes through exactly the same normalization path.
        assert_eq!(parse_rate_limits(&messages[2]["result"]).as_ref(), Some(limits));
        let AgentEvent::RateLimits(sparse) = &events[1] else { panic!("rate limits"); };
        assert_eq!(sparse.windows, vec![LimitWindow { kind: "weekly".into(), used_percent: 32.0, resets_at: None }]);
        assert!(parse_rate_limits(&json!({})).is_none());
    }

    #[test]
    fn rate_limit_unknown_durations_and_bounds() {
        let limits = parse_rate_limits(&json!({ "rateLimits": {
            "primary": { "usedPercent": 120, "windowDurationMins": 60, "resetsAt": null },
            "secondary": { "usedPercent": -3, "windowDurationMins": null, "resetsAt": null },
        }})).unwrap();
        assert_eq!(limits.windows, vec![
            LimitWindow { kind: "60Minutes".into(), used_percent: 100.0, resets_at: None },
            LimitWindow { kind: "secondary".into(), used_percent: 0.0, resets_at: None },
        ]);
    }

    #[test]
    fn usage_turn_reports_tokens_and_context() {
        // Recorded from codex-cli 0.162 (`Reply with: pong`). inputTokens (20235) includes the
        // 13440 cached tokens, which we report separately.
        let mut parser = CodexParser { model: Some("gpt-6.1-sol".into()), ..Default::default() };
        let path = format!("{}/tests/fixtures/codex_usage_turn.jsonl", env!("CARGO_MANIFEST_DIR"));
        let evs: Vec<AgentEvent> = std::fs::read_to_string(path)
            .unwrap()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|m| m.get("id").is_none())
            .flat_map(|m| parser.parse(m["method"].as_str().unwrap(), &m["params"]))
            .collect();
        let n = evs.len();
        assert_eq!(
            evs[n - 2],
            AgentEvent::Usage {
                input_tokens: 20235 - 13440,
                output_tokens: 5,
                cache_read_tokens: 13440,
                cache_write_tokens: 0,
                context_tokens: Some(20240),
                context_window: Some(258_400),
                cost_usd: None,
                model: Some("gpt-6.1-sol".into()),
            }
        );
        assert!(matches!(evs[n - 1], AgentEvent::TurnCompleted { is_error: false, .. }));
        assert!(evs.contains(&AgentEvent::Message { text: "pong".into() }));
    }

    #[test]
    fn usage_sums_api_calls_within_a_turn() {
        let mut p = CodexParser::default();
        p.parse("turn/started", &json!({}));
        let upd = |input: u64, cached: u64, out: u64| {
            json!({ "tokenUsage": { "last": { "totalTokens": input + out, "inputTokens": input, "cachedInputTokens": cached,
                "cacheWriteInputTokens": 0, "outputTokens": out }, "modelContextWindow": 1000 } })
        };
        p.parse("thread/tokenUsage/updated", &upd(100, 40, 10));
        p.parse("thread/tokenUsage/updated", &upd(150, 100, 20));
        let evs = p.parse("turn/completed", &json!({ "turn": { "status": "completed" } }));
        assert!(matches!(
            evs[0],
            AgentEvent::Usage {
                input_tokens: 110, output_tokens: 30, cache_read_tokens: 140, context_tokens: Some(170), ..
            }
        ));
    }

    /// Drives the real `codex` binary through handshake + one turn: `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn live_codex_session_round_trip() {
        let dir = std::env::temp_dir().join("orbit_codex_live");
        std::fs::create_dir_all(&dir).unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let cfg = SessionConfig { kind: super::super::AgentKind::Codex, cwd: dir, model: None, effort: None, resume: None, plugin_dirs: vec![], add_dirs: vec![], instructions: None, own_mcp_only: false, readonly: false, plan_only: false, permission_mode: "bypassPermissions".into(), sandbox: "danger-full-access".into(), mcp_servers: vec![], mcp_config: None, local_url: None, transport: Default::default(), approvals: None };
        let handle = super::super::spawn(cfg, 0, std::sync::Arc::new(move |ev| { let _ = tx.send(ev); })).unwrap();
        handle.send(Command::User { text: "Reply with the single word: pong".into(), images: vec![] });
        let mut seen = Vec::new();
        let done = tokio::time::timeout(std::time::Duration::from_secs(120), async {
            while let Some(ev) = rx.recv().await {
                let end = matches!(ev, AgentEvent::TurnCompleted { .. } | AgentEvent::Exited { .. });
                seen.push(ev);
                if end { break; }
            }
        })
        .await;
        handle.send(Command::Shutdown);
        eprintln!("{seen:#?}");
        assert!(done.is_ok(), "timed out");
        assert!(matches!(seen.first(), Some(AgentEvent::SessionStarted { .. })));
        assert!(seen.iter().any(|e| matches!(e, AgentEvent::TurnCompleted { is_error: false, .. })));
        assert!(seen.iter().any(|e| matches!(e, AgentEvent::Message { .. })));
    }

    /// Sends a red PNG to the real `codex` binary and expects it to name the colour:
    /// `cargo test -- --ignored live_codex_image_attachment`.
    #[tokio::test]
    #[ignore]
    async fn live_codex_image_attachment() {
        use base64::Engine;
        let dir = std::env::temp_dir().join("orbit_codex_image_attachment");
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("red.png");
        std::fs::write(&png, base64::engine::general_purpose::STANDARD.decode(crate::images::RED_PNG_B64).unwrap()).unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let cfg = SessionConfig { kind: super::super::AgentKind::Codex, cwd: dir, model: None, effort: None, resume: None, plugin_dirs: vec![], add_dirs: vec![], instructions: None, own_mcp_only: false, readonly: false, plan_only: false, permission_mode: "bypassPermissions".into(), sandbox: "danger-full-access".into(), mcp_servers: vec![], mcp_config: None, local_url: None, transport: Default::default(), approvals: None };
        let handle = super::super::spawn(cfg, 0, std::sync::Arc::new(move |ev| { let _ = tx.send(ev); })).unwrap();
        handle.send(Command::User {
            text: "What colour is this image? One word.".into(),
            images: vec![ImageRef { path: png.to_string_lossy().to_string(), media_type: "image/png".into(), data: None }],
        });
        let mut seen = Vec::new();
        let done = tokio::time::timeout(std::time::Duration::from_secs(180), async {
            while let Some(ev) = rx.recv().await {
                let end = matches!(ev, AgentEvent::TurnCompleted { .. } | AgentEvent::Exited { .. });
                seen.push(ev);
                if end { break; }
            }
        })
        .await;
        handle.send(Command::Shutdown);
        eprintln!("{seen:#?}");
        assert!(done.is_ok(), "timed out");
        assert!(seen.iter().any(|e| matches!(e, AgentEvent::TurnCompleted { is_error: false, .. })), "turn failed");
        assert!(seen.iter().any(|e| matches!(e, AgentEvent::Message { text } if text.to_lowercase().contains("red"))), "no message naming red");
    }

    #[test]
    fn model_error_is_a_failed_turn_with_readable_message() {
        // Recorded from a real codex-cli 0.107 run.
        let evs = parse_fixture("codex_model_error.jsonl");
        assert_eq!(evs.first(), Some(&AgentEvent::TurnStarted));
        match evs.last() {
            Some(AgentEvent::TurnCompleted { is_error: true, error: Some(e), .. }) => {
                assert!(e.starts_with("The 'gpt-6.1-sol' model is not supported"), "{e}")
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn tool_turn_maps_commands_files_and_messages() {
        let evs = parse_fixture("codex_tool_turn.jsonl");
        assert!(evs.contains(&AgentEvent::ToolCall {
            id: "call_1".into(),
            name: "Bash".into(),
            input: json!({ "command": "cat a.txt" })
        }));
        assert!(evs.contains(&AgentEvent::ToolResult { id: "call_1".into(), output: "hello world\n".into(), is_error: false, images: vec![] }));
        assert!(evs.contains(&AgentEvent::ToolResult { id: "patch_1".into(), output: "b.txt".into(), is_error: false, images: vec![] }));
        assert!(evs.contains(&AgentEvent::TextDelta { text: "Done".into() }));
        assert!(evs.contains(&AgentEvent::Message { text: "Done: read a.txt and created b.txt.".into() }));
        assert!(matches!(evs.last(), Some(AgentEvent::TurnCompleted { is_error: false, .. })));
    }
}
