//! Agent Toolbox through its real commands, with the stand-in Codex.
use super::Rig;
use crate::toolbox::{self, config};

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
