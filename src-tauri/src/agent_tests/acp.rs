//! Turns through `send`, the ACP adapter and `on_agent_event`, against the fake ACP agent.
use super::{node_present, Rig};
use crate::agent::AgentEvent;
use serde_json::{json, Value};

macro_rules! rig {
    ($options:expr) => {{
        if !node_present() {
            return;
        }
        Rig::acp($options)
    }};
    () => {
        rig!("{}")
    };
}

fn prompt(params: &Value) -> String {
    params["prompt"].as_array().unwrap().iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n")
}

fn infos(rig: &Rig) -> String {
    rig.events().into_iter().filter_map(|e| if let AgentEvent::Info { message } = e { Some(message) } else { None }).collect::<Vec<_>>().join("\n")
}

/// Waits for streamed text; it only becomes a message when something follows it.
async fn streamed(rig: &Rig, part: &str) {
    rig.until(part, || rig.events().iter().any(|e| matches!(e, AgentEvent::TextDelta { text } if text.contains(part)))).await;
}

/// The fake's answer to what it was told about its permission request.
fn answer(rig: &Rig) -> Value {
    rig.received().into_iter().find(|m| m["id"] == "perm-1" && m["method"].is_null()).unwrap()["result"]["outcome"].clone()
}

async fn asked(rig: &Rig, text: &str) -> String {
    let id = rig.watch_approvals();
    rig.send(text);
    rig.until("the approval request", || id.lock().unwrap().is_some()).await;
    let id = id.lock().unwrap().clone().unwrap();
    id
}

