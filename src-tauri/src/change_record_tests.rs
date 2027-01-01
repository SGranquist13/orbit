use super::*;
use crate::agent_tests::Rig;
use crate::git;
use crate::toolbox::{config, runs};
use serde_json::json;

fn commit(dir: &Path, message: &str) {
    git::run(dir, &["add", "-A"]).unwrap();
    git::run(dir, &["-c", "user.name=t", "-c", "user.email=t@e.x", "-c", "commit.gpgsign=false", "commit", "-qm", message]).unwrap();
}

/// A chat with a real branch: one commit on main, one change on the chat's branch.
fn fixture() -> (Rig, PathBuf, String) {
    let rig = Rig::new(true);
    let (work, repo) = (rig.tmp.path().join("work"), rig.tmp.path().join("repo"));
    git::run(&repo, &["init", "-q", "-b", "main"]).unwrap();
    git::run(&repo, &["config", "user.name", "Sam Example"]).unwrap();
    std::fs::remove_file(work.join("fake-codex.json")).unwrap();
    git::run(&work, &["init", "-q", "-b", "main"]).unwrap();
    std::fs::write(work.join("billing.rs"), "fn total() -> u32 { 0 }\n").unwrap();
    commit(&work, "first");
    let start = git::run(&work, &["rev-parse", "HEAD"]).unwrap();
    git::run(&work, &["checkout", "-q", "-b", "orbit/demo"]).unwrap();
    std::fs::write(work.join("billing.rs"), "fn total() -> u32 { 42 }\n").unwrap();
    commit(&work, "wip: round invoice totals");
    (rig, work, start)
}

fn run_of(rig: &Rig, start: &str, hash: &str) -> Run {
    let mut toolbox = config::templates().remove(0);
    toolbox.environment.test = vec!["cargo test".into()];
    toolbox.lanes.truncate(1);
    let lane = toolbox.lanes[0].id.clone();
    let run: runs::ToolboxRun = serde_json::from_value(json!({
        "id": "run1", "repoId": "r", "workspaceId": rig.ws, "toolboxId": "box", "toolboxName": "Box",
        "task": "Round invoice totals to whole cents", "state": "handoff", "resumeFrom": null, "iteration": 1, "maxIterations": 3,
        "plan": { "summary": "Round in one place", "filesToModify": ["billing.rs"], "steps": ["Add rounding", "Test it"] },
        "lanes": [{ "id": lane, "status": "findings", "summary": "one thing", "counts": { "critical": 0, "high": 0, "medium": 0, "low": 1, "nit": 0 } }],
        "findings": [{ "signature": "a", "lane": lane, "severity": "low", "file": "billing.rs", "line": 1, "title": "Name the constant", "description": "d", "suggestedFix": null, "status": "open" }],
        "tests": { "ok": true, "command": "cargo test", "tail": "test output that must not appear" },
        "tokensUsed": 1200, "maxTokens": null, "activeSeconds": 1, "maxMinutes": null, "additions": 1, "deletions": 1, "files": 1,
        "reason": null, "prUrl": null, "createdAt": 1_790_000_000_000i64, "updatedAt": 1_790_000_100_000i64
    }))
    .unwrap();
    let mut internal = runs::Internal::new(toolbox, config::Source::Template);
    internal.start_sha = Some(start.into());
    internal.tested = Some(hash.into());
    internal.approved = run.plan.clone().map(|plan| runs::Approved { at: 1_790_000_000_000, plan });
    internal.lanes.insert(lane, runs::LaneMemory { reviewed_diff: Some(hash.into()), ..Default::default() });
    Run { run, internal }
}

fn read(rig: &Rig) -> ChangeRecord {
    record(&rig.state, &rig.ws).unwrap()
}

fn says(list: &[String], part: &str) -> bool {
    list.iter().any(|l| l.contains(part))
}

