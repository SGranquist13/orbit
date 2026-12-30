//! Persistent, Orbit-driven objectives. Checks and model calls run outside the event thread.
use crate::{
    agent::{AgentEvent, Command},
    db,
    turn_checks::failure_tail,
    AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap},
    hash::{Hash, Hasher},
    path::Path,
    sync::{LazyLock, Mutex},
};
use crate::AppHandle;
use tauri::{Emitter, State};

pub const ORBIT_SKILL: &str = "orbit:goal";
pub const REPEAT_TURNS: usize = 3;
pub const MAX_HISTORY: usize = 50;
pub const ERROR_RETRIES: usize = 2;
pub const TAIL_BYTES: usize = 6000;
pub const PROMPT_BYTES: usize = 24000;

#[cfg(test)]
mod test_first_tests {
    use super::*;
    #[test]
    fn prompt_limits_work_to_failing_tests() {
        let p = test_first_prompt("sum adds", &["node test.js".into()], &["**/*test*".into()]);
        for s in ["sum adds", "node test.js", "**/*test*", "ONLY", "fail", "stop", "Commit nothing"] { assert!(p.contains(s), "{s}"); }
    }
    #[test]
    fn globs_cover_root_nested_and_windows_paths() {
        let files = ["test.js", "src/a.spec.ts", "tests/a.js", "src/__tests__/a.ts", "src\\test\\a.ts", "sum.js"].map(String::from);
        assert_eq!(outside_globs(&files, &crate::settings::Settings::default().test_globs), vec!["sum.js"]);
        assert_eq!(outside_globs(&files, &[]), files);
        assert_eq!(outside_globs(&["src/a.ts".into()], &["[".into()]), vec!["src/a.ts"]);
    }
    #[test]
    fn phase_gate_requires_allowed_changes_and_failed_checks() {
        let files = vec!["test.js".into()];
        assert_eq!(test_phase_decision(&["sum.js".into()], &files, Some(false)), TestPhaseDecision::Outside(vec!["sum.js".into()]));
        assert_eq!(test_phase_decision(&[], &files, Some(true)), TestPhaseDecision::PassesAlready);
        assert_eq!(test_phase_decision(&[], &files, Some(false)), TestPhaseDecision::Implement);
        assert_eq!(test_phase_decision(&[], &[], Some(false)), TestPhaseDecision::MissingEvidence);
        assert_eq!(test_phase_decision(&[], &files, None), TestPhaseDecision::MissingEvidence);
    }
    #[test]
    fn shrinking_rule_warns_for_deletion_or_net_removal_only() {
        assert!(shrinking_test(true, 10, 0));
        assert!(shrinking_test(false, 2, 3));
        assert!(!shrinking_test(false, 3, 3));
        assert!(!shrinking_test(false, 4, 3));
        assert!(!shrinking_test(false, 0, 0));
    }

