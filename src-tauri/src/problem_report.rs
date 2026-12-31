//! "Report a problem": text the user can hand to the maintainer. Orbit never sends it.
//! Only versions, counts, fixed names and the diagnostics labels go in. Nothing the user, a repository or
//! an agent wrote does, apart from the two boxes the user fills in, which are masked.
use crate::{maintenance, settings::Settings, toolbox::Masker, AppState};
use serde::Serialize;
use std::path::PathBuf;

/// The views and dialogs the window can name. Anything else is "other".
const SCREENS: [&str; 14] = ["new chat", "plugins", "memory", "code", "workspace", "inbox", "issues", "settings", "routines", "attempts", "review", "control", "board", "toolbox"];
/// The newest lines of the diagnostics log that go in, so the report still fits in a GitHub issue.
const LOG_LINES: usize = 200;

/// Version numbers only: never where a tool is, or who is signed in to it.
#[derive(Debug, Default)]
struct Tools {
    windows: Option<String>,
    webview: Option<String>,
    claude: Option<String>,
    codex: Option<String>,
    gh: Option<String>,
    git: Option<String>,
}

/// `10.0.26100.2314` out of `Microsoft Windows [Version 10.0.26100.2314]`, in any language.
fn windows_version(text: &str) -> Option<String> {
    text.split(|c: char| !c.is_ascii_digit() && c != '.').find(|t| t.matches('.').count() >= 2).map(str::to_string)
}

async fn tools(state: &AppState) -> Tools {
    let os = async {
        if !cfg!(windows) {
            return None;
        }
        maintenance::probe("cmd", &["/C", "ver"], &state.home).await.and_then(|(_, text)| windows_version(&text))
    };
    let (env, windows) = tokio::join!(maintenance::environment_info(&state.home, true), os);
    Tools { windows, webview: tauri::webview_version().ok(), claude: env.claude.version, codex: env.codex.version, gh: env.gh.version, git: env.git.version }
}

/// The wire name of one of Orbit's own enums.
fn name(value: impl Serialize) -> String {
    serde_json::to_value(value).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_else(|| "unknown".into())
}

fn screen_name(screen: &str) -> &str {
    SCREENS.iter().find(|s| **s == screen).copied().unwrap_or("other")
}

/// Settings that change what agents may do, where they differ from a plain install.
fn safety(s: &Settings) -> Vec<String> {
    let d = Settings::default();
    // A value Orbit does not know could be anything, so only its own names are repeated.
    let known = |value: &str, allowed: &[&str]| allowed.iter().find(|a| **a == value).copied().unwrap_or("other").to_string();
    let on = |on: bool| if on { "on" } else { "off" }.to_string();
    [
        ("Approvals", known(&s.approvals_mode, &["off", "rules"]), known(&d.approvals_mode, &["off", "rules"])),
        ("Claude access", known(&s.claude_permission_mode, crate::settings::PERMISSION_MODES), d.claude_permission_mode.clone()),
        ("Codex sandbox", known(&s.codex_sandbox, crate::settings::SANDBOXES), d.codex_sandbox.clone()),
        ("Full access for automation", on(s.allow_automation_full_access), on(d.allow_automation_full_access)),
        ("Update checks", on(s.update_checks), on(d.update_checks)),
        ("Ship checks", known(&s.checks_mode, crate::settings::CHECKS_MODES), d.checks_mode.clone()),
        ("Phone access", on(s.remote_enabled), on(d.remote_enabled)),
        ("Orbit MCP server", on(s.mcp_server), on(d.mcp_server)),
    ]
    .into_iter()
    .filter(|(_, now, usual)| now != usual)
    .map(|(label, now, _)| format!("- {label}: {now}"))
    .collect()
}

