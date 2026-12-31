//! Reusable post-turn checks and bounded agent feedback.
use crate::{
    agent::AgentEvent,
    checks::{self, CheckKind},
    AppState,
};
use std::{
    collections::HashMap,
    path::Path,
    sync::{LazyLock, Mutex},
};
use crate::AppHandle;

pub const ORBIT_SKILL: &str = "orbit:checks";

pub fn should_run(
    setting: &str,
    changed_files: bool,
    is_error: bool,
    interrupted: bool,
    simplify_active: bool,
    routine_quiet: bool,
) -> bool {
    matches!(setting, "report" | "fix")
        && changed_files
        && !is_error
        && !interrupted
        && !simplify_active
        && !routine_quiet
}

pub fn failure_tail(output: &str, max_lines: usize, max_bytes: usize) -> String {
    // Strip CSI, OSC (BEL or ST terminated), and other two-byte ANSI escapes.
    let mut clean = String::new();
    let mut chars = output.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            clean.push(c);
            continue;
        }
        match chars.next() {
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\u{7}' || (c == '\u{1b}' && chars.peek() == Some(&'\\')) {
                        if c == '\u{1b}' {
                            chars.next();
                        }
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    let lines: Vec<_> = clean.lines().collect();
    let text = lines[lines.len().saturating_sub(max_lines)..].join("\n");
    let mut start = text.len().saturating_sub(max_bytes);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    text[start..].to_string()
}

pub fn fix_prompt(cmd: &str, tail: &str, attempt: u32, max: u32) -> String {
    format!("Orbit ran `{cmd}` after your last turn and it failed (attempt {attempt} of {max}). Fix the cause, not the test, then stop. Output:\n```\n{tail}\n```")
}

#[derive(Debug, PartialEq)]
pub enum Action {
    Nothing,
    Report,
    SendFix,
}

pub fn next_action(
    setting: &str,
    result_kind: CheckKind,
    attempts_so_far: u32,
    max: u32,
) -> Action {
    if setting == "off" || result_kind == CheckKind::Pass {
        Action::Nothing
    } else if setting == "fix" && attempts_so_far < max {
        Action::SendFix
    } else {
        Action::Report
    }
}

#[derive(Default)]
struct WorkspaceChecks {
    attempts: u32,
    generation: u64,
    head: Option<String>,
    running: bool,
    pending: Option<Job>,
}
#[derive(Clone)]
struct Job {
    generation: u64,
    saved: bool,
    head: Option<String>,
}
static WORKSPACES: LazyLock<Mutex<HashMap<String, WorkspaceChecks>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn on_event(state: &AppState, id: &str, event: &AgentEvent) {
    if matches!(
        event,
        AgentEvent::TurnStarted | AgentEvent::TurnCompleted { .. }
    ) {
        let mut all = crate::relock(&WORKSPACES);
        let entry = all.entry(id.into()).or_default();
        entry.generation += 1;
        entry.pending = None;
    }
    if let AgentEvent::UserMessage { skill, .. } = event {
        // The HEAD baseline only matters when checks will run; skip the git call otherwise.
        let enabled = state.settings().turn_checks != "off";
        let ws = enabled.then(|| state.db().workspace(id).ok()).flatten();
        let head =
            ws.and_then(|ws| crate::git::run(Path::new(&ws.path), &["rev-parse", "HEAD"]).ok());
        let mut all = crate::relock(&WORKSPACES);
        let entry = all.entry(id.into()).or_default();
        entry.generation += 1;
        entry.pending = None;
        entry.head = head;
        if skill.as_deref() != Some(ORBIT_SKILL) {
            entry.attempts = 0;
        }
    }
}

/// Drops a waiting check and ignores the result of a running one: the code it was about is gone.
pub fn cancel(id: &str) {
    let mut all = crate::relock(&WORKSPACES);
    let entry = all.entry(id.into()).or_default();
    entry.generation += 1;
    entry.pending = None;
}

pub fn generation(id: &str) -> u64 {
    crate::relock(&WORKSPACES)
        .get(id)
        .map(|s| s.generation)
        .unwrap_or(0)
}