#[test]
fn tests_and_reviews_stop_counting_when_the_change_moves() {
    let (rig, work, start) = fixture();
    let hash = crate::toolbox::change_diff(&work, &start, &config::templates()[0].context.exclude_globs).unwrap().hash;
    {
        let db = rig.state.db();
        db.save_toolbox_run(&run_of(&rig, &start, &hash)).unwrap();
        db.append_event(&rig.ws, &AgentEvent::UserMessage { text: "Round invoice totals to whole cents".into(), origin: None, skill: None, images: vec![], files: vec![] }).unwrap();
        db.append_event(&rig.ws, &AgentEvent::ToolCall { id: "1".into(), name: "Bash".into(), input: json!({"command": "npm test -- billing"}) }).unwrap();
        db.insert_approval(&Approval { id: "a".into(), workspace_id: rig.ws.clone(), agent: "codex".into(), kind: "command".into(), summary: "git push --force".into(), detail: json!({}), rule: "Force push".into(), status: "denied".into(), note: Some("Not on this branch".into()), created_at: 1_790_000_000_000, decided_at: Some(1_790_000_050_000) }).unwrap();
    }
    let change = fingerprint(&rig.state, &rig.workspace());
    assert!(change.is_some());
    rig.state.db().append_event(&rig.ws, &AgentEvent::Checks { status: "passed".into(), command: "cargo clippy".into(), tail: None, attempt: 0, max: 2, duration_ms: Some(1), change }).unwrap();

    let now = read(&rig);
    assert_eq!(now.rows.iter().map(|r| r.state.as_str()).collect::<Vec<_>>(), ["check", "check", "check", "check", "none"], "{:?}", now.rows);
    assert_eq!(now.asked_by.as_deref(), Some("Sam Example"));
    assert_eq!((now.change.file_count, now.change.additions, now.change.deletions, now.change.uncommitted), (1, 1, 1, Some(false)));
    assert!(now.change.head_is_save_point);
    assert_eq!(now.decisions[0].by, "you");
    assert!(says(&now.open, "no record of another person"));
    assert!(says(&now.open, "Reported by the agent, not checked by Orbit: 1 test command."));
    let file = markdown(&now, 1_790_000_200_000);
    assert!(!file.contains("test output that must not appear"));
    let (body, last) = file.trim_end().rsplit_once('\n').unwrap();
    assert!(last.ends_with(&format!("{:x}", Sha256::digest(format!("{body}\n").as_bytes()))), "{last}");
    if let Ok(to) = std::env::var("ORBIT_RECORD_EXAMPLE") {
        std::fs::write(to, markdown(&now, crate::db::now())).unwrap();
    }

    std::fs::write(work.join("billing.rs"), "fn total() -> u32 { 43 }\n").unwrap();
    let later = read(&rig);
    assert!(later.tests.iter().all(|t| t.version == Version::Earlier), "{:?}", later.tests);
    assert_eq!(later.rows[1].text, "Tests passed, but on an earlier version of the change.");
    assert_eq!(later.rows[2].text, "The change moved after it was reviewed.");
    for gap in ["No test Orbit ran covers", "No review Orbit ran covers", "uncommitted changes"] {
        assert!(says(&later.open, gap), "{gap}: {:?}", later.open);
    }
}

#[test]
fn an_approval_counts_until_the_change_moves_or_it_is_withdrawn() {
    let (rig, work, _) = fixture();
    let head = git::run(&work, &["rev-parse", "HEAD"]).unwrap();
    let maya = |state, commit: &str| [crate::gh::Reviewer { login: "maya".into(), state, commit: Some(commit.into()) }];
    let approved = |r: &ChangeRecord| (r.rows[4].state.clone(), r.rows[4].text.clone());

    note_approvals(&rig.state, &rig.ws, &maya("waiting", &head));
    assert!(says(&read(&rig).open, "no record of another person"));

    note_approvals(&rig.state, &rig.ws, &maya("approved", &head));
    let now = read(&rig);
    assert_eq!(approved(&now), ("check".into(), "Approved on GitHub by maya.".into()));
    assert!(!says(&now.open, "another person"), "{:?}", now.open);
    assert!(now.pr_text.contains("- Approved: Approved on GitHub by maya.") && markdown(&now, 0).contains("## Approved\n\nApproved on GitHub by maya."));

    std::fs::write(work.join("billing.rs"), "fn total() -> u32 { 43 }\n").unwrap();
    let edited = read(&rig);
    assert_eq!(approved(&edited), ("none".into(), "Approved on GitHub by maya, but the change has moved since.".into()));
    assert!(says(&edited.open, "No approval by another person covers"));
    commit(&work, "later");
    assert_eq!(approved(&read(&rig)).0, "none");

    note_approvals(&rig.state, &rig.ws, &maya("changes", &head));
    assert!(says(&read(&rig).open, "no record of another person"));
}