/// Everything in the report that Orbit fills in.
fn details(state: &AppState, screen: &str, opened_from: Option<&str>, theme: &str, tools: &Tools) -> String {
    let version = |v: &Option<String>| v.clone().unwrap_or_else(|| "not found".into());
    let mut out = format!(
        "## App\n\n- Orbit: {} ({} build)\n- System: {}{}, {}\n- WebView2: {}\n- claude: {}\n- codex: {}\n- gh: {}\n- git: {}\n",
        env!("CARGO_PKG_VERSION"),
        if cfg!(debug_assertions) { "debug" } else { "release" },
        if cfg!(windows) { "Windows" } else { std::env::consts::OS },
        tools.windows.as_ref().map(|v| format!(" {v}")).unwrap_or_default(),
        std::env::consts::ARCH,
        version(&tools.webview),
        version(&tools.claude),
        version(&tools.codex),
        version(&tools.gh),
        version(&tools.git),
    );
    out.push_str(&format!("\n## Where\n\n- Screen: {}\n", screen_name(screen)));
    if let Some(from) = opened_from {
        out.push_str(&format!("- Before that: {}\n", screen_name(from)));
    }
    out.push_str(&format!("- Theme: {}\n", if theme == "light" { "light" } else { "dark" }));

    let settings = state.settings();
    // Bound one at a time: the database lock must not be held twice.
    let projects = state.db().repos();
    let workspaces = state.db().workspaces();
    let runs = state.db().toolbox_runs(None);
    out.push_str("\n## Counts\n\n");
    match (projects, workspaces) {
        (Ok(projects), Ok(workspaces)) => out.push_str(&format!(
            "- Projects: {}\n- Workspaces: {}\n- Running: {}\n",
            projects.len(),
            workspaces.len(),
            workspaces.iter().filter(|w| w.status == "running").count()
        )),
        _ => out.push_str("The database could not be read.\n"),
    }

    let changed = safety(&settings);
    out.push_str("\n## Safety settings that differ from the default\n\n");
    out.push_str(&if changed.is_empty() { "None\n".to_string() } else { format!("{}\n", changed.join("\n")) });

    out.push_str("\n## Latest Toolbox run\n\n");
    match runs.ok().and_then(|r| r.into_iter().next()) {
        Some(rec) => {
            let run = &rec.run;
            let lanes: Vec<String> = run.lanes.iter().map(|l| name(l.status)).collect();
            out.push_str(&format!(
                "- State: {}\n- Step: {}\n- Passes: {} of {}\n- Tokens: {}\n- Reviewers: {}\n",
                name(run.state),
                name(rec.internal.next),
                run.iteration,
                run.max_iterations,
                run.tokens_used,
                if lanes.is_empty() { "none".to_string() } else { lanes.join(", ") },
            ));
        }
        None => out.push_str("None\n"),
    }

    out.push_str("\n## Diagnostics log\n\n```text\n");
    match crate::diagnostics::report(&state.home) {
        Ok(log) => {
            let lines: Vec<&str> = log.lines().collect();
            for line in &lines[lines.len().saturating_sub(LOG_LINES)..] {
                out.push_str(line);
                out.push('\n');
            }
        }
        Err(_) => out.push_str("The log could not be read.\n"),
    }
    out.push_str("```\n");
    out
}

/// The user's own words with known secrets and their home folder taken out.
fn mask(state: &AppState, text: &str) -> String {
    let projects = state.db().repos();
    let dirs: Vec<PathBuf> = projects.unwrap_or_default().into_iter().map(|r| PathBuf::from(r.path)).collect();
    let text = Masker::load(&dirs.iter().map(PathBuf::as_path).collect::<Vec<_>>()).mask(text);
    let var = |a: &str, b: &str| std::env::var(a).or_else(|_| std::env::var(b)).unwrap_or_default();
    crate::run_export::redact(&text, &var("USERPROFILE", "HOME"), &var("USERNAME", "USER"), true)
}

fn compose(state: &AppState, happened: &str, expected: &str, details: &str) -> String {
    let mut out = "# Orbit problem report\n".to_string();
    for (title, text) in [("What happened", happened), ("What I expected", expected)] {
        let text = text.trim();
        if !text.is_empty() {
            out.push_str(&format!("\n## {title}\n\n{}\n", mask(state, text)));
        }
    }
    format!("{out}\n{details}")
}

/// Gathered once when the dialog opens: asking the tools for their versions takes a moment.
#[tauri::command]
pub async fn problem_report_details(state: tauri::State<'_, AppState>, screen: String, opened_from: Option<String>, theme: String) -> Result<String, String> {
    let state = state.inner().clone();
    let tools = tools(&state).await;
    tauri::async_runtime::spawn_blocking(move || details(&state, &screen, opened_from.as_deref(), &theme, &tools)).await.map_err(crate::err)
}

