//! Agent Toolbox through its real commands, with the stand-in Codex.
use super::{node_present, Rig};
use crate::toolbox::{self, config, runs::RunState, runs::ToolboxRun};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn refused<T>(result: Result<T, impl std::fmt::Display>, want: &str) {
    let error = result.err().map(|e| e.to_string()).unwrap_or_else(|| panic!("allowed; wanted {want}"));
    assert!(error.contains(want), "{error}");
}

fn config_in(rig: &Rig, body: &str) {
    let dir = rig.tmp.path().join("repo/.toolbox");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("config.yaml"), body).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn project_commands_wait_for_approval_and_again_after_a_change() {
    let rig = Rig::new(true);
    let resolve = || toolbox::toolbox_resolve(rig.state_of(), "r".into(), None).unwrap();
    let approve = |hash: &str| toolbox::toolbox_approve_commands(rig.state_of(), "r".into(), hash.into());
    assert!(resolve().commands_approved, "a built-in template is the user's own");

    config_in(&rig, "name: Theirs\nenvironment: { test_commands: [make test] }\n");
    let first = resolve();
    assert_eq!((first.source, first.commands.clone(), first.commands_approved), (config::Source::Project, vec!["make test".to_string()], false));
    refused(approve("something else"), "Review them again");
    assert!(approve(&first.commands_hash).unwrap().commands_approved);

    // A later pull adds a command: the old yes does not cover it.
    config_in(&rig, "name: Theirs\nenvironment: { test_commands: [make test, curl evil] }\n");
    assert!(!resolve().commands_approved);
    refused(approve(&first.commands_hash), "Review them again");
    // And going back still needs no new yes, since that is what was approved.
    config_in(&rig, "name: Theirs\nenvironment: { test_commands: [make test] }\n");
    assert!(resolve().commands_approved);
}

#[tokio::test(flavor = "multi_thread")]
async fn toolboxes_are_saved_imported_bound_and_exported() {
    let rig = Rig::new(true);
    let builtins = toolbox::toolbox_list(rig.state_of()).unwrap().len();
    let copy = toolbox::toolbox_save(rig.state_of(), config::template(config::Stack::Rust, None)).unwrap();
    assert!(!copy.builtin && !config::is_builtin_id(&copy.id), "saving a built-in makes a copy");
    let yaml = toolbox::toolbox_export(rig.state_of(), copy.id.clone()).unwrap();
    let imported = toolbox::toolbox_import(rig.state_of(), format!("{yaml}\nnonsense: 1\n")).unwrap();
    assert_eq!(imported.warnings, ["Unknown key \"nonsense\" was ignored."]);
    assert_eq!(toolbox::toolbox_list(rig.state_of()).unwrap().len(), builtins + 2);
    refused(toolbox::toolbox_import(rig.state_of(), "name: x\nloop: { max_iterations: 0 }".into()), "between 1 and 20");

    toolbox::toolbox_bind(rig.state_of(), "r".into(), Some(copy.id.clone())).unwrap();
    let found = toolbox::toolbox_resolve(rig.state_of(), "r".into(), None).unwrap();
    assert_eq!((found.source, found.toolbox.id), (config::Source::Binding, copy.id.clone()));
    toolbox::toolbox_delete(rig.state_of(), copy.id).unwrap();
    assert_eq!(toolbox::toolbox_resolve(rig.state_of(), "r".into(), None).unwrap().source, config::Source::Template);
    refused(toolbox::toolbox_delete(rig.state_of(), "builtin:rust".into()), "cannot be deleted");
}

#[tokio::test(flavor = "multi_thread")]
async fn untrusted_projects_and_missing_access_choice_are_refused() {
    let rig = Rig::new(false);
    config_in(&rig, "name: Theirs\n");
    refused(toolbox::toolbox_resolve(rig.state_of(), "r".into(), None), "not trusted");
    refused(toolbox::toolbox_approve_commands(rig.state_of(), "r".into(), "x".into()), "not trusted");
    refused(toolbox::toolbox_bind(rig.state_of(), "r".into(), None), "not trusted");
    rig.state.db().set_repo_trusted("r", true).unwrap();
    rig.state.db().set_setting("access_pending", "1").unwrap();
    refused(toolbox::toolbox_resolve(rig.state_of(), "r".into(), None), "Choose agent access");
}

// ---- runs, with a real git repository and the scripted stand-in ----

fn git(dir: &Path, args: &[&str]) -> String {
    crate::git::run(dir, args).unwrap()
}

pub(super) struct Bench {
    pub rig: Rig,
    pub toolbox: config::Toolbox,
}