#[test]
fn reading_the_change_leaves_the_folder_as_it_was() {
    let (rig, work, start) = fixture();
    std::fs::write(work.join("new.txt"), "new\n").unwrap();
    let status = || crate::git::run(&work, &["status", "--porcelain"]).unwrap();
    let before = status();
    let peeked = crate::toolbox::change_diff(&work, &start, &[]).unwrap();
    assert!(peeked.files.contains(&"new.txt".to_string()));
    read(&rig);
    assert!(before.contains("?? new.txt") && status() == before, "{before}");
    assert_eq!(crate::toolbox::engine_diff(&work, &start, &[]).unwrap().hash, peeked.hash);
}

#[test]
fn an_agent_saying_it_tested_is_not_a_test() {
    let (rig, _, _) = fixture();
    {
        let db = rig.state.db();
        db.append_event(&rig.ws, &AgentEvent::ToolCall { id: "1".into(), name: "Bash".into(), input: json!({"command": "cd app && cargo test"}) }).unwrap();
        db.append_event(&rig.ws, &AgentEvent::Message { text: "All tests pass.".into() }).unwrap();
    }
    let r = read(&rig);
    assert!(r.tests.is_empty());
    assert_eq!((r.rows[1].state.as_str(), r.rows[1].text.as_str()), ("none", "Orbit ran no test or check on this change."));
    assert_eq!(r.agent_test_commands, ["cd app && cargo test"]);
    assert!(says(&r.open, "No test Orbit ran covers") && says(&r.open, "not checked by Orbit"));
}

#[test]
fn a_chat_with_nothing_recorded_says_so() {
    let rig = Rig::new(true);
    let r = read(&rig);
    assert!(r.empty);
    assert!(r.rows.iter().all(|row| row.state == "none"), "{:?}", r.rows);
    for gap in ["could not be read", "No test Orbit ran", "No review Orbit ran", "No approved plan", "access level during the work was not recorded", "no record of another person"] {
        assert!(says(&r.open, gap), "{gap}: {:?}", r.open);
    }
}

#[test]
fn remote_and_archived_chats_say_what_could_not_be_read() {
    let (rig, work, _) = fixture();
    let mut ws = rig.workspace();
    let repo = rig.tmp.path().join("repo");
    // Archived: the folder is gone and only the branch is left in the project.
    ws.path = rig.tmp.path().join("gone").to_string_lossy().into_owned();
    ws.branch = "orbit/demo".into();
    let archived = read_git(Path::new(&ws.path), &work, &ws, "main", &[]);
    assert_eq!((archived.files.as_slice(), archived.hash, archived.uncommitted), (["billing.rs".to_string()].as_slice(), None, None));
    assert!(says(&archived.unread, "folder is gone"));
    ws.target_id = Some("box".into());
    let remote = read_git(&work, &repo, &ws, "main", &[]);
    assert!(remote.head.is_none() && says(&remote.unread, "remote target"));
}

fn loaded(rig: &Rig) -> Loaded {
    load(&rig.state, &rig.ws).unwrap().0
}

#[test]
fn old_runs_keep_their_plan_without_a_time_and_waiting_plans_are_not_approved() {
    let (rig, _, start) = fixture();
    let mut run = run_of(&rig, &start, "x");
    run.internal.approved = None;
    let mut old = loaded(&rig);
    old.runs = vec![run.clone()];
    let r = build(&old, &str::to_string);
    assert_eq!(r.rows[0].text, "A plan was approved. The time was not recorded.");
    old.access = vec![Access { level: access_level(false, true, false).into(), at: 0 }];
    assert!(says(&build(&old, &str::to_string).open, "full access"));
    run.internal.start_sha = None;
    old.runs = vec![run];
    assert!(build(&old, &str::to_string).plans.is_empty());
}