/// The whole report, exactly as it is shown, copied and saved.
#[tauri::command]
pub async fn problem_report(state: tauri::State<'_, AppState>, happened: String, expected: String, details: String) -> Result<String, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || compose(&state, &happened, &expected, &details)).await.map_err(crate::err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_tests::Rig;
    use crate::db::{Repo, Workspace};
    use crate::toolbox::{config, runs};

    #[test]
    fn a_report_holds_no_names_paths_prompts_or_tokens() {
        let rig = Rig::new(true);
        rig.settings(|s| {
            s.approvals_mode = "rules".into();
            s.branch_prefix = "secret-prefix/".into();
            s.default_model_claude = "secret-model".into();
            s.local_url = "http://secret-host:1234".into();
            s.local_api_key = "sk-secretsecretsecret".into();
        });
        {
            let db = rig.state.db();
            db.insert_repo(&Repo { id: "s".into(), name: "secret-repo".into(), path: r"C:\Users\secret-person\secret-repo".into(), base_branch: "secret-base".into(), trusted: true }).unwrap();
            db.insert_workspace(&Workspace { id: "secret-id".into(), repo_id: "s".into(), name: "secret task".into(), agent: "claude".into(), path: "/home/secret-person/work".into(), branch: "secret/branch".into(), status: "running".into(), ..Default::default() }).unwrap();
            let toolbox = config::templates().remove(0);
            let run: runs::ToolboxRun = serde_json::from_value(serde_json::json!({
                "id": "secret-run", "repoId": "s", "workspaceId": "secret-id", "toolboxId": "secret-box", "toolboxName": "secret toolbox",
                "task": "secret prompt", "state": "failed", "resumeFrom": null, "iteration": 2, "maxIterations": 3,
                "plan": { "summary": "secret plan", "filesToModify": ["secret.rs"] },
                "lanes": [{ "id": "secret-lane", "status": "findings", "summary": "secret summary", "counts": { "critical": 0, "high": 1, "medium": 0, "low": 0, "nit": 0 } }],
                "findings": [{ "signature": "secret", "lane": "secret-lane", "severity": "high", "file": "secret.rs", "line": 1, "title": "secret finding", "description": "secret", "suggestedFix": null, "status": "open" }],
                "tests": { "ok": false, "command": "secret command", "tail": "secret output" },
                "tokensUsed": 4321, "maxTokens": null, "activeSeconds": 1, "maxMinutes": null, "additions": 1, "deletions": 1, "files": 1,
                "reason": "secret reason", "prUrl": "https://github.com/secret-person/secret-repo/pull/1", "createdAt": 1, "updatedAt": 1
            }))
            .unwrap();
            db.save_toolbox_run(&runs::Record { run, internal: runs::Internal::new(toolbox, config::Source::Template) }).unwrap();
        }
        crate::diagnostics::note(&rig.state.home, "ship failed");
        std::fs::write(rig.state.home.join("diagnostics.previous.log"), "1 secret line\n2 turn failed secret\n").unwrap();
        let tools = Tools { git: Some("2.47.1".into()), ..Default::default() };
        let out = details(&rig.state, "secret-screen", Some("board"), "dark", &tools);
        assert!(!out.to_lowercase().contains("secret"), "{out}");
        for want in ["Screen: other", "Before that: board", "git: 2.47.1", "claude: not found", "Projects: 2", "Running: 1", "Approvals: rules", "State: failed", "Passes: 2 of 3", "Tokens: 4321", "Reviewers: findings", "ship failed"] {
            assert!(out.contains(want), "{want} is missing from {out}");
        }
    }

    #[test]
    fn the_users_own_words_are_masked() {
        let rig = Rig::new(true);
        std::fs::write(rig.tmp.path().join("repo/.env"), "DB_PASSWORD=correcthorsebattery\n").unwrap();
        let out = compose(&rig.state, "It printed correcthorsebattery and ghp_abcdefgh12345678", "  ", "## App\n");
        assert!(out.contains("## What happened") && !out.contains("What I expected") && out.ends_with("## App\n"), "{out}");
        assert!(!out.contains("correcthorse") && !out.contains("ghp_"), "{out}");
    }

    #[test]
    fn windows_version_is_read_in_any_language() {
        assert_eq!(windows_version("\r\nMicrosoft Windows [Version 10.0.26100.2314]\r\n").as_deref(), Some("10.0.26100.2314"));
        assert_eq!(windows_version("Microsoft Windows [versión 10.0.22631.1]").as_deref(), Some("10.0.22631.1"));
        assert_eq!(windows_version("nothing"), None);
    }
}