#[allow(clippy::too_many_arguments)]
pub fn after_turn(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    generation: u64,
    saved: bool,
    error: bool,
    interrupted: bool,
    simplify: bool,
    routine: bool,
) {
    if crate::goals::active(state, id) || crate::orchestrator::active_workspace(state, id) { return; }
    // Turn checks run on this PC; skipped for remote workspaces in this Preview.
    let remote = state.db().workspace(id).map(|w| crate::targets::refuses(&w, crate::agent::transport::Feature::TurnChecks)).unwrap_or(false);
    if remote { return; }
    let mut all = crate::relock(&WORKSPACES);
    let entry = all.entry(id.into()).or_default();
    if entry.generation != generation {
        return;
    }
    if !should_run(
        &state.settings().turn_checks,
        true,
        error,
        interrupted,
        simplify,
        routine,
    ) {
        return;
    }
    entry.pending = Some(Job {
        generation: entry.generation,
        saved,
        head: entry.head.clone(),
    });
    if entry.running {
        return;
    }
    entry.running = true;
    drop(all);
    let (app, state, id) = (app.clone(), state.clone(), id.to_string());
    tauri::async_runtime::spawn_blocking(move || loop {
        let job = {
            let mut all = crate::relock(&WORKSPACES);
            let entry = all.get_mut(&id).unwrap();
            match entry.pending.take() {
                Some(job) => job,
                None => {
                    entry.running = false;
                    return;
                }
            }
        };
        // An internal error ends this check, not every later one of the chat.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_job(&app, &state, &id, job)));
    });
}

fn current(id: &str, generation: u64) -> bool {
    crate::relock(&WORKSPACES)
        .get(id)
        .is_some_and(|s| s.generation == generation)
}

fn readonly(state: &AppState, ws: &crate::Workspace) -> bool {
    crate::resolve_profile(state, ws).is_some_and(|p| p.readonly)
}

pub fn run_check(state: &AppState, path: &Path, command: &str) -> checks::CheckResult {
    let trusted = state.db().require_trusted_worktree(path, "running checks");
    if let Err(e) = trusted {
        return checks::CheckResult { ok: false, kind: CheckKind::Fail, command: command.into(), output_tail: e.to_string(), duration_ms: 0 };
    }
    checks::run(path, command, crate::trunk::run_options(state))
}