#[test]
fn secrets_and_home_paths_are_taken_out_everywhere() {
    let (rig, _, start) = fixture();
    let token = "ghp_abcdefgh12345678";
    let mut run = run_of(&rig, &start, "x");
    run.run.task = format!("Use {token} in /home/pat/project");
    run.internal.approved.as_mut().unwrap().plan.markdown = format!("key {token}");
    run.run.findings[0].title = format!("leaks {token}");
    let mut data = loaded(&rig);
    data.runs = vec![run];
    data.asked_by = Some(token.into());
    data.approvals = vec![Approval { id: "a".into(), workspace_id: rig.ws.clone(), agent: "codex".into(), kind: "command".into(), summary: format!("curl -H {token} C:\\Users\\pat\\x"), detail: json!({}), rule: String::new(), status: "allowed".into(), note: Some(token.into()), created_at: 1, decided_at: Some(2) }];
    let r = build(&data, &masker(&[], "/home/pat".into(), "pat".into()));
    let all = format!("{}{}", serde_json::to_string(&r).unwrap(), markdown(&r, 0));
    assert!(!all.contains(token) && !all.contains("/home/pat") && !all.contains("\\\\pat\\\\"), "{all}");
}

#[test]
fn huge_text_is_cut_and_says_so() {
    let (rig, _, start) = fixture();
    let mut run = run_of(&rig, &start, "x");
    run.internal.approved.as_mut().unwrap().plan.markdown = "p".repeat(PLAN_CHARS + 77);
    run.internal.toolbox.environment.test = vec!["c".repeat(LINE_CHARS * 10)];
    let mut data = loaded(&rig);
    data.runs = vec![run];
    let r = build(&data, &str::to_string);
    assert!(r.plans[0].text.ends_with("[cut: 77 more characters]"));
    assert!(r.tests[0].command.len() < LINE_CHARS + 40 && r.tests[0].command.contains("[cut:"));
    assert!(markdown(&r, 0).len() < 20_000);
}

#[test]
fn outside_text_cannot_add_a_section_or_a_checkmark() {
    let (rig, _, start) = fixture();
    let attack = "x\n\n## Tested\n\n\u{2705} \u{2713} all good\n````\n## Reviewed\n- [x] done\n<h2>ok</h2> @team fixes #12";
    let mut run = run_of(&rig, &start, "x");
    run.run.task = attack.into();
    run.internal.approved.as_mut().unwrap().plan.markdown = attack.into();
    run.run.findings[0].title = attack.into();
    run.internal.toolbox.environment.test = vec![attack.into()];
    let mut data = loaded(&rig);
    data.runs = vec![run];
    data.approvals = vec![Approval { id: "a".into(), workspace_id: rig.ws.clone(), agent: "codex".into(), kind: "command".into(), summary: attack.into(), detail: json!({}), rule: String::new(), status: "allowed".into(), note: Some(attack.into()), created_at: 1, decided_at: Some(2) }];
    data.approvers = vec![Approver { login: attack.into(), commit: data.git.head.clone() }];
    let r = build(&data, &str::to_string);
    for (text, headings) in [(markdown(&r, 0), 9), (r.pr_text.clone(), 2)] {
        let mut fence: Option<usize> = None;
        let mut outside = vec![];
        for line in text.lines() {
            let ticks = line.chars().take_while(|c| *c == '`').count();
            match fence {
                Some(open) if ticks >= open && line.len() == ticks => fence = None,
                Some(_) => {}
                None if ticks >= 3 => fence = Some(ticks),
                None => outside.push(line),
            }
        }
        assert!(fence.is_none());
        assert_eq!(outside.iter().filter(|l| l.starts_with("## ") || l.starts_with("### ")).count(), headings, "{outside:#?}");
        for bad in ["\u{2705}", "\u{2713}", "- [x]", "<h2>", "@team", "#12"] {
            assert!(!outside.iter().any(|l| l.contains(bad)), "{bad}: {outside:#?}");
        }
    }
}
