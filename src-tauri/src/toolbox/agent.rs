//! One-shot, enforced read-only model calls for the planner and the review lanes. Claude runs with
//! only Read, Grep and Glob (`simplify::readonly_analysis`); Codex runs in its read-only sandbox.
//! Neither writes into the workspace's chat. Dropping the call ends the agent process.
use crate::agent::{self, AgentEvent, AgentKind, Command, SessionConfig, SessionHandle};
use crate::AppState;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, OwnedRwLockReadGuard, RwLock};

/// Longest one call may take.
const CALL_LIMIT: Duration = Duration::from_secs(15 * 60);

#[derive(Debug)]
pub struct Reply {
    pub text: String,
    pub tokens: u64,
}

/// A failed call still reports what it spent.
#[derive(Debug)]
pub struct CallError {
    pub message: String,
    pub tokens: u64,
}

fn fail(message: impl std::fmt::Display) -> CallError {
    CallError { message: message.to_string(), tokens: 0 }
}

/// Longest a run waits for the processes of its one-shot calls to go.
const EXIT_LIMIT: Duration = Duration::from_secs(10);

/// The processes of a run's one-shot calls. Stopping drops the call at once; its process takes a
/// moment longer, and teardown and rollback must not start before it has gone.
#[derive(Clone, Default)]
pub struct Calls(Arc<RwLock<()>>);

impl Calls {
    /// Kept for as long as one call's process lives.
    async fn hold(&self) -> OwnedRwLockReadGuard<()> {
        self.0.clone().read_owned().await
    }

    /// Waits, a bounded time, until no call has a process left.
    pub async fn gone(&self) {
        if tokio::time::timeout(EXIT_LIMIT, self.0.write()).await.is_err() {
            eprintln!("a toolbox agent process was still running after {}s", EXIT_LIMIT.as_secs());
        }
    }
}

/// A Codex session for one call. Dropping it, finished or stopped, ends its process tree.
struct Session(Option<(SessionHandle, OwnedRwLockReadGuard<()>)>);

impl Session {
    fn send(&self, cmd: Command) {
        if let Some((handle, _)) = &self.0 {
            handle.send(cmd);
        }
    }

