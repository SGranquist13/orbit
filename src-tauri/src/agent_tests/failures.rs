//! Failures that must reach the user: refused writes and messages an agent never got.
use super::*;

/// Makes every later write fail, as a full or read-only disk does.
fn refuse_writes(rig: &Rig) {
    rig.state.db().conn.execute_batch("PRAGMA query_only = ON").unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_that_cannot_be_stored_is_still_shown_and_said_once() {
    let rig = Rig::new(true);
    let seqs: Arc<Mutex<Vec<Option<i64>>>> = Arc::default();
    let seen = seqs.clone();
    rig.app.listen("agent-event", move |e| {
        let payload: Value = serde_json::from_str(e.payload()).unwrap();
        seen.lock().unwrap().push(payload["seq"].as_i64());
    });
    let toasts: Arc<Mutex<Vec<String>>> = Arc::default();
    let seen = toasts.clone();
    rig.app.listen("app-error", move |e| seen.lock().unwrap().push(serde_json::from_str(e.payload()).unwrap()));
    refuse_writes(&rig);
    for text in ["first", "second"] {
        crate::on_agent_event(&rig.handle(), &rig.state, &rig.ws, AgentEvent::Message { text: text.into() });
    }
    let seqs = seqs.lock().unwrap().clone();
    assert!(seqs.len() == 2 && seqs.iter().all(|s| s.is_some_and(|s| s < 0)) && seqs[0] != seqs[1], "{seqs:?}");
    let toasts = toasts.lock().unwrap();
    assert!(toasts.len() == 1 && toasts[0].contains("Couldn’t save this conversation"), "{toasts:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn revoking_a_phone_that_cannot_be_saved_says_so() {
    let rig = Rig::new(true);
    let device = json!([{ "id": "phone", "name": "Phone", "publicKey": "", "pushToken": null, "pairedAt": 0, "lastSeenAt": 0 }]);
    rig.state.db().set_setting("remote_devices", &device.to_string()).unwrap();
    let saved: Vec<String> = rig.state.db().conn.prepare("SELECT key FROM settings").unwrap()
        .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(saved.contains(&"remote_devices".to_string()), "{saved:?}");
    refuse_writes(&rig);
    let error = crate::remote::remote_revoke(rig.state_of(), "phone".into()).unwrap_err();
    assert!(error.contains("wasn't saved"), "{error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_before_codex_has_the_message_says_it_was_not_delivered() {
    if !node_present() {
        return;
    }
    let rig = Rig::new(true);
    rig.send("fake:hang");
    crate::interrupt(rig.handle(), rig.state_of(), rig.ws.clone());
    assert!(rig.turn_end(1).await.2);
    assert!(rig.events().iter().any(|e| matches!(e, AgentEvent::Info { message } if message.contains("Stopped before Codex received your last message"))), "{:#?}", rig.events());
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_turn_says_the_messages_behind_it_were_not_delivered() {
    if !node_present() {
        return;
    }
    let rig = Rig::new(true);
    std::fs::write(rig.work("fake-codex.json"), r#"{"fail":"turn"}"#).unwrap();
    rig.send("first");
    rig.send("second");
    let (failed, error, _) = rig.turn_end(1).await;
    assert!(failed && error.contains("Codex also never received your last message"), "{error}");
    rig.close().await;
}

/// The workspace exists by then: returning an error would leave the dialog to create it twice.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_workspace_opens_when_its_first_message_cannot_be_delivered() {
    let rig = Rig::new(true);
    let repo = rig.tmp.path().join("repo");
    for args in [&["init", "-q", "-b", "main"][..], &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start"]] {
        crate::git::run(&repo, args).unwrap();
    }
    // A memory file that cannot be read stops the session before any agent is started.
    rig.settings(|s| s.memory_enabled = true);
    std::fs::create_dir_all(crate::memory::path(&rig.state.home, &crate::memory::Scope::User)).unwrap();
    let ws = crate::create_workspace(rig.handle(), rig.state_of(), "r".into(), "task".into(), "codex".into(), None, Some("do it".into()), None, None, None, None, None)
        .await
        .unwrap();
    // The window replaces its copy with this one, so it must say what sending left behind.
    assert_eq!(ws.status, "error");
    let events = rig.state.db().events(&ws.id).unwrap();
    assert!(events.iter().any(|e| matches!(e.event, AgentEvent::TurnCompleted { is_error: true, .. })), "{events:#?}");
}

/// An error here reads as "not sent", and the user sends it again.
#[tokio::test(flavor = "multi_thread")]
async fn a_delivered_message_is_not_reported_as_unsent_when_its_status_cannot_be_written() {
    if !node_present() {
        return;
    }
    let rig = Rig::new(true);
    let toasts: Arc<Mutex<Vec<String>>> = Arc::default();
    let seen = toasts.clone();
    rig.app.listen("app-error", move |e| seen.lock().unwrap().push(serde_json::from_str(e.payload()).unwrap()));
    let statuses: Arc<Mutex<Vec<String>>> = Arc::default();
    let seen = statuses.clone();
    rig.app.listen("workspace", move |e| {
        let payload: Value = serde_json::from_str(e.payload()).unwrap();
        seen.lock().unwrap().push(payload["status"].as_str().unwrap_or_default().to_string());
    });
    rig.state.db().conn.execute_batch("CREATE TRIGGER no_status BEFORE UPDATE OF status ON workspaces BEGIN SELECT RAISE(ABORT, 'disk full'); END").unwrap();
    let sent = crate::send(&rig.handle(), &rig.state, &rig.ws, "hello".into(), None, "hello".into());
    assert!(sent.is_ok(), "{sent:?}");
    rig.turn_end(1).await;
    rig.until("the finished status", || statuses.lock().unwrap().last().is_some_and(|s| s == "done")).await;
    assert!(toasts.lock().unwrap().iter().any(|t| t.contains("don’t send it again")), "{:?}", toasts.lock().unwrap());
    rig.close().await;
}