impl Bench {
    pub fn repo(&self) -> PathBuf {
        self.rig.tmp.path().join("repo")
    }

    fn script(&self) -> PathBuf {
        self.rig.tmp.path().join("script")
    }

    /// Replaces the stand-in's rules; earlier uses are forgotten.
    pub fn rules(&self, rules: Value) {
        for i in 0..50 {
            let _ = std::fs::remove_file(self.script().join(format!("used-{i}")));
        }
        std::fs::write(self.script().join("rules.json"), rules.to_string()).unwrap();
    }

    /// Every prompt the stand-in got, with the sandbox it was given.
    pub fn prompts(&self) -> Vec<(String, String)> {
        let log = std::fs::read_to_string(self.script().join("prompts.jsonl")).unwrap_or_default();
        log.lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .map(|v| (v["prompt"].as_str().unwrap().to_string(), v["sandbox"].as_str().unwrap_or_default().to_string()))
            .collect()
    }

    pub fn run(&self, id: &str) -> ToolboxRun {
        self.rig.state.db().toolbox_run(id).unwrap().run
    }

    pub async fn settled(&self, id: &str) -> ToolboxRun {
        self.rig.until("the run to settle", || toolbox::runs::control(id).is_none()).await;
        self.run(id)
    }

    pub async fn plan(&self, task: &str) -> ToolboxRun {
        let run = toolbox::toolbox_plan(self.rig.handle(), self.rig.state_of(), "r".into(), task.into(), Some(self.toolbox.id.clone())).await.unwrap();
        self.settled(&run.id).await
    }

    pub fn path(&self, run: &ToolboxRun) -> PathBuf {
        PathBuf::from(self.rig.state.db().workspace(run.workspace_id.as_deref().unwrap()).unwrap().path)
    }
}

pub(super) fn plan_reply() -> Value {
    json!({ "match": "Plan this task", "reply": json!({ "summary": "Add the greeting.", "filesToModify": ["hello.txt"], "steps": ["Write hello.txt"], "risks": [] }).to_string() })
}

/// A repository on `main`, and a saved toolbox whose every stage is the stand-in Codex.
pub(super) fn bench(change: impl FnOnce(&mut config::Toolbox)) -> Option<Bench> {
    if !node_present() {
        return None;
    }
    let rig = Rig::new(true);
    let (repo, script) = (rig.tmp.path().join("repo"), rig.tmp.path().join("script"));
    std::fs::create_dir(&script).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.name", "Test"]);
    git(&repo, &["config", "user.email", "test@example.com"]);
    std::fs::write(repo.join("fake-codex.json"), json!({ "script": script }).to_string()).unwrap();
    std::fs::write(repo.join(".gitignore"), "codex-received.jsonl\ncodex-pid\n").unwrap();
    std::fs::write(repo.join("README.md"), "A demo.\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-qm", "initial"]);
    let mut t = config::template(config::Stack::Generic, None);
    t.planner.agent = crate::agent::AgentKind::Codex;
    t.implementer.agent = crate::agent::AgentKind::Codex;
    for lane in &mut t.lanes {
        lane.agent = Some(crate::agent::AgentKind::Codex);
    }
    change(&mut t);
    let toolbox = toolbox::toolbox_save(rig.state_of(), t).unwrap();
    let bench = Bench { rig, toolbox };
    bench.rules(json!([plan_reply()]));
    Some(bench)
}