    fn end(&mut self) -> Option<tauri::async_runtime::JoinHandle<()>> {
        let (handle, hold) = self.0.take()?;
        Some(tauri::async_runtime::spawn(async move {
            handle.shutdown().await;
            drop(hold);
        }))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.end();
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn ask(state: &AppState, cwd: &Path, kind: AgentKind, model: Option<&str>, effort: Option<&str>, prompt: &str, schema: &Value, calls: &Calls) -> Result<Reply, CallError> {
    let result = match kind {
        AgentKind::Claude => claude(state, cwd, model, effort, prompt, schema, calls).await,
        AgentKind::Codex => codex(state, cwd, model, effort, prompt, calls).await,
        other => Err(fail(format!("Agent Toolbox can't use {} yet.", other.provider().name))),
    };
    if model.and_then(agent::local_model).is_none() {
        crate::signin::note(&state.home, kind, result.as_ref().map(drop).map_err(|e| e.message.as_str()));
    }
    result
}

#[allow(clippy::too_many_arguments)]
async fn claude(state: &AppState, cwd: &Path, model: Option<&str>, effort: Option<&str>, prompt: &str, schema: &Value, calls: &Calls) -> Result<Reply, CallError> {
    let model = model.map(String::from).unwrap_or_else(|| state.settings().review_model);
    let effort = agent::models::effort_to_send(AgentKind::Claude, Some(&model), effort);
    let hold = calls.hold().await;
    let stdout = tokio::time::timeout(CALL_LIMIT, crate::simplify::readonly_analysis(cwd, &model, effort.as_deref(), prompt, &schema.to_string(), hold))
        .await
        .map_err(|_| fail("Claude took too long"))?
        .map_err(fail)?;
    let envelope: Value = serde_json::from_str(&stdout).map_err(|e| fail(format!("Claude returned something unreadable: {e}")))?;
    let used = &envelope["usage"];
    let tokens = ["input_tokens", "output_tokens", "cache_creation_input_tokens"].iter().filter_map(|k| used[k].as_u64()).sum();
    if envelope["is_error"] == true {
        return Err(CallError { message: envelope["result"].as_str().unwrap_or("Claude failed").to_string(), tokens });
    }
    let text = match envelope.get("structured_output").filter(|v| v.is_object()) {
        Some(v) => v.to_string(),
        None => envelope["result"].as_str().unwrap_or_default().to_string(),
    };
    Ok(Reply { text, tokens })
}

async fn codex(state: &AppState, cwd: &Path, model: Option<&str>, effort: Option<&str>, prompt: &str, calls: &Calls) -> Result<Reply, CallError> {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let cfg = SessionConfig {
        approvals: None,
        mcp_servers: vec![],
        mcp_config: None,
        kind: AgentKind::Codex,
        cwd: cwd.to_path_buf(),
        model: model.map(String::from),
        effort: agent::models::effort_to_send(AgentKind::Codex, model, effort),
        resume: None,
        plugin_dirs: vec![],
        add_dirs: vec![],
        instructions: Some(crate::simplify::READ_ONLY_ROLE.into()),
        own_mcp_only: false,
        readonly: true, plan_only: false,
        permission_mode: "default".into(),
        sandbox: "read-only".into(),
        local_url: Some(state.settings().ollama_url()),
        transport: Default::default(),
    };
    let sink = Arc::new(move |ev| {
        let _ = tx.send(ev);
    });
    let hold = calls.hold().await;
    let mut session = Session(Some((agent::spawn(cfg, agent::next_generation(), sink).map_err(fail)?, hold)));
    session.send(Command::User { text: prompt.to_string(), images: vec![] });
    let (mut text, mut tokens) = (String::new(), 0u64);
    let turn = async {
        while let Some(ev) = rx.recv().await {
            match ev {
                AgentEvent::Message { text: t } if !t.trim().is_empty() => text = t,
                AgentEvent::Usage { input_tokens, output_tokens, cache_write_tokens, .. } => {
                    tokens = tokens.saturating_add(input_tokens).saturating_add(output_tokens).saturating_add(cache_write_tokens)
                }
                AgentEvent::TurnCompleted { is_error, error, interrupted, .. } => {
                    return match is_error || interrupted {
                        true => Err(error.unwrap_or_else(|| "Codex did not finish".into())),
                        false => Ok(()),
                    };
                }
                AgentEvent::Exited { stderr, .. } => return Err(format!("Codex exited early. {}", stderr.lines().last().unwrap_or_default())),
                _ => {}
            }
        }
        Err("Codex stopped answering".into())
    };
    let ended = tokio::time::timeout(CALL_LIMIT, turn).await.unwrap_or_else(|_| Err("Codex took too long".into()));
    // Gone before the caller compares the worktree.
    if let Some(closing) = session.end() {
        let _ = closing.await;
    }
    match ended {
        Ok(()) => Ok(Reply { text, tokens }),
        Err(message) => Err(CallError { message, tokens }),
    }
}

/// The JSON object in a reply, with or without prose or a code fence around it.
pub fn json_object(text: &str) -> Result<Value, String> {
    let text = text.trim();
    if let Ok(v @ Value::Object(_)) = serde_json::from_str(text) {
        return Ok(v);
    }
    let (Some(start), Some(end)) = (text.find('{'), text.rfind('}')) else { return Err("the reply has no JSON object".into()) };
    if end < start {
        return Err("the reply has no JSON object".into());
    }
    match serde_json::from_str(&text[start..=end]) {
        Ok(v @ Value::Object(_)) => Ok(v),
        Ok(_) => Err("the reply is not a JSON object".into()),
        Err(e) => Err(format!("the reply is not valid JSON: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn waiting_for_calls_lasts_as_long_as_their_processes() {
        let calls = Calls::default();
        let (one, two) = (calls.hold().await, calls.hold().await);
        let waiting = tokio::spawn({
            let calls = calls.clone();
            async move { calls.gone().await }
        });
        drop(one);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!waiting.is_finished());
        drop(two);
        waiting.await.unwrap();
    }
}
