//! Every way of running something in a project refuses an untrusted one, through the real function.
//! Each test names its gate's own words, so a later gate catching the same call does not satisfy it.
use super::Rig;
use crate::NewWorkspaceArgs;

fn refused<T>(result: Result<T, impl std::fmt::Display>, what: &str) {
    let error = result.err().map(|e| e.to_string()).unwrap_or_else(|| panic!("{what} was allowed"));
    assert!(error.contains(&format!("Blocked {what}:")) && error.contains("not trusted"), "{what}: {error}");
}

fn untrusted() -> Rig {
    Rig::new(false)
}

#[tokio::test(flavor = "multi_thread")]
async fn ensure_session() {
    let rig = untrusted();
    refused(crate::ensure_session(&rig.handle(), &rig.state, &rig.workspace(), false, false), "starting an agent");
    rig.assert_nothing_ran();
}

/// A refused send ends its turn visibly, but records no message and starts nothing.
fn assert_send_refused(rig: &Rig, result: Result<(), impl std::fmt::Display>) {
    refused(result, "sending to the agent");
    assert!(!rig.events().iter().any(|e| matches!(e, crate::AgentEvent::UserMessage { .. })), "{:#?}", rig.events());
    assert!(rig.state.sessions_lock().is_empty() && rig.pids().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn send_from_the_window() {
    let rig = untrusted();
    assert_send_refused(&rig, crate::send(&rig.handle(), &rig.state, &rig.ws, "hi".into(), None, "hi".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn send_from_slack() {
    let rig = untrusted();
    assert_send_refused(&rig, crate::send_slack(&rig.handle(), &rig.state, &rig.ws, "hi".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn send_from_mcp() {
    let rig = untrusted();
    assert_send_refused(&rig, crate::send_mcp(&rig.handle(), &rig.state, &rig.ws, "hi".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn send_from_the_phone() {
    let rig = untrusted();
    let params = serde_json::json!({ "workspaceId": rig.ws, "text": "hi" });
    assert_send_refused(&rig, crate::remote::test_rpc(rig.handle(), rig.state.clone(), "send", params).map(|_| ()));
}

#[tokio::test(flavor = "multi_thread")]
async fn compact() {
    let rig = untrusted();
    rig.state.db().set_agent_session(&rig.ws, "thread-old").unwrap();
    refused(crate::compact_session(rig.handle(), rig.state_of(), rig.ws.clone()).await, "compacting the session");
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn create_workspace() {
    let rig = untrusted();
    let args = NewWorkspaceArgs { repo_id: "r".into(), name: "x".into(), agent: "codex".into(), model: None, issue_number: None, profile: None, routine_id: None, branch_prefix: None, start_ref: None, attempt_group: None, branch_suffix: None, branch: None, existing_branch: false, effort: None };
    refused(crate::create_workspace_on(&rig.handle(), &rig.state, args, None).await, "creating a workspace");
    assert!(!rig.state.home.join("worktrees").exists());
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn restore_with_a_missing_worktree() {
    let rig = untrusted();
    std::fs::remove_dir_all(rig.tmp.path().join("work")).unwrap();
    rig.state.db().archive_workspace(&rig.ws).unwrap();
    refused(crate::restore_workspace(rig.handle(), rig.state_of(), rig.ws.clone()).await, "recreating the worktree");
    assert!(rig.state.db().live_workspace(&rig.ws).is_err() && !rig.tmp.path().join("work").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn start_run() {
    let rig = untrusted();
    refused(crate::setup::start_run(rig.handle(), rig.state_of(), rig.ws.clone()).await, "running the project's run script");
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn attempts() {
    let rig = untrusted();
    let two = || (0..2).map(|_| crate::attempts::AttemptInput { agent: "codex".into(), model: None, effort: None }).collect();
    let result = crate::attempts::start_attempts(rig.handle(), rig.state_of(), "r".into(), "try it".into(), two(), None, None).await;
    refused(result, "starting attempts");
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn orchestrate_start() {
    let rig = untrusted();
    let plan = crate::orchestrator::OrchestrationView {
        id: "o".into(), repo_id: "r".into(), lead_workspace_id: rig.ws.clone(), prompt: "split".into(), summary: String::new(),
        status: "proposed".into(), created_at: 0, updated_at: 0, error: None, parts: vec![], overlaps: vec![],
    };
    rig.state.db().save_orchestration(&plan).unwrap();
    refused(crate::orchestrator::orchestrate_start(rig.handle(), rig.state_of(), "o".into()).await, "starting the split");
    assert_eq!(rig.state.db().orchestration("o").unwrap().unwrap().status, "proposed");
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn review() {
    let rig = untrusted();
    refused(crate::review::run_review(rig.handle(), rig.state_of(), rig.ws.clone()).await, "reviewing with an agent");
    rig.assert_nothing_ran();
}

/// The gate itself, not the command: were it gone, the command would go on to run a real model.
#[tokio::test(flavor = "multi_thread")]
async fn simplify_find() {
    let rig = untrusted();
    refused(crate::simplify::begin_find(&rig.handle(), &rig.state, &rig.workspace()), "running Simplify");
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn simplify_apply() {
    let rig = untrusted();
    refused(crate::simplify::begin_apply(&rig.handle(), &rig.state, &rig.workspace(), &[]).await, "running Simplify");
    rig.assert_nothing_ran();
}

#[tokio::test(flavor = "multi_thread")]
async fn run_checks() {
    let rig = untrusted();
    rig.state.db().set_check_command("r", Some("echo ran > ran.txt")).unwrap();
    refused(crate::trunk::run_checks(rig.handle(), rig.state_of(), rig.ws.clone()).await, "running checks");
    assert!(!rig.work("ran.txt").exists());
    // And the check runner underneath, which holds only a folder.
    let check = crate::turn_checks::run_check(&rig.state, &rig.tmp.path().join("work"), "echo ran > ran.txt");
    assert!(!check.ok && check.output_tail.contains("Blocked running checks:"), "{}", check.output_tail);
    assert!(!rig.work("ran.txt").exists());
}

/// Sync rebases, which runs the project's hooks and filters.
#[tokio::test(flavor = "multi_thread")]
async fn sync_now() {
    let rig = untrusted();
    refused(crate::trunk::sync_now(rig.handle(), rig.state_of(), rig.ws.clone()).await, "syncing this chat");
}

/// A tracked subfolder of an untrusted project, attached to a chat in a trusted one.
#[tokio::test(flavor = "multi_thread")]
async fn set_attachment_editable() {
    let rig = Rig::new(true);
    let other = rig.tmp.path().join("other");
    std::fs::create_dir_all(other.join("packages/x")).unwrap();
    std::fs::write(other.join("packages/x/a.txt"), "x").unwrap();
    for args in [&["init", "-q"][..], &["add", "-A"], &["-c", "user.name=t", "-c", "user.email=t@e.x", "-c", "commit.gpgsign=false", "commit", "-qm", "init"]] {
        crate::git::run(&other, args).unwrap();
    }
    let path = other.to_string_lossy().into_owned();
    rig.state.db().insert_repo(&crate::db::Repo { id: "b".into(), name: "other".into(), path, base_branch: "main".into(), trusted: false }).unwrap();
    let attachment = rig.state.db().add_attachment(&rig.ws, &other.join("packages/x").to_string_lossy()).unwrap();
    refused(crate::set_attachment_editable(rig.state_of(), attachment.id, true).await, "making this folder editable");
    assert!(!rig.state.home.join("worktrees").exists());
}

/// The merge is announced once, while the project is still untrusted.
#[tokio::test(flavor = "multi_thread")]
async fn a_task_waiting_on_a_merge_starts_once_the_project_is_trusted() {
    if !super::node_present() {
        return;
    }
    let rig = untrusted();
    let target = crate::db::Workspace { id: "target".into(), repo_id: "r".into(), ..Default::default() };
    rig.state.db().insert_workspace(&target).unwrap();
    rig.state.db().set_waiting(&rig.ws, "target", crate::deps::MODE_MERGED, "go").unwrap();
    crate::insights::mark_merged(&rig.state, "target");
    crate::deps::on_merged(&rig.handle(), &rig.state, "target");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(rig.workspace().queued_prompt.is_some() && rig.pids().is_empty());
    crate::set_repo_trusted(rig.handle(), rig.state_of(), "r".into(), true).await.unwrap();
    rig.turn_end(1).await;
    assert_eq!(rig.workspace().queued_prompt, None);
    rig.close().await;
}

/// A commit runs the project's hooks, so the end of a turn must not save one.
#[tokio::test(flavor = "multi_thread")]
async fn save_point() {
    let rig = untrusted();
    rig.settings(|s| s.save_commits = true);
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git").args(args).current_dir(rig.tmp.path().join("work")).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    git(&["init", "-q"]);
    let (sha, failure) = crate::trunk::save_point(&rig.handle(), &rig.state, &rig.ws);
    assert_eq!((sha, failure), (None, None));
    assert!(git(&["status", "--porcelain"]).contains("fake-codex.json"), "nothing was staged or committed");
    assert!(git(&["for-each-ref"]).is_empty());
}

/// The same calls pass the gate once the project is trusted, so the refusals above are about trust.
#[tokio::test(flavor = "multi_thread")]
async fn trusting_the_project_opens_the_gates() {
    if !super::node_present() {
        return;
    }
    let rig = untrusted();
    rig.state.db().set_repo_trusted("r", true).unwrap();
    crate::ensure_session(&rig.handle(), &rig.state, &rig.workspace(), false, false).unwrap();
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_else_sends_while_simplify_applies() {
    let rig = Rig::new(true);
    crate::simplify::set_phase_for_test(&rig.handle(), &rig.ws, crate::simplify::Phase::Applying);
    let refused = crate::send(&rig.handle(), &rig.state, &rig.ws, "hi".into(), None, "hi".into()).unwrap_err();
    assert_eq!(refused.to_string(), crate::simplify::BUSY);
    rig.state.db().set_agent_session(&rig.ws, "thread-old").unwrap();
    let compact = crate::compact_session(rig.handle(), rig.state_of(), rig.ws.clone()).await;
    assert_eq!(compact.unwrap_err(), crate::simplify::BUSY);
    rig.assert_nothing_ran();
}