fn ask_first(s: &mut crate::settings::Settings) {
    (s.claude_permission_mode, s.codex_sandbox, s.approvals_mode) = ("acceptEdits".into(), "workspace-write".into(), "rules".into());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_replies_and_a_model_change_resumes_the_same_session() {
    let rig = rig!();
    rig.send("hello");
    assert_eq!(rig.turn_end(1).await, (false, String::new(), false));
    let first = rig.messages().join("");
    assert!(first.starts_with("Reply to: <orbit_workspace_context>") && first.ends_with("hello"), "{first}");
    assert_eq!(rig.workspace().status, "done");
    let session = rig.workspace().agent_session_id.expect("the session is remembered");
    let hello = &rig.requests("initialize")[0];
    assert_eq!((&hello["protocolVersion"], &hello["clientCapabilities"]["terminal"]), (&json!(1), &json!(false)));
    assert_eq!(rig.requests("session/new").len(), 1);
    assert!(rig.received().iter().all(|m| m["jsonrpc"] == "2.0"));

    rig.send("two");
    assert!(!rig.turn_end(2).await.0);
    assert_eq!(prompt(&rig.requests("session/prompt")[1]), "two", "the context goes ahead of the first message only");

    crate::change_workspace_model(rig.handle(), rig.state_of(), rig.ws.clone(), Some("Deep 2 (High)".into()), Some("xhigh".into())).unwrap();
    rig.send("again");
    assert!(!rig.turn_end(3).await.0);
    let resumed = rig.requests("session/resume");
    assert_eq!((resumed.len(), &resumed[0]["sessionId"]), (1, &json!(session)));
    assert_eq!(prompt(&rig.requests("session/prompt")[2]), "again");
    let set: Vec<_> = rig.requests("session/set_config_option").iter().map(|p| (p["configId"].clone(), p["value"].clone())).collect();
    assert_eq!(set, [(json!("model"), json!("Deep 2 (High)")), (json!("thought_level"), json!("extra"))]);
    assert!(rig.events().iter().any(|e| matches!(e, AgentEvent::SessionStarted { session_id, model: Some(m) } if *session_id == session && m == "Deep 2 (High)")));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turns_steps_become_the_events_every_agent_has() {
    let rig = rig!();
    rig.send("fake:tools");
    assert!(!rig.turn_end(1).await.0);
    let steps: Vec<String> = rig.events().into_iter().filter_map(|e| match e {
        AgentEvent::Thinking { text } => Some(format!("thinking {text}")),
        AgentEvent::Message { text } => Some(format!("message {text}")),
        AgentEvent::Plan { items, .. } => Some(format!("plan {}", items.len())),
        AgentEvent::ToolCall { id, name, input } => Some(format!("call {id} {name} {}", input["command"].as_str().or(input["content"].as_str()).unwrap_or_default().trim())),
        AgentEvent::ToolResult { id, is_error, output, .. } => Some(format!("result {id} {is_error} {}", output.trim().rsplit(['/', '\\']).next().unwrap())),
        AgentEvent::Usage { input_tokens, output_tokens, cache_read_tokens, context_tokens, context_window, cost_usd, .. } => Some(format!("usage {input_tokens} {output_tokens} {cache_read_tokens} {context_tokens:?} {context_window:?} {cost_usd:?}")),
        _ => None,
    }).collect();
    assert_eq!(steps, [
        "plan 2", "thinking Let me look.", "message Looking.", "call t1 Bash cat a.txt", "result t1 false hello", "call t2 Write bye", "result t2 false b.txt",
        "call t3 Read ", "message Done.", "result t3 false ", "usage 60 5 40 Some(1234) Some(100000) Some(0.5)",
    ]);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_sent_during_a_turn_go_together_in_the_next() {
    let rig = rig!();
    rig.send("fake:slow");
    streamed(&rig, "ing.").await;
    rig.send("one more");
    rig.send("and another");
    assert_eq!(rig.requests("session/prompt").len(), 1, "nothing reached the agent in between");
    assert!(!rig.turn_end(2).await.0);
    assert_eq!(prompt(&rig.requests("session/prompt")[1]), "one more\nand another");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_the_turn_and_drops_what_was_waiting() {
    let rig = rig!();
    rig.send("fake:wait");
    streamed(&rig, "ing.").await;
    rig.send("one more");
    rig.send("and another");
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(1).await.2);
    assert!(infos(&rig).contains("received your last 2 messages"), "{}", infos(&rig));
    assert_eq!((rig.workspace().status.as_str(), rig.requests("session/prompt").len()), ("idle", 1));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_even_a_turn_that_ignores_it_and_the_next_message_resumes() {
    let rig = rig!();
    rig.send("fake:deaf");
    streamed(&rig, "ning.").await;
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(1).await.2);
    rig.until("the session to be forgotten", || rig.state.sessions_lock().is_empty()).await;
    rig.send("hello");
    assert!(!rig.turn_end(2).await.0);
    assert_eq!((rig.pids().len(), rig.requests("session/resume").len()), (2, 1));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_risky_command_waits_for_the_user_and_is_allowed_once() {
    let rig = rig!();
    rig.settings(ask_first);
    let id = asked(&rig, "fake:push").await;
    assert!(rig.turn_ends().is_empty());
    rig.approval_answer(&id, "allow", None);
    assert!(!rig.turn_end(1).await.0);
    assert_eq!(answer(&rig), json!({ "outcome": "selected", "optionId": "yes" }), "never the option that allows it for good");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusals_note_follows_as_the_next_message() {
    let rig = rig!();
    rig.settings(ask_first);
    let id = asked(&rig, "fake:push").await;
    rig.approval_answer(&id, "deny", Some("open a PR instead"));
    rig.until("the note's turn", || rig.turn_ends().len() == 2).await;
    assert_eq!(answer(&rig)["optionId"], "no");
    assert!(prompt(&rig.requests("session/prompt")[1]).contains("open a PR instead"));
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_with_a_question_open_cancels_it_and_starts_nothing_new() {
    let rig = rig!();
    rig.settings(ask_first);
    asked(&rig, "fake:push").await;
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(1).await.2);
    assert_eq!(answer(&rig)["outcome"], "cancelled");
    assert_eq!(rig.requests("session/prompt").len(), 1);
    rig.close().await;
}

/// An allow rule for everything still can't cover a command nobody has seen.
#[tokio::test(flavor = "multi_thread")]
async fn a_call_that_hides_its_command_is_always_asked_about() {
    let rig = rig!();
    rig.settings(|s| {
        ask_first(s);
        s.approval_rules = vec![crate::approvals::Rule { kind: "command".into(), pattern: ".*".into(), action: "allow".into() }];
    });
    let id = asked(&rig, "fake:vague").await;
    let row = rig.state.db().approval(&id).unwrap();
    assert!(row.summary.contains("Run something") && row.detail["suggestedPattern"] == "", "{row:?}");
    rig.approval_answer(&id, "deny", None);
    assert!(!rig.turn_end(1).await.0);
    assert_eq!(answer(&rig)["optionId"], "no");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn requests_orbit_cannot_read_or_answer_for_one_call_are_refused() {
    for word in ["fake:unreadable", "fake:always"] {
        let rig = rig!();
        rig.send(word);
        assert!(!rig.turn_end(1).await.0);
        assert_eq!(answer(&rig)["optionId"], "no", "{word}");
        rig.close().await;
    }
}

/// Nobody is asked here: limited access covers edits in the worktree and nothing else.
#[tokio::test(flavor = "multi_thread")]
async fn limited_access_allows_only_edits_inside_the_worktree() {
    for (word, allowed) in [("edit-in", "yes"), ("edit-out", "no"), ("edit-git", "no"), ("push", "no"), ("vague", "no")] {
        let rig = rig!();
        rig.settings(|s| (s.claude_permission_mode, s.codex_sandbox) = ("acceptEdits".into(), "workspace-write".into()));
        rig.send(&format!("fake:{word}"));
        assert!(!rig.turn_end(1).await.0);
        assert_eq!(answer(&rig)["optionId"], allowed, "{word}");
        assert_eq!(infos(&rig).contains("limited access"), allowed == "no");
        rig.close().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn full_access_runs_unattended() {
    let rig = rig!();
    rig.send("fake:push");
    assert!(!rig.turn_end(1).await.0);
    assert_eq!(answer(&rig)["optionId"], "yes");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_that_would_not_ask_is_switched_or_refused() {
    let rig = rig!(r#"{"mode":"auto"}"#);
    rig.send("hello");
    assert!(!rig.turn_end(1).await.0);
    let set = rig.requests("session/set_config_option");
    assert_eq!((&set[0]["configId"], &set[0]["value"]), (&json!("mode"), &json!("default")));
    rig.close().await;

    let rig = rig!(r#"{"mode":"auto","noMode":true}"#);
    rig.send("hello");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("asking before it acts"), "{error}");
    assert!(rig.requests("session/prompt").is_empty());
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_read_only_role_or_plan_is_refused_before_anything_starts() {
    let rig = rig!();
    let sent = crate::send_with_images_inner(&rig.handle(), &rig.state, &rig.ws, "plan".into(), None, "plan".into(), vec![], vec![], None, true);
    assert!(sent.unwrap_err().to_string().contains("can't hold Antigravity to read-only"));
    assert!(rig.pids().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_is_turned_off_starts_nothing_and_keeps_its_chat() {
    let rig = rig!();
    rig.settings(|s| {
        s.agent_prefs.insert("antigravity".into(), crate::settings::AgentPrefs { enabled: Some(false), ..Default::default() });
    });
    let sent = crate::send(&rig.handle(), &rig.state, &rig.ws, "hi".into(), None, "hi".into());
    assert!(sent.unwrap_err().to_string().contains("turned off"));
    assert!(rig.pids().is_empty());
    assert_eq!(rig.state.db().workspaces().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_fails_or_hangs_ends_the_turn_and_says_what_to_do() {
    for (fail, says) in [("auth", "Antigravity is signed out. Sign in, then try again."), ("session", "could not start: Internal error"), ("silent", "did not get ready in time")] {
        let rig = rig!(&format!(r#"{{"fail":"{fail}"}}"#));
        rig.send("hello");
        let (failed, error, _) = rig.turn_end(1).await;
        assert!(failed && error.contains(says), "{error}");
        rig.until("the session to be forgotten", || rig.state.sessions_lock().is_empty()).await;
        std::fs::write(rig.work("fake-acp.json"), "{}").unwrap();
        rig.send("hello");
        assert!(!rig.turn_end(2).await.0);
        rig.close().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_model_the_account_lacks_is_an_error_not_another_model() {
    let rig = rig!();
    crate::change_workspace_model(rig.handle(), rig.state_of(), rig.ws.clone(), Some("missing".into()), None).unwrap();
    rig.send("hello");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("Choose another model"), "{error}");
    assert!(rig.requests("session/prompt").is_empty());
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn failures_during_a_turn_are_named_and_the_session_survives_them() {
    let rig = rig!();
    for (n, (word, says)) in [("quota", "Wait for the limit to reset"), ("expired", "Antigravity is signed out"), ("refuse", "declined to carry on")].into_iter().enumerate() {
        rig.send(&format!("fake:{word}"));
        let (failed, error, _) = rig.turn_end(n + 1).await;
        assert!(failed && error.contains(says), "{error}");
    }
    rig.send("fake:garbage");
    assert!(!rig.turn_end(4).await.0);
    rig.message("Unknown request refused.").await;
    assert!(!rig.messages().iter().any(|m| m.contains("WRONG SESSION")));
    assert_eq!(rig.pids().len(), 1);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_crash_ends_the_turn_with_the_reason() {
    let rig = rig!();
    rig.send("fake:crash");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("code 7") && error.contains("boom"), "{error}");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn earlier_conversations_come_back_the_way_the_agent_allows() {
    // Replayed history is already in the chat.
    let rig = rig!(r#"{"load":true}"#);
    rig.state.db().set_agent_session(&rig.ws, "old").unwrap();
    rig.send("hello");
    assert!(!rig.turn_end(1).await.0);
    assert_eq!(rig.requests("session/load")[0]["sessionId"], "old");
    assert_eq!(rig.messages(), ["Reply to: hello"]);
    rig.close().await;

    let rig = rig!(r#"{"old":true}"#);
    rig.state.db().set_agent_session(&rig.ws, "old").unwrap();
    rig.send("hello");
    assert!(!rig.turn_end(1).await.0);
    assert!(infos(&rig).contains("can't pick up an earlier conversation"));
    rig.close().await;

    let rig = rig!();
    rig.state.db().set_agent_session(&rig.ws, "gone").unwrap();
    rig.send("hello");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("Start a new session"), "{error}");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn compacting_runs_the_agents_own_command() {
    let rig = rig!();
    rig.send("hello");
    rig.turn_end(1).await;
    rig.state.sessions_lock().get(&rig.ws).unwrap().send(crate::Command::Compact);
    assert!(!rig.turn_end(2).await.0);
    assert_eq!(prompt(&rig.requests("session/prompt")[1]), "/compact");
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn grok_build_stays_off_until_turned_on_and_then_uses_its_saved_sign_in() {
    if !node_present() {
        return;
    }
    let rig = Rig::grok(r#"{"auth":"cached_token"}"#);
    let sent = crate::send(&rig.handle(), &rig.state, &rig.ws, "hi".into(), None, "hi".into());
    assert!(sent.unwrap_err().to_string().contains("Grok Build is turned off"));
    assert!(rig.pids().is_empty());
    rig.settings(|s| {
        s.agent_prefs.insert("grok".into(), crate::settings::AgentPrefs { enabled: Some(true), ..Default::default() });
    });
    rig.send("hello");
    assert!(!rig.turn_end(2).await.0, "the refusal ended the first");
    assert_eq!(rig.requests("authenticate")[0]["methodId"], "cached_token");
    assert_eq!(rig.requests("session/new").len(), 1);
    rig.close().await;
}