fn run_job(app: &AppHandle, state: &AppState, id: &str, job: Job) {
    // A toolbox run checks its own work, and takes no fix request while it does.
    if crate::goals::active(state, id) || crate::orchestrator::active_workspace(state, id) || crate::toolbox::busy(id) { return; }
    let Ok(ws) = state.db().workspace(id) else {
        return;
    };
    if ws.status == "running" {
        return;
    }
    if readonly(state, &ws) {
        return;
    }
    // Saving a file in an untrusted project is allowed; its checks do not run.
    let trusted = state.db().require_trusted_repo(&ws.repo_id, "running checks");
    if trusted.is_err() {
        return;
    }
    let wt = Path::new(&ws.path);
    let head = crate::git::run(wt, &["rev-parse", "HEAD"]).ok();
    if !job.saved && head == job.head && crate::git::is_clean(wt) {
        return;
    }
    let Some(command) = crate::trunk::resolve_command(state, &ws) else {
        return;
    };
    let settings = state.settings();
    if settings.turn_checks == "off" || !current(id, job.generation) {
        return;
    }
    let max = settings.turn_check_retries as u32;
    let attempts = crate::relock(&WORKSPACES).get(id).unwrap().attempts;
    {
        let _operation = crate::rewind::operation_lock(id);
        if !current(id, job.generation) {
            return;
        }
        crate::on_agent_event(
            app,
            state,
            id,
            AgentEvent::Checks {
                status: "running".into(),
                command: command.clone(),
                tail: None,
                attempt: attempts,
                max,
                duration_ms: None,
                change: None,
            },
        );
    }
    let before = crate::change_record::fingerprint(state, &ws);
    let result = run_check(state, wt, &command);
    let change = before.filter(|b| crate::change_record::fingerprint(state, &ws).as_ref() == Some(b));
    // Serialize the stale check and send against composer sends and rewind operations.
    let _operation = crate::rewind::operation_lock(id);
    if !current(id, job.generation) {
        return;
    }
    let settings = state.settings();
    if settings.turn_checks == "off" || crate::simplify::active(id) || crate::goals::active(state, id) {
        return;
    }
    let routine = state
        .db()
        .running_run_for_workspace(id)
        .ok()
        .flatten()
        .is_some();
    let ws = state.db().workspace(id).ok();
    if routine
        || ws
            .as_ref()
            .is_none_or(|ws| ws.status == "running" || readonly(state, ws))
    {
        return;
    }
    let action = next_action(
        &settings.turn_checks,
        result.kind,
        attempts,
        settings.turn_check_retries as u32,
    );
    let tail = failure_tail(&result.output_tail, 60, 6000);
    let status = match result.kind {
        CheckKind::Pass => "passed",
        CheckKind::Fail => "failed",
        CheckKind::TimedOut => "timedOut",
        CheckKind::InstallFailed => "installFailed",
    };
    let attempt = attempts + u32::from(action == Action::SendFix);
    crate::on_agent_event(
        app,
        state,
        id,
        AgentEvent::Checks {
            status: status.into(),
            command: command.clone(),
            tail: (!result.ok).then(|| tail.clone()),
            attempt,
            max: settings.turn_check_retries as u32,
            duration_ms: Some(result.duration_ms),
            change,
        },
    );
    let updated = state.db().set_checks(id, !result.ok, &command, &tail).ok();
    if let Some(ws) = updated {
        crate::emit_workspace(app, &ws);
    }
    if action == Action::SendFix {
        crate::relock(&WORKSPACES).get_mut(id).unwrap().attempts = attempt;
        let prompt = fix_prompt(&command, &tail, attempt, settings.turn_check_retries as u32);
        if crate::send(
            app,
            state,
            id,
            prompt.clone(),
            Some(ORBIT_SKILL.into()),
            prompt,
        )
        .is_err()
        {
            let updated = state.db().set_checks(id, true, &command, &tail).ok();
            if let Some(ws) = updated {
                crate::emit_workspace(app, &ws);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn check_events_round_trip_and_persist() {
        for status in ["running", "passed", "failed", "timedOut", "installFailed"] {
            let event = AgentEvent::Checks {
                status: status.into(),
                command: "npm test".into(),
                tail: Some("oops".into()),
                attempt: 1,
                max: 2,
                duration_ms: Some(12000),
                change: None,
            };
            assert!(event.is_persistent());
            let json = serde_json::to_string(&event).unwrap();
            assert_eq!(serde_json::from_str::<AgentEvent>(&json).unwrap(), event);
            assert!(json.contains("durationMs"));
        }
    }
    #[test]
    fn skip_conditions() {
        assert!(should_run("report", true, false, false, false, false));
        assert!(should_run("fix", true, false, false, false, false));
        assert!(!should_run("off", true, false, false, false, false));
        assert!(!should_run("fix", false, false, false, false, false));
        for i in 0..4 {
            let mut flags = [false; 4];
            flags[i] = true;
            assert!(!should_run(
                "fix", true, flags[0], flags[1], flags[2], flags[3]
            ));
        }
    }
    #[test]
    fn tail_strips_ansi_and_bounds_lines_and_bytes() {
        assert_eq!(
            failure_tail("old\n\x1b[31mred\x1b[0m\n\x1b]0;title\x07last", 2, 6000),
            "red\nlast"
        );
        assert_eq!(failure_tail("\x1b]title\x1b\\ok", 60, 6000), "ok");
        assert_eq!(failure_tail("a\u{1f600}z", 60, 4), "z");
        assert_eq!(failure_tail("abc", 0, 6000), "");
        assert_eq!(failure_tail("abc", 60, 0), "");
        let big = (0..100).map(|n| format!("{n}\n")).collect::<String>();
        assert_eq!(failure_tail(&big, 60, 6000).lines().count(), 60);
    }
    #[test]
    fn prompt_is_exact() {
        assert_eq!(fix_prompt("npm test", "oops", 1, 2), "Orbit ran `npm test` after your last turn and it failed (attempt 1 of 2). Fix the cause, not the test, then stop. Output:\n```\noops\n```");
    }
    #[test]
    fn retry_decisions() {
        for kind in [
            CheckKind::Pass,
            CheckKind::Fail,
            CheckKind::TimedOut,
            CheckKind::InstallFailed,
        ] {
            assert_eq!(next_action("off", kind, 0, 2), Action::Nothing);
            assert_eq!(
                next_action("report", kind, 0, 2),
                if kind == CheckKind::Pass {
                    Action::Nothing
                } else {
                    Action::Report
                }
            );
        }
        assert_eq!(next_action("fix", CheckKind::Pass, 0, 2), Action::Nothing);
        assert_eq!(next_action("fix", CheckKind::Fail, 0, 2), Action::SendFix);
        assert_eq!(next_action("fix", CheckKind::Fail, 1, 2), Action::SendFix);
        for (attempts, max) in [(0, 0), (2, 2), (3, 2)] {
            assert_eq!(
                next_action("fix", CheckKind::Fail, attempts, max),
                Action::Report
            );
        }
        for kind in [CheckKind::TimedOut, CheckKind::InstallFailed] {
            assert_eq!(next_action("fix", kind, 0, 2), Action::SendFix);
        }
    }
}
