//! Codex turns through `send`, the real adapter and `on_agent_event`, against the fake app-server.
use super::{node_present, Rig};
use crate::agent::AgentEvent;
use serde_json::json;

macro_rules! rig {
    () => {{
        if !node_present() {
            return;
        }
        Rig::new(true)
    }};
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_replies_then_a_model_change_resumes_the_same_thread() {
    let rig = rig!();
    rig.send("hello");
    assert_eq!(rig.turn_end(1).await, (false, String::new(), false));
    rig.message("Reply to: hello").await;
    let events = rig.events();
    assert!(events.iter().any(|e| matches!(e, AgentEvent::TextDelta { text } if text.contains("hello"))));
    assert!(events.iter().any(|e| matches!(e, AgentEvent::Usage { input_tokens: 60, cache_read_tokens: 40, output_tokens: 5, context_window: Some(1000), .. })), "{events:#?}");
    let ws = rig.workspace();
    assert_eq!(ws.status, "done");
    let thread = ws.agent_session_id.clone().expect("the thread is remembered");
    assert_eq!(rig.requests("thread/start").len(), 1);

    crate::change_workspace_model(rig.handle(), rig.state_of(), rig.ws.clone(), Some("gpt-other".into()), None).unwrap();
    rig.send("again");
    assert!(!rig.turn_end(2).await.0);
    let resumed = rig.requests("thread/resume");
    assert_eq!((resumed.len(), &resumed[0]["threadId"], &resumed[0]["model"]), (1, &json!(thread), &json!("gpt-other")));
    assert!(rig.events().iter().any(|e| matches!(e, AgentEvent::SessionStarted { session_id, model: Some(m) } if *session_id == thread && m == "gpt-other")));
    assert_eq!(rig.pids().len(), 2);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn commands_and_file_edits_become_tool_events() {
    let rig = rig!();
    rig.send("fake:tools");
    assert!(!rig.turn_end(1).await.0);
    let tools: Vec<String> = rig
        .events()
        .into_iter()
        .filter_map(|e| match e {
            AgentEvent::ToolCall { id, name, .. } => Some(format!("call {id} {name}")),
            AgentEvent::ToolDraft { id, name, .. } => Some(format!("draft {id} {name}")),
            AgentEvent::ToolResult { id, is_error, output, .. } => Some(format!("result {id} {is_error} {}", output.trim())),
            _ => None,
        })
        .collect();
    assert_eq!(tools, ["call cmd-1 Bash", "result cmd-1 false hello", "call edit-1 Edit", "draft edit-1 Edit", "result edit-1 false b.txt"]);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_sent_mid_turn_steers_it() {
    let rig = rig!();
    rig.send("fake:steer");
    rig.message("Working.").await;
    rig.send("use tabs");
    assert!(!rig.turn_end(1).await.0);
    rig.message("Steered: use tabs").await;
    let steer = rig.requests("turn/steer");
    assert_eq!((steer.len(), &steer[0]["expectedTurnId"], rig.requests("turn/start").len()), (1, &json!("turn-1"), 1));
    rig.close().await;
}

/// The turn finishes while the message is on its way: it must not be lost.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_that_misses_the_turn_starts_the_next_one() {
    let rig = rig!();
    rig.send("fake:steer");
    rig.message("Working.").await;
    rig.send("fake:late one more thing");
    rig.message("Reply to: fake:late one more thing").await;
    assert!(!rig.turn_end(2).await.0);
    assert_eq!(rig.requests("turn/start").len(), 2);
    assert!(!rig.events().iter().any(|e| matches!(e, AgentEvent::Error { .. })));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_a_running_turn_once() {
    let rig = rig!();
    rig.send("fake:hang");
    rig.message("Working.").await;
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert_eq!(rig.turn_end(1).await, (false, String::new(), true));
    assert_eq!(rig.workspace().status, "idle");

    // Pressed again before the next turn has an id.
    rig.send("fake:hang");
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(2).await.2);
    assert_eq!(rig.workspace().status, "idle");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_before_codex_is_ready_still_ends_the_turn() {
    let rig = rig!();
    rig.send("fake:hang");
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(1).await.2);
    assert_eq!(rig.workspace().status, "idle");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_risky_command_waits_and_runs_when_allowed() {
    let rig = rig!();
    rig.settings(|s| s.approvals_mode = "rules".into());
    let asked = rig.watch_approvals();
    rig.send("fake:approval");
    rig.until("the approval request", || asked.lock().unwrap().is_some()).await;
    assert!(rig.turn_ends().is_empty());
    assert_eq!(rig.requests("thread/start")[0]["approvalPolicy"], "untrusted");
    let id = asked.lock().unwrap().clone().unwrap();
    rig.approval_answer(&id, "allow", None);
    assert!(!rig.turn_end(1).await.0);
    rig.message("Pushed.").await;
    assert!(rig.received().iter().any(|m| m["id"] == "srv-1" && m["result"]["decision"] == "accept"));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_command_is_declined_and_the_note_reaches_the_turn() {
    let rig = rig!();
    rig.settings(|s| s.approvals_mode = "rules".into());
    let asked = rig.watch_approvals();
    rig.send("fake:approval");
    rig.until("the approval request", || asked.lock().unwrap().is_some()).await;
    let id = asked.lock().unwrap().clone().unwrap();
    rig.approval_answer(&id, "deny", Some("open a PR instead"));
    assert!(!rig.turn_end(1).await.0);
    assert!(rig.received().iter().any(|m| m["id"] == "srv-1" && m["result"]["decision"] == "decline"));
    let steer = rig.requests("turn/steer");
    assert!(steer[0]["input"][0]["text"].as_str().unwrap().contains("open a PR instead"), "{steer:?}");
    rig.close().await;
}

/// Stopping expires the held approval. Its "denied" note must not start a turn of its own.
#[tokio::test(flavor = "multi_thread")]
async fn stop_with_an_approval_waiting_starts_nothing_new() {
    let rig = rig!();
    rig.settings(|s| s.approvals_mode = "rules".into());
    let asked = rig.watch_approvals();
    rig.send("fake:approval");
    rig.until("the approval request", || asked.lock().unwrap().is_some()).await;
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(1).await.2);
    assert_eq!(rig.requests("turn/start").len(), 1);
    assert!(rig.requests("turn/steer").is_empty());
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_approvals_mode_requests_are_accepted() {
    let rig = rig!();
    rig.send("fake:approval");
    assert!(!rig.turn_end(1).await.0);
    rig.message("Pushed.").await;
    assert_eq!(rig.requests("thread/start")[0]["approvalPolicy"], "never");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn usage_limit_and_sign_in_errors_say_what_to_do() {
    let rig = rig!();
    rig.send("fake:limit");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("usage limit") && error.contains("switch this chat to another agent"), "{error}");
    assert_eq!(rig.workspace().status, "error");
    rig.send("fake:auth");
    let (failed, error, _) = rig.turn_end(2).await;
    assert!(failed && error.contains("401") && error.contains("codex login"), "{error}");
    // The session survives a failed turn.
    rig.send("hello");
    assert!(!rig.turn_end(3).await.0);
    assert_eq!(rig.pids().len(), 1);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_turn_still_ends() {
    let rig = rig!();
    std::fs::write(rig.work("fake-codex.json"), r#"{"fail":"turn"}"#).unwrap();
    rig.send("hello");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("usage limit") && error.contains("Wait for the limit to reset"), "{error}");
    assert_eq!(rig.workspace().status, "error");
    rig.close().await;
}

/// Before the fix the turn never ended and every later message queued behind it.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_start_ends_the_turn_and_the_next_message_starts_afresh() {
    let rig = rig!();
    for (n, stage) in ["initialize", "thread"].into_iter().enumerate() {
        std::fs::write(rig.work("fake-codex.json"), json!({ "fail": stage }).to_string()).unwrap();
        rig.send("hello");
        let (failed, error, _) = rig.turn_end(n + 1).await;
        assert!(failed && error.contains("Codex could not start") && error.contains("codex login"), "{stage}: {error}");
        assert_eq!(rig.workspace().status, "error");
        rig.until("the dead session to go", || rig.state.sessions_lock().is_empty()).await;
    }
    std::fs::write(rig.work("fake-codex.json"), "{}").unwrap();
    rig.send("hello");
    assert!(!rig.turn_end(3).await.0);
    assert_eq!(rig.pids().len(), 3);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn resuming_a_thread_that_is_gone_says_to_start_a_new_session() {
    let rig = rig!();
    rig.state.db().set_agent_session(&rig.ws, "gone").unwrap();
    rig.send("hello");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("no rollout found") && error.contains("Start a new session"), "{error}");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_crash_mid_turn_ends_it_once_and_the_next_message_resumes() {
    let rig = rig!();
    rig.send("fake:crash");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("exited (code 101)") && error.contains("Send your message again") && error.contains("boom"), "{error}");
    assert_eq!(rig.workspace().status, "error");
    // What it said before dying is kept.
    rig.message("Starting.").await;
    rig.until("the dead session to go", || rig.state.sessions_lock().is_empty()).await;
    rig.send("hello");
    assert!(!rig.turn_end(2).await.0);
    assert_eq!(rig.requests("thread/resume").len(), 1);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn malformed_and_unknown_messages_are_ignored_and_unknown_requests_refused() {
    let rig = rig!();
    rig.settings(|s| s.approvals_mode = "rules".into());
    rig.send("fake:garbage");
    assert!(!rig.turn_end(1).await.0);
    rig.message("Unknown request refused.").await;
    assert!(rig.received().iter().any(|m| m["id"] == "srv-2" && m["error"]["code"] == -32601));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn compaction_asked_of_a_cold_session_is_not_dropped() {
    let rig = rig!();
    rig.state.db().set_agent_session(&rig.ws, "thread-old").unwrap();
    crate::compact_session(rig.handle(), rig.state_of(), rig.ws.clone()).await.unwrap();
    rig.until("thread/compact/start", || !rig.requests("thread/compact/start").is_empty()).await;
    assert_eq!(rig.requests("thread/compact/start")[0]["threadId"], "thread-old");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_replaced_sessions_late_exit_does_not_fail_the_new_turn() {
    let rig = rig!();
    rig.send("fake:hang");
    rig.message("Working.").await;
    let current = rig.state.sessions_lock()[&rig.ws].generation;
    let exited = || crate::AgentEvent::Exited { code: Some(1), stderr: String::new() };
    crate::on_session_event(&rig.handle(), &rig.state, &rig.ws, current - 1, exited());
    assert_eq!(rig.workspace().status, "running");
    assert!(rig.turn_ends().is_empty(), "{:#?}", rig.events());
    crate::on_session_event(&rig.handle(), &rig.state, &rig.ws, current, exited());
    assert_eq!(rig.workspace().status, "error");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_replaced_sessions_late_completion_cannot_end_the_new_turn() {
    let rig = rig!();
    rig.send("first");
    assert!(!rig.turn_end(1).await.0);
    let old = rig.state.sessions_lock()[&rig.ws].generation;
    crate::change_workspace_model(rig.handle(), rig.state_of(), rig.ws.clone(), Some("gpt-other".into()), None).unwrap();
    rig.send("fake:hang");
    rig.message("Working.").await;
    assert_ne!(rig.state.sessions_lock()[&rig.ws].generation, old);

    let count = rig.state.db().events(&rig.ws).unwrap().len();
    for (is_error, interrupted) in [(false, false), (true, false), (false, true)] {
        crate::on_session_event(&rig.handle(), &rig.state, &rig.ws, old, AgentEvent::TurnCompleted {
            duration_ms: None, cost_usd: None, is_error, error: None, interrupted,
        });
    }
    let status = rig.workspace().status;
    let after = rig.state.db().events(&rig.ws).unwrap().len();
    let ends = rig.turn_ends().len();
    // Only the current session's real response to Stop should end the second turn.
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    rig.until("the current session to stop", || rig.turn_ends().len() > ends).await;
    rig.close().await;
    assert_eq!(status, "running");
    assert_eq!(after, count, "retired completions must not reach the transcript");
    assert_eq!(rig.turn_ends(), vec![(false, String::new(), false), (false, String::new(), true)]);
    assert_eq!(rig.workspace().status, "idle");
}

/// Other output must not keep putting the kill off.
#[tokio::test(flavor = "multi_thread")]
async fn a_process_that_closed_its_output_is_killed_though_it_keeps_logging() {
    let rig = rig!();
    rig.send("fake:mute");
    rig.until("last message before EOF", || rig.events().iter().any(|event|
        matches!(event, AgentEvent::Message { text, .. } if text == "Going quiet.")
    )).await;
    let (is_error, ..) = rig.turn_end(1).await;
    assert!(is_error);
    rig.until("shutdown after EOF with stderr still active", || rig.events().iter().any(|event|
        matches!(event, AgentEvent::Exited { code: Some(-1), stderr } if stderr.contains("still here"))
    )).await;
    rig.close().await;
}

/// A fake that outlives its closed input only goes if Orbit kills it.
#[tokio::test(flavor = "multi_thread")]
async fn shutting_a_session_down_kills_a_process_that_would_not_leave() {
    let rig = rig!();
    std::fs::write(rig.work("fake-codex.json"), r#"{"stubborn":true}"#).unwrap();
    rig.send("hello");
    rig.turn_end(1).await;
    assert_eq!(rig.pids().len(), 1);
    rig.close().await;
}