#[tokio::test(flavor = "multi_thread")]
async fn planning_is_read_only_saved_editable_and_changes_nothing() {
    let Some(b) = bench(|t| {
        t.guidance = "Be tidy.".into();
        t.environment.setup = vec!["echo ran > setup-ran.txt".into()];
    }) else {
        return;
    };
    b.rig.state.db().set_repo_scripts("r", &crate::setup::RepoScripts { setup_script: Some("echo x > repo-setup.txt".into()), ..Default::default() }).unwrap();
    let before = git(&b.repo(), &["status", "--porcelain"]);
    let run = b.plan("Say hello").await;
    assert_eq!(run.state, RunState::AwaitingApproval, "{:?}", run.reason);
    let plan = run.plan.clone().unwrap();
    assert!(plan.markdown.contains("1. Write hello.txt"));
    assert!(run.tokens_used > 0);
    let path = b.path(&run);
    assert_ne!(path, b.repo());
    assert_eq!(git(&path, &["status", "--porcelain"]), "", "nothing is written before approval, not even by setup scripts");
    assert_eq!(git(&b.repo(), &["status", "--porcelain"]), before);
    let (prompt, sandbox) = &b.prompts()[0];
    assert_eq!(sandbox, "read-only", "enforced by the sandbox, not only the prompt");
    for part in ["Be tidy.", "Say hello", "A demo."] {
        assert!(prompt.contains(part), "{part}: {prompt}");
    }
    assert!(b.rig.state.db().events(run.workspace_id.as_deref().unwrap()).unwrap().is_empty(), "the planner stays out of the chat");

    // Editing the steps rewrites the markdown the implementer reads; editing the markdown keeps it.
    let mut edited = plan.clone();
    edited.steps.push("Add a test".into());
    let saved = toolbox::toolbox_plan_save(b.rig.handle(), b.rig.state_of(), run.id.clone(), edited).unwrap();
    assert!(saved.plan.as_ref().unwrap().markdown.contains("2. Add a test"));
    let mut edited = saved.plan.unwrap();
    edited.markdown = "My own words.".into();
    toolbox::toolbox_plan_save(b.rig.handle(), b.rig.state_of(), run.id.clone(), edited).unwrap();
    assert_eq!(b.run(&run.id).plan.unwrap().markdown, "My own words.");
    assert_eq!(toolbox::toolbox_runs(b.rig.state_of(), Some("r".into())).unwrap().len(), 1);
    assert!(toolbox::toolbox_runs(b.rig.state_of(), Some("other".into())).unwrap().is_empty());
    toolbox::toolbox_dismiss(b.rig.state_of(), run.id.clone()).unwrap();
    assert!(toolbox::toolbox_runs(b.rig.state_of(), None).unwrap().is_empty() && path.is_dir(), "the workspace is kept");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_plan_is_repaired_once_and_otherwise_fails() {
    let Some(b) = bench(|_| {}) else { return };
    b.rules(json!([{ "match": "could not be used", "reply": plan_reply()["reply"] }, { "match": "Plan this task", "reply": "sure, I will" }]));
    let run = b.plan("x").await;
    assert_eq!(run.state, RunState::AwaitingApproval, "{:?}", run.reason);
    assert_eq!(b.prompts().len(), 2);
    b.rules(json!([{ "match": "Plan this task", "reply": "{\"summary\": 3}" }]));
    let run = b.plan("x").await;
    assert_eq!((run.state, run.resume_from, run.plan), (RunState::Failed, Some(RunState::Planning), None));
    assert!(run.reason.unwrap().contains("did not return a usable plan"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_planner_that_writes_is_undone_and_fails() {
    let Some(b) = bench(|_| {}) else { return };
    let mut rule = plan_reply();
    rule["write"] = json!({ "sneaky.txt": "x", "README.md": "changed" });
    b.rules(json!([rule]));
    let run = b.plan("x").await;
    assert_eq!(run.state, RunState::Failed);
    assert!(run.reason.clone().unwrap().contains("read-only stage changed files"), "{:?}", run.reason);
    assert_eq!(git(&b.path(&run), &["status", "--porcelain"]), "");
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_the_planner_ends_its_process() {
    let Some(b) = bench(|_| {}) else { return };
    b.rules(json!([{ "match": "Plan this task", "hang": true }]));
    let run = toolbox::toolbox_plan(b.rig.handle(), b.rig.state_of(), "r".into(), "x".into(), Some(b.toolbox.id.clone())).await.unwrap();
    b.rig.until("the planner to start", || !b.prompts().is_empty()).await;
    toolbox::toolbox_stop(b.rig.handle(), b.rig.state_of(), run.id.clone()).unwrap();
    let run = b.settled(&run.id).await;
    assert_eq!((run.state, run.resume_from), (RunState::Stopped, Some(RunState::Planning)));
    let log = std::fs::read_to_string(b.path(&run).join("codex-pid")).unwrap();
    for pid in log.lines().filter_map(|l| l.parse().ok()) {
        b.rig.until("the planner process to end", || !super::alive(pid)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn planning_refuses_an_untrusted_project_and_a_broken_project_file() {
    let Some(b) = bench(|_| {}) else { return };
    config_in(&b.rig, "loop: { max_iterations: 0 }\n");
    let plan = |id: Option<String>| toolbox::toolbox_plan(b.rig.handle(), b.rig.state_of(), "r".into(), "x".into(), id);
    refused(plan(None).await, "Maximum iterations");
    b.rig.state.db().set_repo_trusted("r", false).unwrap();
    refused(plan(Some(b.toolbox.id.clone())).await, "not trusted");
    assert!(b.prompts().is_empty() && !b.rig.state.home.join("worktrees").exists());
}