    #[test]
    fn git_evidence_includes_committed_dirty_untracked_and_deleted_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let git = |args: &[&str]| crate::git::run(path, args).unwrap();
        let commit = || {
            git(&["add", "-A"]);
            git(&["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "step"]);
            git(&["rev-parse", "HEAD"])
        };
        git(&["init", "-q"]);
        std::fs::write(path.join("sum.js"), "exports.sum = () => 0;\n").unwrap();
        let start = commit();
        std::fs::write(path.join("test.js"), "assert(sum(1, 2) === 3);\nassert(sum(2, 2) === 4);\n").unwrap();
        assert_eq!(changed_since(path, &start).unwrap(), vec!["test.js"]);
        let red = commit();
        assert_eq!(changed_since(path, &start).unwrap(), vec!["test.js"]);
        let mut g = super::tests::goal();
        g.red_sha = Some(red);
        g.red_files = vec!["test.js".into()];
        assert!(weakened_tests(path, &g).unwrap().is_empty());
        std::fs::write(path.join("test.js"), "assert(sum(1, 2) === 3);\n").unwrap();
        assert_eq!(weakened_tests(path, &g).unwrap(), vec!["test.js"]);
        commit(); // Detection must survive Orbit's save point.
        assert_eq!(weakened_tests(path, &g).unwrap(), vec!["test.js"]);
        std::fs::remove_file(path.join("test.js")).unwrap();
        assert_eq!(weakened_tests(path, &g).unwrap(), vec!["test.js"]);
        std::fs::write(path.join("sum.js"), "exports.sum = (a, b) => a + b;\n").unwrap();
        std::fs::write(path.join("new file.txt"), "untracked").unwrap();
        assert_eq!(changed_since(path, &start).unwrap(), vec!["new file.txt", "sum.js"]);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Goal {
    pub id: String,
    pub workspace_id: String,
    pub objective: String,
    pub checks: Vec<String>,
    pub test_first: bool,
    pub phase: String,
    pub start_sha: Option<String>,
    pub red_sha: Option<String>,
    pub red_tail: Option<String>,
    pub red_files: Vec<String>,
    pub test_warning_sent: bool,
    pub max_turns: u32,
    pub max_tokens: Option<u64>,
    pub max_minutes: Option<u32>,
    pub status: String,
    pub reason: Option<String>,
    pub turns_used: u32,
    pub tokens_used: u64,
    pub started_at: i64,
    pub updated_at: i64,
    pub last_check: Option<Vec<Check>>,
    pub history: Vec<TurnSig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub command: String,
    pub ok: bool,
    pub tail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TurnSig {
    pub failing_hash: Option<u64>,
    pub tools: BTreeSet<String>,
    pub tool_sequence: Vec<String>,
    pub changed_files: bool,
    #[serde(default)]
    pub error: bool,
}

#[derive(Debug, PartialEq)]
pub enum Marker {
    None,
    Done,
    Blocked(String),
}
#[derive(Debug, Clone, PartialEq)]
pub enum StuckReason {
    RepeatedChecks,
    NoChanges,
    RepeatedTools,
}
impl std::fmt::Display for StuckReason {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::RepeatedChecks => "The same checks failed three turns in a row",
            Self::NoChanges => "No files changed in three turns while checks failed",
            Self::RepeatedTools => "The same tool calls repeated three turns in a row",
        })
    }
}
#[derive(Debug, PartialEq)]
pub enum Decision {
    Done,
    Continue,
    Budget(&'static str),
    Stuck(StuckReason),
    Blocked(String),
    Failed(String),
}

fn clip(s: &str, max: usize) -> &str {
    let mut end = s.len().min(max);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}
pub fn test_first_prompt(objective: &str, checks: &[String], test_globs: &[String]) -> String {
    format!("Objective:\n{}\n\nONLY add or change tests that capture the objective and currently fail. Touch no files outside these test globs:\n{}\nAcceptance checks:\n{}\nDo not implement source changes. Commit nothing; Orbit saves the turn. Then stop.", clip(objective, 12000), clip(&test_globs.join("\n"), 4000), clip(&checks.join("\n"), 6000))
}
pub fn outside_globs(files: &[String], globs: &[String]) -> Vec<String> {
    let matcher = crate::setup::matcher(Path::new("."), globs).ok();
    files.iter().filter(|file| {
        let normalized = file.replace('\\', "/");
        !matcher.as_ref().is_some_and(|m| m.matched(Path::new(&normalized), false).is_whitelist())
    }).cloned().collect()
}
#[derive(Debug, PartialEq)]
pub enum TestPhaseDecision { Outside(Vec<String>), PassesAlready, MissingEvidence, Implement }
pub fn test_phase_decision(outside: &[String], files: &[String], pass: Option<bool>) -> TestPhaseDecision {
    if !outside.is_empty() { TestPhaseDecision::Outside(outside.to_vec()) }
    else if pass == Some(true) { TestPhaseDecision::PassesAlready }
    else if files.is_empty() || pass.is_none() { TestPhaseDecision::MissingEvidence }
    else { TestPhaseDecision::Implement }
}
pub fn shrinking_test(deleted: bool, added: u64, removed: u64) -> bool { deleted || removed > added }
fn changed_since(path: &Path, sha: &str) -> anyhow::Result<Vec<String>> {
    let mut files: BTreeSet<String> = crate::git::run_raw(path, &["diff", "--no-renames", "--name-only", "-z", sha, "--"])?.split('\0').filter(|s| !s.is_empty()).map(String::from).collect();
    files.extend(crate::git::run_raw(path, &["ls-files", "--others", "--exclude-standard", "-z"])?.split('\0').filter(|s| !s.is_empty()).map(String::from));
    Ok(files.into_iter().collect())
}
fn weakened_tests(path: &Path, g: &Goal) -> anyhow::Result<Vec<String>> {
    let Some(red) = &g.red_sha else { return Ok(vec![]); };
    let mut warnings = vec![];
    for file in &g.red_files {
        let deleted = !path.join(file).exists();
        let stat = crate::git::run_raw(path, &["diff", "--no-renames", "--numstat", red, "--", file])?;
        let mut nums = stat.split_whitespace();
        let added = nums.next().and_then(|n| n.parse().ok()).unwrap_or(0);
        let removed = nums.next().and_then(|n| n.parse().ok()).unwrap_or(0);
        if shrinking_test(deleted, added, removed) { warnings.push(file.clone()); }
    }
    Ok(warnings)
}
pub(crate) fn phase_reason(g: &Goal) -> String {
    let phase = if g.phase == "test" { "Writing a failing test" } else { "Implementing" };
    g.reason.as_ref().map(|r| format!("{phase}: {r}")).unwrap_or_else(|| phase.into())
}
pub fn goal_prompt(objective: &str, checks: &[String]) -> String {
    let checks = if checks.is_empty() {
        "No acceptance command is available. Orbit will use your DONE marker and an optional model judgement.".into()
    } else {
        format!(
            "Acceptance checks Orbit will run after every turn:\n{}",
            clip(&checks.join("\n"), 10000)
        )
    };
    format!("Objective:\n{}\n\n{checks}\n\nOrbit will keep sending follow-ups until the acceptance checks pass or the budget ends. Work in small verifiable steps. Commit nothing; Orbit's save points handle commits. End your turn with a line `GOAL: DONE` when you believe the objective is met, or `GOAL: BLOCKED <one question>` when you need the user. Otherwise just stop when the step is done.", clip(objective, PROMPT_BYTES / 2))
}
pub fn continue_prompt(objective: &str, results: &[Check], turn: u32, max_turns: u32) -> String {
    let mut failures = String::new();
    for c in results.iter().filter(|c| !c.ok) {
        if failures.len() >= PROMPT_BYTES / 2 {
            break;
        }
        failures.push_str(&format!(
            "\n`{}` failed:\n{}\n",
            clip(&c.command, 1000),
            failure_tail(&c.tail, 60, TAIL_BYTES)
        ));
    }
    format!("Objective:\n{}\nTurn {turn} of {max_turns}; {} turns remain.\n{}\nContinue toward the objective; take the next concrete step. Commit nothing. Use GOAL: DONE or GOAL: BLOCKED <one question> on the last line when appropriate.", clip(objective, 8000), max_turns.saturating_sub(turn), clip(&failures, PROMPT_BYTES / 2))
}
pub fn parse_marker(text: &str) -> Marker {
    let line = text.trim().lines().last().unwrap_or("").trim();
    let Some((prefix, rest)) = line.split_once(':') else {
        return Marker::None;
    };
    if !prefix.trim().eq_ignore_ascii_case("GOAL") {
        return Marker::None;
    }
    let rest = rest.trim();
    if rest.eq_ignore_ascii_case("DONE") {
        return Marker::Done;
    }
    let mut words = rest.splitn(2, char::is_whitespace);
    if words
        .next()
        .is_some_and(|w| w.eq_ignore_ascii_case("BLOCKED"))
    {
        if let Some(question) = words.next().map(str::trim).filter(|q| !q.is_empty()) {
            return Marker::Blocked(clip(question, 2000).into());
        }
    }
    Marker::None
}
fn hash(value: impl Hash) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}
pub fn signature(events: &[AgentEvent], results: &[Check], changed_files: bool) -> TurnSig {
    let failures: BTreeSet<_> = results
        .iter()
        .filter(|c| !c.ok)
        .map(|c| format!("{}:{}", c.command, failure_tail(&c.tail, 60, TAIL_BYTES)))
        .collect();
    let tool_sequence: Vec<String> = events
        .iter()
        .filter_map(|e| {
            if let AgentEvent::ToolCall { name, input, .. } = e {
                let target = [
                    "file_path",
                    "path",
                    "command",
                    "pattern",
                    "query",
                    "files",
                    "notebook_path",
                ]
                .iter()
                .filter_map(|k| input.get(k).map(|v| format!("{k}={v}")))
                .collect::<Vec<_>>()
                .join(";");
                Some(format!("{name}:{target}"))
            } else {
                None
            }
        })
        .collect();
    TurnSig {
        failing_hash: (!failures.is_empty()).then(|| hash(failures)),
        tools: tool_sequence.iter().cloned().collect(),
        tool_sequence,
        changed_files,
        error: events
            .iter()
            .any(|e| matches!(e, AgentEvent::TurnCompleted { is_error: true, .. })),
    }
}
pub fn stuck(history: &[TurnSig]) -> Option<StuckReason> {
    if history.len() < REPEAT_TURNS {
        return None;
    }
    let last = &history[history.len() - REPEAT_TURNS..];
    if last[0].failing_hash.is_some() && last.iter().all(|s| s.failing_hash == last[0].failing_hash)
    {
        return Some(StuckReason::RepeatedChecks);
    }
    if last
        .iter()
        .all(|s| !s.changed_files && s.failing_hash.is_some())
    {
        return Some(StuckReason::NoChanges);
    }
    if !last[0].tool_sequence.is_empty()
        && last
            .iter()
            .all(|s| s.tool_sequence == last[0].tool_sequence)
    {
        return Some(StuckReason::RepeatedTools);
    }
    None
}
pub fn decide(
    goal: &Goal,
    checks_all_pass: Option<bool>,
    marker: Marker,
    usage: u64,
    elapsed_ms: u64,
    stuck_reason: Option<StuckReason>,
) -> Decision {
    let errors = goal.history.iter().rev().take_while(|s| s.error).count();
    if errors > ERROR_RETRIES {
        return Decision::Failed("The agent failed three consecutive turns".into());
    }
    if errors == 0
        && (checks_all_pass == Some(true) || (checks_all_pass.is_none() && marker == Marker::Done))
    {
        return Decision::Done;
    }
    if let Marker::Blocked(q) = marker {
        return Decision::Blocked(q);
    }
    if goal.turns_used >= goal.max_turns {
        return Decision::Budget("turns");
    }
    if goal.max_tokens.is_some_and(|max| usage >= max) {
        return Decision::Budget("tokens");
    }
    if goal
        .max_minutes
        .is_some_and(|max| elapsed_ms >= u64::from(max) * 60000)
    {
        return Decision::Budget("minutes");
    }
    if errors == 0 {
        if let Some(reason) = stuck_reason {
            return Decision::Stuck(reason);
        }
    }
    Decision::Continue
}

// Generation invalidates in-flight checks/judgements on takeover, pause, stop and resume.
#[derive(Default)]
struct Stage {
    generation: u64,
    baseline: u64,
    goal_id: Option<String>,
    waiting: bool,
}
static STAGES: LazyLock<Mutex<HashMap<String, Stage>>> = LazyLock::new(Default::default);
fn generation(id: &str) -> u64 {
    crate::relock(&STAGES)
        .get(id)
        .map(|s| s.generation)
        .unwrap_or(0)
}
fn invalidate(id: &str) {
    crate::relock(&STAGES)
        .entry(id.into())
        .or_default()
        .generation += 1;
}
pub fn owns_turn(id: &str) -> bool {
    crate::relock(&STAGES)
        .get(id)
        .is_some_and(|s| s.waiting && s.goal_id.is_some())
}
pub fn active(state: &AppState, id: &str) -> bool {
    state
        .db()
        .goal_for_workspace(id)
        .ok()
        .flatten()
        .is_some_and(|g| g.status == "running")
}
pub(crate) fn snapshot(path: &str) -> u64 {
    let path = Path::new(path);
    let mut parts = vec![
        crate::git::run(path, &["rev-parse", "HEAD"]).unwrap_or_default(),
        crate::git::run(path, &["diff", "HEAD"]).unwrap_or_default(),
    ];
    if let Ok(files) = crate::git::run(path, &["ls-files", "--others", "--exclude-standard"]) {
        for file in files.lines() {
            parts.push(format!(
                "{file}:{}",
                hash(std::fs::read(path.join(file)).unwrap_or_default())
            ));
        }
    }
    hash(parts)
}
fn publish(app: &AppHandle, state: &AppState, g: &Goal) {
    crate::on_agent_event(
        app,
        state,
        &g.workspace_id,
        AgentEvent::Goal {
            status: g.status.clone(),
            reason: Some(phase_reason(g)),
            turn: g.turns_used,
            max_turns: g.max_turns,
        },
    );
    let _ = app.emit("goal-changed", g);
    crate::orchestrator::goal_changed(app, state, g);
}
fn transition(
    app: &AppHandle,
    state: &AppState,
    mut g: Goal,
    status: &str,
    reason: Option<String>,
) -> anyhow::Result<Goal> {
    invalidate(&g.workspace_id);
    g.status = status.into();
    g.reason = reason;
    g.updated_at = db::now();
    state.db().save_goal(&g)?;
    publish(app, state, &g);
    Ok(g)
}
pub fn pause_workspace(app: &AppHandle, state: &AppState, id: &str, reason: &str) {
    let goal = state.db().goal_for_workspace(id).ok().flatten();
    if let Some(g) = goal.filter(|g| g.status == "running") {
        let _ = transition(app, state, g, "paused", Some(reason.into()));
    }
}
pub fn on_event(app: &AppHandle, state: &AppState, id: &str, event: &AgentEvent) {
    match event {
        AgentEvent::UserMessage { skill, .. } => {
            if skill.as_deref() != Some(ORBIT_SKILL) {
                pause_workspace(app, state, id, "You took over");
            }
            invalidate(id);
            let goal = state
                .db()
                .goal_for_workspace(id)
                .ok()
                .flatten()
                .filter(|g| g.status == "running");
            let workspace = if goal.is_some() {
                state.db().workspace(id).ok()
            } else {
                None
            };
            let baseline = workspace.map(|ws| snapshot(&ws.path)).unwrap_or(0);
            let mut all = crate::relock(&STAGES);
            let stage = all.entry(id.into()).or_default();
            // A steer takes over the in-flight turn; its final Usage still belongs to this goal.
            if goal.is_some() || !stage.waiting {
                stage.goal_id = goal.map(|g| g.id);
                stage.waiting = stage.goal_id.is_some();
                stage.baseline = baseline;
            }
        }
        AgentEvent::TurnCompleted {
            interrupted: true, ..
        } => pause_workspace(app, state, id, "Interrupted"),
        _ => {}
    }
}
fn record_usage(g: &mut Goal, events: &[AgentEvent]) {
    g.turns_used = g.turns_used.saturating_add(1);
    let tokens = events
        .iter()
        .rev()
        .find_map(|e| {
            if let AgentEvent::Usage {
                input_tokens,
                output_tokens,
                cache_write_tokens,
                ..
            } = e
            {
                Some(
                    input_tokens
                        .saturating_add(*output_tokens)
                        .saturating_add(*cache_write_tokens),
                )
            } else {
                None
            }
        })
        .unwrap_or(0);
    g.tokens_used = g.tokens_used.saturating_add(tokens);
}

fn record_signature(history: &mut Vec<TurnSig>, sig: TurnSig) {
    history.push(sig);
    if history.len() > MAX_HISTORY {
        history.drain(..history.len() - MAX_HISTORY);
    }
}

pub fn after_turn(app: &AppHandle, state: &AppState, id: &str) {
    let _operation = crate::rewind::operation_lock(id);
    let owned = {
        let mut all = crate::relock(&STAGES);
        let Some(stage) = all.get_mut(id).filter(|s| s.waiting) else {
            return;
        };
        stage.waiting = false;
        stage.goal_id.clone()
    };
    let Some(goal_id) = owned else {
        return;
    };
    let goal = state.db().goal(&goal_id).ok().flatten();
    let Some(mut g) = goal else {
        return;
    };
    let events = state.db().events(id).unwrap_or_default();
    let events = crate::memory::turn_events(&events)
        .into_iter()
        .map(|e| e.event)
        .collect::<Vec<_>>();
    record_usage(&mut g, &events);
    g.updated_at = db::now();
    if state.db().save_goal(&g).is_err() {
        return;
    }
    if g.status != "running" {
        publish(app, state, &g);
        return;
    }
    let epoch = generation(id);
    let (app, state) = (app.clone(), state.clone());
    tauri::async_runtime::spawn_blocking(move || run_turn(&app, &state, g, events, epoch));
}

fn current(state: &AppState, g: &Goal, epoch: u64) -> bool {
    generation(&g.workspace_id) == epoch
        && state
            .db()
            .goal(&g.id)
            .ok()
            .flatten()
            .is_some_and(|now| now.status == "running" && now.turns_used == g.turns_used)
}
fn followup(state: &AppState, g: &Goal) -> String {
    if g.phase == "test" {
        return format!("{}\n{}", g.reason.as_deref().unwrap_or("Continue writing the failing test."), test_first_prompt(&g.objective, &g.checks, &state.settings().test_globs));
    }
    let prompt = if g.test_first {
        format!("{}\nThe failing test is in place; implement until it passes. Don't weaken or delete the tests from the first step.", continue_prompt(&g.objective, g.last_check.as_deref().unwrap_or(&[]), g.turns_used, g.max_turns))
    } else { continue_prompt(&g.objective, g.last_check.as_deref().unwrap_or(&[]), g.turns_used, g.max_turns) };
    format!(
        "{}\nTokens used: {} (limit: {}). Elapsed minutes: {} (limit: {}).",
        prompt,
        g.tokens_used,
        g.max_tokens
            .map(|n| n.to_string())
            .unwrap_or_else(|| "none".into()),
        (db::now() - g.started_at).max(0) / 60000,
        g.max_minutes
            .map(|n| n.to_string())
            .unwrap_or_else(|| "none".into())
    )
}
fn send_goal(app: &AppHandle, state: &AppState, g: &Goal, prompt: String) -> anyhow::Result<()> {
    crate::send(
        app,
        state,
        &g.workspace_id,
        prompt.clone(),
        Some(ORBIT_SKILL.into()),
        prompt,
    )
}
fn run_turn(app: &AppHandle, state: &AppState, mut g: Goal, events: Vec<AgentEvent>, epoch: u64) {
    let result = (|| -> anyhow::Result<()> {
        let ws = state.db().workspace(&g.workspace_id)?;
        if !current(state, &g, epoch) {
            return Ok(());
        }
        let changed = snapshot(&ws.path)
            != crate::relock(&STAGES)
                .get(&g.workspace_id)
                .map(|s| s.baseline)
                .unwrap_or(0);
        let mut results = vec![];
        for command in &g.checks {
            if !current(state, &g, epoch) {
                return Ok(());
            }
            crate::on_agent_event(
                app,
                state,
                &g.workspace_id,
                AgentEvent::Checks {
                    status: "running".into(),
                    command: command.clone(),
                    tail: None,
                    attempt: g.turns_used,
                    max: g.max_turns,
                    duration_ms: None,
                    change: None,
                },
            );
            let before = crate::change_record::fingerprint(state, &ws);
            let result = crate::turn_checks::run_check(state, Path::new(&ws.path), command);
            let change = before.filter(|b| crate::change_record::fingerprint(state, &ws).as_ref() == Some(b));
            let tail = failure_tail(&result.output_tail, 60, TAIL_BYTES);
            results.push(Check {
                command: command.clone(),
                ok: result.ok,
                tail: tail.clone(),
            });
            if !current(state, &g, epoch) {
                return Ok(());
            }
            crate::on_agent_event(
                app,
                state,
                &g.workspace_id,
                AgentEvent::Checks {
                    status: if result.ok { "passed" } else { "failed" }.into(),
                    command: command.clone(),
                    tail: (!result.ok).then_some(tail),
                    attempt: g.turns_used,
                    max: g.max_turns,
                    duration_ms: Some(result.duration_ms),
                    change,
                },
            );
        }
        let text = events
            .iter()
            .rev()
            .find_map(|e| {
                if let AgentEvent::Message { text } = e {
                    Some(text.as_str())
                } else {
                    None
                }
            })
            .unwrap_or("");
        let mut marker = parse_marker(text);
        if g.phase != "test" && results.is_empty()
            && marker == Marker::Done
            && state.settings().model_goal_judge != "off"
        {
            let prompt = format!(
                "Objective:\n{}\nAgent's final response:\n{}\nIs the objective met?",
                clip(&g.objective, 12000),
                clip(text, 12000)
            );
            let schema = serde_json::json!({"type":"object","properties":{"done":{"type":"boolean"}},"required":["done"]});
            let judgement = tauri::async_runtime::block_on(crate::llm::complete_json(
                state,
                crate::llm::Task::GoalJudge,
                "Judge whether the objective is met based on the evidence. Return JSON.",
                &prompt,
                &schema,
            ));
            if let Ok(Some(v)) = judgement {
                if v["done"].as_bool() == Some(false) {
                    marker = Marker::None;
                }
            }
        }
        let _operation = crate::rewind::operation_lock(&g.workspace_id);
        if !current(state, &g, epoch) {
            return Ok(());
        }
        let latest = state.db().goal(&g.id)?;
        if let Some(latest) = latest {
            g.max_turns = latest.max_turns;
        }
        record_signature(&mut g.history, signature(&events, &results, changed));
        g.last_check = Some(results.clone());
        g.updated_at = db::now();
        let mut decision = decide(
            &g,
            (g.phase != "test" && !results.is_empty()).then(|| results.iter().all(|c| c.ok)),
            if g.phase == "test" && marker == Marker::Done { Marker::None } else { marker },
            g.tokens_used,
            (db::now() - g.started_at).max(0) as u64,
            stuck(&g.history),
        );
        let mut next_prompt = None;
        let mut phase_message = None;
        let mut test_warning = false;
        if g.phase == "test" && !g.history.last().is_some_and(|s| s.error) {
            let files = changed_since(Path::new(&ws.path), g.start_sha.as_deref().ok_or_else(|| anyhow::anyhow!("Missing start SHA"))?)?;
            let outside = outside_globs(&files, &state.settings().test_globs);
            let gate = test_phase_decision(&outside, &files, (!results.is_empty()).then(|| results.iter().all(|c| c.ok)));
            match gate {
                TestPhaseDecision::Outside(files) => phase_message = Some(format!("You changed {}; revert them and only add tests", files.join(", "))),
                TestPhaseDecision::PassesAlready => phase_message = Some("Your new test passes already; make it capture the missing behaviour".into()),
                TestPhaseDecision::MissingEvidence => phase_message = Some("Add or change a test that captures the objective and fails the acceptance checks".into()),
                TestPhaseDecision::Implement => {
                    anyhow::ensure!(crate::git::is_clean(Path::new(&ws.path)), "Test first needs an Orbit save point; enable Save points and retry");
                    g.red_sha = Some(crate::git::run(Path::new(&ws.path), &["rev-parse", "HEAD"])?);
                    g.red_tail = Some(results.iter().filter(|c| !c.ok).map(|c| c.tail.clone()).collect::<Vec<_>>().join("\n"));
                    g.red_files = files;
                    g.phase = "implement".into();
                    g.history.clear();
                    phase_message = Some("Test failed first".into());
                    next_prompt = Some(format!("{}\nThe failing test is in place; implement until it passes. Don't weaken or delete the tests from the first step.", goal_prompt(&g.objective, &g.checks)));
                    if matches!(decision, Decision::Stuck(_)) { decision = Decision::Continue; }
                }
            }
        } else if g.test_first && !g.test_warning_sent {
            let weakened = weakened_tests(Path::new(&ws.path), &g)?;
            if !weakened.is_empty() {
                test_warning = true;
                g.test_warning_sent = true;
                let warning = format!("Warning: tests shrank or were deleted: {}. Restore the tests from the first step unless they were wrong; explain.", weakened.join(", "));
                crate::on_agent_event(app, state, &g.workspace_id, AgentEvent::Goal { status: "warning".into(), reason: Some(format!("Implementing: {warning}")), turn: g.turns_used, max_turns: g.max_turns });
                next_prompt = Some(format!("{}\n{warning}", followup(state, &g)));
                if decision == Decision::Done {
                    decision = decide(&g, Some(false), Marker::None, g.tokens_used,
                        (db::now() - g.started_at).max(0) as u64, None);
                }
            }
        }
        let (status, reason) = match decision {
            Decision::Done => ("done", Some("Acceptance criteria met".into())),
            Decision::Continue => ("running", phase_message),
            Decision::Budget(which) => ("budget", Some(format!("Goal {which} budget exhausted"))),
            Decision::Stuck(reason) => ("stuck", Some(reason.to_string())),
            Decision::Blocked(question) => ("blocked", Some(question)),
            Decision::Failed(message) => ("failed", Some(message)),
        };
        // A paused budget/stuck goal has not sent the warning to the agent yet.
        if test_warning && status != "running" {
            g.test_warning_sent = false;
        }
        let g = transition(app, state, g.clone(), status, reason)?;
        let failed = results.iter().find(|c| !c.ok);
        let updated = state
            .db()
            .set_checks(
                &g.workspace_id,
                failed.is_some(),
                failed.map(|c| c.command.as_str()).unwrap_or(""),
                failed.map(|c| c.tail.as_str()).unwrap_or(""),
            )
            .ok();
        if let Some(ws) = updated {
            crate::emit_workspace(app, &ws);
        }
        if status == "running" {
            if let Err(error) = send_goal(app, state, &g, next_prompt.unwrap_or_else(|| followup(state, &g))) {
                transition(app, state, g, "failed", Some(error.to_string()))?;
            }
        } else {
            // The turns of a running goal don't count as finishing; reaching it does.
            if status == "done" {
                crate::deps::on_turn_finished(app, state, &g.workspace_id, false, false);
            }
            crate::notify_turn_done(
                app,
                &state.settings(),
                Some(&ws),
                status != "done",
                g.reason.as_deref(),
            );
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _operation = crate::rewind::operation_lock(&g.workspace_id);
        if current(state, &g, epoch) {
            let workspace = state.db().workspace(&g.workspace_id).ok();
            let message = error.to_string();
            let _ = transition(app, state, g, "failed", Some(message.clone()));
            crate::notify_turn_done(
                app,
                &state.settings(),
                workspace.as_ref(),
                true,
                Some(&message),
            );
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn goal_start(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
    objective: String,
    checks: Vec<String>,
    max_turns: Option<u32>,
    max_tokens: Option<u64>,
    max_minutes: Option<u32>,
    test_first: Option<bool>,
) -> Result<Goal, String> {
    start_inner(&app, &state, workspace_id, objective, checks, max_turns, max_tokens, max_minutes, test_first.unwrap_or(false))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn start_inner(app: &AppHandle, state: &AppState, workspace_id: String, objective: String, checks: Vec<String>, max_turns: Option<u32>, max_tokens: Option<u64>, max_minutes: Option<u32>, test_first: bool) -> Result<Goal, String> {
    let _operation = crate::rewind::operation_lock(&workspace_id);
    let ws = state.db().workspace(&workspace_id).map_err(crate::err)?;
    if ws.status == "running"
        || active(state, &workspace_id)
        || crate::simplify::active(&workspace_id)
    {
        return Err("Pause the current work before starting a goal".into());
    }
    // Before the goal exists, so a refusal leaves nothing behind.
    crate::toolbox::admit(&workspace_id).map_err(crate::err)?;
    crate::toolbox::refuse_command(&objective).map_err(crate::err)?;
    let settings = state.settings();
    let turns = max_turns.unwrap_or(settings.goal_default_turns);
    let minutes = max_minutes.unwrap_or(settings.goal_default_minutes);
    if objective.trim().is_empty()
        || objective.len() > 12000
        || checks.len() > 20
        || checks.iter().any(|c| c.trim().is_empty() || c.len() > 4000)
        || turns == 0
        || minutes == 0
        || max_tokens.is_some_and(|n| n == 0 || n > i64::MAX as u64)
    {
        return Err("Invalid goal objective, checks or budget".into());
    }
    let checks = if checks.is_empty() {
        crate::trunk::resolve_command(state, &ws)
            .into_iter()
            .collect()
    } else {
        checks
    };
    if test_first && (checks.is_empty() || settings.test_globs.is_empty()) {
        return Err("Test first requires acceptance checks and test globs".into());
    }
    if test_first && !settings.save_commits {
        return Err("Test first requires Save points to be enabled in Settings > Git".into());
    }
    let start_sha = crate::git::run(Path::new(&ws.path), &["rev-parse", "HEAD"]).ok();
    if test_first && (start_sha.is_none() || !crate::git::is_clean(Path::new(&ws.path))) {
        return Err("Test first requires a clean worktree with a HEAD commit".into());
    }
    let previous = state
        .db()
        .goal_for_workspace(&workspace_id)
        .map_err(crate::err)?;
    if let Some(old) =
        previous.filter(|g| matches!(g.status.as_str(), "paused" | "blocked" | "budget" | "stuck"))
    {
        transition(
            app,
            state,
            old,
            "stopped",
            Some("Replaced by a new goal".into()),
        )
        .map_err(crate::err)?;
    }
    let g = Goal {
        id: uuid::Uuid::new_v4().to_string(),
        workspace_id,
        objective: objective.trim().into(),
        checks,
        test_first,
        phase: if test_first { "test" } else { "implement" }.into(),
        start_sha,
        red_sha: None,
        red_tail: None,
        red_files: vec![],
        test_warning_sent: false,
        max_turns: turns,
        max_tokens,
        max_minutes: Some(minutes),
        status: "running".into(),
        reason: None,
        turns_used: 0,
        tokens_used: 0,
        started_at: db::now(),
        updated_at: db::now(),
        last_check: None,
        history: vec![],
    };
    state.db().save_goal(&g).map_err(crate::err)?;
    publish(app, state, &g);
    if let Err(e) = send_goal(app, state, &g, if test_first { test_first_prompt(&g.objective, &g.checks, &settings.test_globs) } else { goal_prompt(&g.objective, &g.checks) }) {
        // Without a first turn nothing would ever advance the loop.
        let _ = transition(app, state, g, "failed", Some(e.to_string()));
        return Err(e.to_string());
    }
    Ok(g)
}
/// Minutes added when a goal that ran out of time is given more.
const EXTRA_MINUTES: u64 = 30;

/// The time limit is for the goal working: time spent paused, waiting for your answer or with Orbit
/// closed (since the goal was last saved) does not count. Asking for more also adds time when that is
/// what ran out.
fn resume_clock(g: &mut Goal, now: i64, more: bool) {
    g.started_at += (now - g.updated_at).max(0);
    g.updated_at = now;
    let minutes = ((now - g.started_at).max(0) as u64).div_ceil(60000);
    if more && g.max_minutes.is_some_and(|max| minutes >= u64::from(max)) {
        g.max_minutes = Some(u32::try_from(minutes + EXTRA_MINUTES).unwrap_or(u32::MAX));
    }
}

// The workspace for a goal is immutable. Drop the database guard before
// waiting, then have the caller reload the goal under its workspace lock.
fn lock_goal(state: &AppState, id: &str) -> Result<crate::rewind::OperationGuard, String> {
    let g = state.db().goal(id).map_err(crate::err)?.ok_or("Goal not found")?;
    Ok(crate::rewind::operation_lock(&g.workspace_id))
}

#[tauri::command]
pub fn goal_pause(app: AppHandle, state: State<AppState>, id: String) -> Result<Goal, String> {
    let _operation = lock_goal(&state, &id)?;
    let g = state
        .db()
        .goal(&id)
        .map_err(crate::err)?
        .ok_or("Goal not found")?;
    if g.status != "running" {
        return Ok(g);
    }
    transition(&app, &state, g, "paused", Some("Paused by you".into())).map_err(crate::err)
}
#[tauri::command]
pub async fn goal_resume(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    extra_turns: Option<u32>,
) -> Result<Goal, String> {
    resume_inner(&app, &state, id, extra_turns)
}

pub(crate) fn resume_inner(
    app: &AppHandle,
    state: &AppState,
    id: String,
    extra_turns: Option<u32>,
) -> Result<Goal, String> {
    let _operation = lock_goal(state, &id)?;
    let mut g = state
        .db()
        .goal(&id)
        .map_err(crate::err)?
        .ok_or("Goal not found")?;
    if matches!(g.status.as_str(), "done" | "stopped" | "failed") {
        return Err("This goal has ended; start a new goal".into());
    }
    crate::toolbox::admit(&g.workspace_id).map_err(crate::err)?;
    g.max_turns = g.max_turns.saturating_add(extra_turns.unwrap_or(0));
    let already_running = g.status == "running";
    if already_running {
        g.updated_at = db::now();
        state.db().save_goal(&g).map_err(crate::err)?;
        publish(app, state, &g);
        return Ok(g);
    }
    resume_clock(&mut g, db::now(), extra_turns.unwrap_or(0) > 0);
    // `transition` saves the goal, so a refusal below leaves the stored one as it was.
    if g.turns_used >= g.max_turns
        || g.max_tokens.is_some_and(|max| g.tokens_used >= max)
        || g.max_minutes
            .is_some_and(|max| (db::now() - g.started_at).max(0) as u64 >= u64::from(max) * 60000)
    {
        return Err("Goal budget exhausted; add turns or start a new goal".into());
    }
    let ws = state.db().live_workspace(&g.workspace_id).map_err(crate::err)?;
    let g = transition(app, state, g, "running", None).map_err(crate::err)?;
    if ws.status != "running" {
        if let Err(error) = send_goal(app, state, &g, followup(state, &g)) {
            transition(app, state, g, "paused", Some(error.to_string())).map_err(crate::err)?;
            return Err(error.to_string());
        }
    } else if !owns_turn(&g.workspace_id) {
        // Resume may be requested during a user-owned turn. Its completion advances the loop.
        let baseline = snapshot(&ws.path);
        let mut all = crate::relock(&STAGES);
        let stage = all.entry(g.workspace_id.clone()).or_default();
        stage.goal_id = Some(g.id.clone());
        stage.waiting = true;
        stage.baseline = baseline;
    }
    Ok(g)
}
#[tauri::command]
pub fn goal_stop(app: AppHandle, state: State<AppState>, id: String) -> Result<Goal, String> {
    let _operation = lock_goal(&state, &id)?;
    let g = state
        .db()
        .goal(&id)
        .map_err(crate::err)?
        .ok_or("Goal not found")?;
    let g = transition(&app, &state, g, "stopped", Some("Stopped by you".into()))
        .map_err(crate::err)?;
    if let Some(h) = state.sessions_lock().get(&g.workspace_id) {
        h.send(Command::Interrupt);
    }
    Ok(g)
}
#[tauri::command]
pub fn goal_get(state: State<AppState>, workspace_id: String) -> Result<Option<Goal>, String> {
    state
        .db()
        .goal_for_workspace(&workspace_id)
        .map_err(crate::err)
}
#[tauri::command]
pub fn goals_list(state: State<AppState>) -> Result<Vec<Goal>, String> {
    state.db().goals().map_err(crate::err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resuming_does_not_count_the_time_the_goal_stood_still() {
        let mut g = goal();
        (g.started_at, g.updated_at) = (0, 10 * 60000);
        resume_clock(&mut g, 24 * 60 * 60000, false);
        assert_eq!(g.updated_at - g.started_at, 10 * 60000);
        assert_eq!(g.max_minutes, Some(120));
        // Out of time: asking for more gives some.
        let now = g.updated_at;
        g.started_at = now - 121 * 60000;
        resume_clock(&mut g, now, true);
        assert_eq!(g.max_minutes, Some(151));
    }

    pub(super) fn goal() -> Goal {
        Goal {
            id: "g1".into(),
            workspace_id: "w1".into(),
            objective: "Create answer.txt containing 42".into(),
            checks: vec!["test answer".into()],
            max_turns: 20,
            max_tokens: Some(10000),
            test_first: false,
            phase: "implement".into(), start_sha: None, red_sha: None, red_tail: None,
            red_files: vec![], test_warning_sent: false,
            max_minutes: Some(120),
            status: "running".into(),
            reason: None,
            turns_used: 1,
            tokens_used: 123,
            started_at: db::now(),
            updated_at: db::now(),
            last_check: None,
            history: vec![],
        }
    }
    fn seed_workspaces(db: &db::Db) {
        db.insert_repo(&crate::Repo {
            id: "r1".into(),
            name: "repo".into(),
            path: "/repo".into(),
            base_branch: "main".into(),
            trusted: true,
        })
        .unwrap();
        for id in ["w1", "w2"] {
            db.insert_workspace(&crate::Workspace {
                id: id.into(),
                repo_id: "r1".into(),
                name: id.into(),
                branch: id.into(),
                path: format!("/{id}"),
                agent: "claude".into(),
                status: "idle".into(),
                ..Default::default()
            })
            .unwrap();
        }
    }
    fn check(tail: &str) -> Check {
        Check {
            command: "test answer".into(),
            ok: false,
            tail: tail.into(),
        }
    }
    #[test]
    fn markers_only_on_the_last_nonempty_line() {
        for text in ["GOAL: DONE", " \n work\n goal : done \n\n", "Goal:\tDoNe"] {
            assert_eq!(parse_marker(text), Marker::Done);
        }
        for text in [
            "GOAL: BLOCKED Which API?",
            " \nGoal : blocked\t Which API? \n",
        ] {
            assert_eq!(parse_marker(text), Marker::Blocked("Which API?".into()));
        }
        for text in [
            "",
            "Done",
            "GOAL: DONE\nmore work",
            "GOAL: BLOCKED Which API?\ncontinued",
            "GOAL: BLOCKED",
            "GOAL: DONE please",
            "GOAL: BLOCKEDNESS question",
            "`GOAL: DONE`",
            "example GOAL: DONE",
            "GOAL: DONE\n```",
        ] {
            assert_eq!(parse_marker(text), Marker::None, "{text}");
        }
        assert!(
            matches!(parse_marker(&format!("GOAL: BLOCKED {}", "x".repeat(3000))), Marker::Blocked(q) if q.len() == 2000)
        );
    }
    #[test]
    fn prompts_include_protocol_and_bound_untrusted_output() {
        let first = goal_prompt("Make 42", &["npm test".into()]);
        for needle in [
            "Make 42",
            "npm test",
            "after every turn",
            "follow-ups",
            "small verifiable steps",
            "Commit nothing",
            "GOAL: DONE",
            "GOAL: BLOCKED",
        ] {
            assert!(first.contains(needle), "{needle}");
        }
        assert!(goal_prompt("Make 42", &[]).contains("optional model judgement"));
        let next = continue_prompt(
            "Make 42",
            &[
                check("old\n\x1b[31mfailed\x1b[0m"),
                Check {
                    command: "pass".into(),
                    ok: true,
                    tail: "do not show me".into(),
                },
            ],
            3,
            4,
        );
        for needle in [
            "Make 42",
            "test answer",
            "failed",
            "1 turns remain",
            "next concrete step",
        ] {
            assert!(next.contains(needle));
        }
        assert!(!next.contains("do not show me"));
        assert!(!next.contains('\x1b'));
        assert!(continue_prompt("x", &[], 10, 4).contains("0 turns remain"));
        let huge = "\u{1f600}".repeat(20000);
        assert!(goal_prompt(&huge, std::slice::from_ref(&huge)).len() <= PROMPT_BYTES);
        assert!(continue_prompt(&huge, &vec![check(&huge); 50], 3, 4).len() <= PROMPT_BYTES);
    }
    #[test]
    fn signatures_ignore_tool_ids_and_check_order_but_keep_targets_and_sequence() {
        let call = |id: &str, path: &str| AgentEvent::ToolCall {
            id: id.into(),
            name: "Read".into(),
            input: json!({"file_path":path}),
        };
        let a = signature(&[call("a", "src/a")], &[check("\x1b[31moops\x1b[0m")], true);
        assert_eq!(a, signature(&[call("b", "src/a")], &[check("oops")], true));
        assert_ne!(
            a.tools,
            signature(&[call("a", "src/b")], &[check("oops")], true).tools
        );
        assert_ne!(
            a.failing_hash,
            signature(&[], &[check("different")], true).failing_hash
        );
        assert_ne!(a.changed_files, signature(&[], &[], false).changed_files);
        let mut results = vec![check("one"), check("two")];
        let before = signature(&[], &results, false);
        results.reverse();
        assert_eq!(
            before.failing_hash,
            signature(&[], &results, false).failing_hash
        );
        assert_eq!(signature(&[], &[], false).failing_hash, None);
        assert!(
            signature(
                &[AgentEvent::TurnCompleted {
                    duration_ms: None,
                    cost_usd: None,
                    is_error: true,
                    error: Some("oops".into()),
                    interrupted: false
                }],
                &[],
                false
            )
            .error
        );
        assert_ne!(
            signature(&[call("a", "a"), call("b", "b")], &[], true).tool_sequence,
            signature(&[call("b", "b"), call("a", "a")], &[], true).tool_sequence
        );
    }
    #[test]
    fn all_stuck_rules_and_short_or_changing_histories() {
        let sig = signature(&[], &[check("oops")], true);
        assert_eq!(
            stuck(&vec![sig.clone(); 3]),
            Some(StuckReason::RepeatedChecks)
        );
        assert_eq!(stuck(&vec![sig.clone(); 2]), None);
        assert_eq!(stuck(&[]), None);
        let different: Vec<_> = (0..3)
            .map(|i| signature(&[], &[check(&i.to_string())], false))
            .collect();
        assert_eq!(stuck(&different), Some(StuckReason::NoChanges));
        let calls = vec![AgentEvent::ToolCall {
            id: "x".into(),
            name: "Read".into(),
            input: json!({"path":"a"}),
        }];
        assert_eq!(
            stuck(&vec![signature(&calls, &[], true); 3]),
            Some(StuckReason::RepeatedTools)
        );
        assert_eq!(stuck(&vec![signature(&[], &[], false); 3]), None);
        let mut changes = different;
        changes[2].changed_files = true;
        assert_eq!(stuck(&changes), None);
        let mut history = vec![sig; 3];
        history.push(signature(&[], &[], true));
        assert_eq!(stuck(&history), None);
    }
    #[test]
    fn decisions_require_checks_or_done_and_apply_priority() {
        let mut g = goal();
        assert_eq!(
            decide(&g, Some(false), Marker::Done, 123, 0, None),
            Decision::Continue
        );
        assert_eq!(
            decide(&g, None, Marker::None, 123, 0, None),
            Decision::Continue
        );
        assert_eq!(decide(&g, None, Marker::Done, 123, 0, None), Decision::Done);
        g.turns_used = g.max_turns;
        assert_eq!(
            decide(
                &g,
                Some(true),
                Marker::Blocked("q".into()),
                20000,
                u64::MAX,
                Some(StuckReason::NoChanges)
            ),
            Decision::Done
        );
        assert_eq!(
            decide(
                &g,
                Some(false),
                Marker::Blocked("q".into()),
                20000,
                u64::MAX,
                None
            ),
            Decision::Blocked("q".into())
        );
        assert_eq!(
            decide(
                &g,
                Some(false),
                Marker::None,
                20000,
                u64::MAX,
                Some(StuckReason::NoChanges)
            ),
            Decision::Budget("turns")
        );
        g.turns_used = 1;
        assert_eq!(
            decide(&g, Some(false), Marker::None, 10000, u64::MAX, None),
            Decision::Budget("tokens")
        );
        assert_eq!(
            decide(&g, Some(false), Marker::None, 0, 120 * 60000, None),
            Decision::Budget("minutes")
        );
        assert_eq!(
            decide(
                &g,
                Some(false),
                Marker::None,
                0,
                0,
                Some(StuckReason::NoChanges)
            ),
            Decision::Stuck(StuckReason::NoChanges)
        );
        g.max_tokens = None;
        g.max_minutes = None;
        assert_eq!(
            decide(&g, Some(false), Marker::None, u64::MAX, u64::MAX, None),
            Decision::Continue
        );
    }
    #[test]
    fn agent_errors_retry_twice_then_fail_even_if_checks_pass() {
        let mut g = goal();
        for count in 1..=ERROR_RETRIES {
            g.history = vec![
                TurnSig {
                    error: true,
                    ..TurnSig::default()
                };
                count
            ];
            assert_eq!(
                decide(
                    &g,
                    Some(true),
                    Marker::Done,
                    0,
                    0,
                    Some(StuckReason::NoChanges)
                ),
                Decision::Continue
            );
        }
        g.history.push(TurnSig {
            error: true,
            ..TurnSig::default()
        });
        assert!(matches!(
            decide(&g, Some(true), Marker::Done, 0, 0, None),
            Decision::Failed(_)
        ));
        g.history.push(TurnSig::default());
        assert_eq!(
            decide(&g, Some(true), Marker::Done, 0, 0, None),
            Decision::Done
        );
    }
    #[test]
    fn goal_storage_round_trip_unique_active_and_event_persistence() {
        let db = db::Db::memory();
        seed_workspaces(&db);
        let mut g = goal();
        g.last_check = Some(vec![check("oops")]);
        g.history = vec![signature(&[], g.last_check.as_ref().unwrap(), true)];
        db.save_goal(&g).unwrap();
        assert_eq!(db.goal(&g.id).unwrap(), Some(g.clone()));
        assert_eq!(db.goal_for_workspace("w1").unwrap(), Some(g.clone()));
        assert_eq!(db.goals().unwrap(), vec![g.clone()]);
        let mut another = g.clone();
        another.id = "g2".into();
        assert!(db.save_goal(&another).is_err());
        g.status = "stopped".into();
        db.save_goal(&g).unwrap();
        db.save_goal(&another).unwrap();
        assert_eq!(db.goal_for_workspace("w1").unwrap(), Some(another));
        let ev = AgentEvent::Goal {
            status: "paused".into(),
            reason: Some("You took over".into()),
            turn: 3,
            max_turns: 20,
        };
        assert!(ev.is_persistent());
        assert_eq!(
            serde_json::from_str::<AgentEvent>(&serde_json::to_string(&ev).unwrap()).unwrap(),
            ev
        );
        assert!(serde_json::to_string(&ev).unwrap().contains("maxTurns"));
    }
    #[test]
    fn startup_pauses_only_running_goals_and_preserves_budget_and_history() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("goals.db");
        let db = db::Db::open(&path).unwrap();
        seed_workspaces(&db);
        let mut g = goal();
        g.turns_used = 3;
        g.history = vec![TurnSig::default()];
        db.save_goal(&g).unwrap();
        let mut done = goal();
        done.id = "done".into();
        done.workspace_id = "w2".into();
        done.status = "done".into();
        db.save_goal(&done).unwrap();
        drop(db);
        let db = db::Db::open(&path).unwrap();
        let resumed = db.goal(&g.id).unwrap().unwrap();
        assert_eq!(resumed.status, "paused");
        assert_eq!(resumed.reason.as_deref(), Some("Orbit restarted"));
        assert_eq!(resumed.turns_used, 3);
        assert_eq!(resumed.tokens_used, g.tokens_used);
        assert_eq!(resumed.history, g.history);
        assert_eq!(db.goal("done").unwrap(), Some(done));
        let events = db.events("w1").unwrap();
        assert!(
            matches!(&events.last().unwrap().event, AgentEvent::Goal { status, reason, .. } if status == "paused" && reason.as_deref() == Some("Implementing: Orbit restarted"))
        );
        drop(db);
        assert_eq!(
            db::Db::open(&path)
                .unwrap()
                .goal(&g.id)
                .unwrap()
                .unwrap()
                .status,
            "paused"
        );
    }
    #[test]
    fn judge_is_optional_and_settings_validate() {
        let s = crate::settings::Settings::default();
        assert_eq!(s.goal_default_turns, 20);
        assert_eq!(s.goal_default_minutes, 120);
        assert_eq!(s.model_goal_judge, "default");
        assert!(crate::llm::Task::GoalJudge.optional());
        let off = s.patched(&json!({"modelGoalJudge":"off"})).unwrap();
        assert_eq!(crate::llm::plan(&off, crate::llm::Task::GoalJudge), None);
        assert!(s.patched(&json!({"goalDefaultTurns":0})).is_err());
        assert!(s.patched(&json!({"goalDefaultMinutes":0})).is_err());
        assert!(s.patched(&json!({"modelGoalJudge":"local:"})).is_err());
    }

    #[test]
    fn usage_counts_completed_turns_and_excludes_cache_reads_even_while_paused() {
        let mut g = goal();
        g.status = "paused".into();
        let usage = AgentEvent::Usage {
            input_tokens: 100,
            output_tokens: 20,
            cache_write_tokens: 30,
            cache_read_tokens: 9999,
            context_tokens: None,
            context_window: None,
            cost_usd: None,
            model: None,
        };
        record_usage(&mut g, &[usage.clone(), usage]);
        assert_eq!(g.turns_used, 2);
        assert_eq!(g.tokens_used, 273); // The last Usage is the aggregate for the turn.
        assert_eq!(g.status, "paused");
        record_usage(&mut g, &[]);
        assert_eq!(g.turns_used, 3);
        assert_eq!(g.tokens_used, 273);
    }

    #[test]
    fn history_keeps_only_the_latest_fifty_signatures() {
        let mut history = vec![];
        for n in 0..100 {
            record_signature(
                &mut history,
                TurnSig {
                    failing_hash: Some(n),
                    ..TurnSig::default()
                },
            );
        }
        assert_eq!(history.len(), MAX_HISTORY);
        assert_eq!(history.first().unwrap().failing_hash, Some(50));
        assert_eq!(history.last().unwrap().failing_hash, Some(99));
    }

    #[test]
    fn generation_invalidates_pending_work_and_turn_ownership_is_explicit() {
        let id = "goal-stage-test";
        assert!(!owns_turn(id));
        let epoch = generation(id);
        invalidate(id);
        assert_ne!(epoch, generation(id));
        crate::relock(&STAGES).get_mut(id).unwrap().goal_id = Some("g".into());
        assert!(!owns_turn(id));
        crate::relock(&STAGES).get_mut(id).unwrap().waiting = true;
        assert!(owns_turn(id));
        crate::relock(&STAGES).remove(id);
    }

    #[test]
    fn snapshots_detect_actual_tracked_and_untracked_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        crate::git::run(path, &["init", "-q"]).unwrap();
        std::fs::write(path.join("a.txt"), "one").unwrap();
        let first = snapshot(path.to_str().unwrap());
        std::fs::write(path.join("a.txt"), "two").unwrap();
        let second = snapshot(path.to_str().unwrap());
        assert_ne!(first, second);
        crate::git::run(path, &["add", "a.txt"]).unwrap();
        crate::git::run(
            path,
            &[
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-qm",
                "initial",
            ],
        )
        .unwrap();
        let committed = snapshot(path.to_str().unwrap());
        assert_eq!(committed, snapshot(path.to_str().unwrap()));
        std::fs::write(path.join("a.txt"), "three").unwrap();
        assert_ne!(committed, snapshot(path.to_str().unwrap()));
    }
}
