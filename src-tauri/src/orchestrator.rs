//! One request, parallel worktrees, goals, and a single integrated lead branch.
use crate::{
    agent::{AgentEvent, AgentKind, Command, RateLimits},
    db, err, git, goals, parts,
    settings::Settings,
    trunk, AppState, CmdResult, NewWorkspaceArgs,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use crate::AppHandle;
use tauri::{Emitter, State};

pub const AGENT_STRENGTHS: &str = "Prefer Codex for well-specified mechanical or test-heavy parts. Prefer Claude for design-heavy or ambiguous parts.";
const PLAN_SYSTEM: &str = "Split the request into 1-6 parts. Reply with JSON {summary,parts:[{title,brief,agent,model?,dependsOn,files,checks,why}]}. Agent is claude or codex. dependsOn contains zero-based indices. Split by independent areas to avoid file overlap. Each brief must be self-contained, stating what to change and what done means. A part depends on another only when it needs its result. files are advisory path globs; checks are shell commands. Do not ship or push branches.";
pub(crate) const ORBIT_SKILL: &str = "orbit:orchestrator";
// Includes commands, callbacks and partial-start cleanup. Never acquired on the event thread.
static ADVANCE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub idx: usize,
    pub title: String,
    pub brief: String,
    pub agent: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<usize>,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub checks: Vec<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub merged_sha: Option<String>,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub base_sha: Option<String>,
    #[serde(default)]
    pub reviewer_workspace_id: Option<String>,
    #[serde(default)]
    pub review_verdict: Option<String>,
    #[serde(default)]
    pub review_findings: Vec<String>,
    #[serde(default)]
    pub review_rounds: u32,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationView {
    pub id: String,
    pub repo_id: String,
    pub lead_workspace_id: String,
    pub prompt: String,
    pub summary: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub error: Option<String>,
    pub parts: Vec<Part>,
    pub overlaps: Vec<(usize, usize, String)>,
}
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub agent: String,
    pub model: String,
    pub why: String,
}

pub fn parse_orchestration(v: &Value) -> CmdResult<(String, Vec<Part>)> {
    // `parts` owns filtering, index remapping, self/unknown dependencies and cycle rejection.
    let raw = v["parts"].as_array().ok_or("The plan has no parts")?;
    let known = vec!["claude".into(), "codex".into()];
    let (summary, validated) =
        parts::parse_plan(v, &known)?;
    let kept = raw.iter().take(6).filter(|p| {
        !p["brief"].as_str().unwrap_or("").trim().is_empty()
            && known.contains(&p["agent"].as_str().unwrap_or("").trim().to_lowercase())
    });
    let mut parts = vec![];
    for (idx, (p, core)) in kept.zip(validated).enumerate() {
        let strings = |key: &str| -> Vec<String> {
            p[key]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default()
        };
        let checks = strings("checks");
        if core.brief.len() > 10000 || checks.len() > 20 || checks.iter().any(|c| c.len() > 4000) {
            return Err("Part brief or checks are too large".into());
        }
        parts.push(Part {
            idx,
            title: core.title,
            brief: core.brief,
            agent: core.agent,
            depends_on: core.depends_on,
            model: p["model"]
                .as_str()
                .map(str::trim)
                .filter(|m| !m.is_empty())
                .map(str::to_string),
            files: strings("files"),
            checks,
            status: "waiting".into(),
            reason: p["why"].as_str().map(str::to_string),
            ..Default::default()
        });
    }
    Ok((summary, parts))
}

pub fn route(parts: &[Part], limits: &[RateLimits], settings: &Settings) -> Vec<Route> {
    let over = |agent: &str| !has_headroom(agent, limits, settings);
    parts
        .iter()
        .map(|p| {
            let mut agent = p.agent.clone();
            let mut why = p.reason.clone().unwrap_or_else(|| "Planned agent".into());
            if settings.orchestrator_agents != "both" {
                agent = settings.orchestrator_agents.clone();
                if agent != p.agent {
                    why = format!("Restricted to {agent} by settings");
                }
            } else {
                let other = if agent == "claude" { "codex" } else { "claude" };
                if over(&agent) && !over(other) {
                    why = format!("{} limit share reached; {other} has headroom", agent);
                    agent = other.into();
                }
            }
            // A model from the previous provider cannot be carried across a reroute.
            let model = p
                .model
                .clone()
                .filter(|m| !m.trim().is_empty() && agent == p.agent)
                .unwrap_or_else(|| {
                    if agent == "claude" {
                        settings.orchestrator_claude_model.clone()
                    } else {
                        settings.orchestrator_codex_model.clone()
                    }
                });
            Route { agent, model, why }
        })
        .collect()
}
#[derive(Debug, PartialEq)]
pub enum ReviewVerdict {
    Ok,
    Changes(Vec<String>),
    Unclear,
}
/// Only a terminal marker is authoritative; arbitrary reviewer prose cannot block a part.
pub fn parse_review(text: &str) -> ReviewVerdict {
    let lines: Vec<_> = text.trim().lines().collect();
    let Some(last) = lines.last() else {
        return ReviewVerdict::Unclear;
    };
    let Some((key, value)) = last.trim().split_once(':') else {
        return ReviewVerdict::Unclear;
    };
    if !key.trim().eq_ignore_ascii_case("review") {
        return ReviewVerdict::Unclear;
    }
    match value.trim().to_ascii_uppercase().as_str() {
        "OK" => ReviewVerdict::Ok,
        "CHANGES" => {
            let mut findings: Vec<String> = vec![];
            for line in &lines[..lines.len() - 1] {
                let line = line.trim();
                let digits = line.bytes().take_while(u8::is_ascii_digit).count();
                if digits > 0 && matches!(line.as_bytes().get(digits), Some(b'.' | b')')) {
                    let finding = line[digits + 1..].trim();
                    if !finding.is_empty() {
                        findings.push(finding.to_string());
                    }
                } else if !line.is_empty() {
                    if let Some(finding) = findings.last_mut() {
                        finding.push(' ');
                        finding.push_str(line);
                    }
                }
            }
            findings.truncate(5);
            for f in &mut findings {
                *f = crate::report::clip(f, 1500);
            }
            if findings.is_empty() {
                ReviewVerdict::Unclear
            } else {
                ReviewVerdict::Changes(findings)
            }
        }
        _ => ReviewVerdict::Unclear,
    }
}
pub fn is_limit_error(text: &str) -> bool {
    let words: Vec<_> = text
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    words.iter().any(|w| {
        w == "429"
            || w == "usagelimitexceeded"
            || w == "ratelimitexceeded"
            || w == "usage_limit_reached"
            || w == "rate_limit_exceeded"
    }) || words.windows(2).any(|w| {
        matches!(
            (w[0].as_str(), w[1].as_str()),
            ("usage", "limit") | ("rate", "limit") | ("limit", "reached")
        )
    }) || words
        .windows(3)
        .any(|w| w == ["hit", "your", "limit"] || w == ["hit", "the", "limit"])
}
fn agent_name(agent: &str) -> &str {
    if agent == "claude" {
        "Claude"
    } else {
        "Codex"
    }
}
fn other_agent(agent: &str) -> &str {
    if agent == "claude" {
        "codex"
    } else {
        "claude"
    }
}
fn has_headroom(agent: &str, limits: &[RateLimits], settings: &Settings) -> bool {
    !limits
        .iter()
        .filter(|l| Some(l.agent) == AgentKind::parse(agent))
        .any(|l| {
            l.status.as_deref() == Some("rejected")
                || l.windows.iter().any(|w| {
                    matches!(w.kind.as_str(), "fiveHour" | "weekly")
                        && w.used_percent >= f64::from(settings.orchestrator_limit_share)
                })
        })
}
fn agent_available(agent: &str, limits: &[RateLimits], settings: &Settings) -> bool {
    (settings.orchestrator_agents == "both" || settings.orchestrator_agents == agent)
        && has_headroom(agent, limits, settings)
}
fn fallback_agent<'a>(
    part: &'a Part,
    error: &str,
    limits: &[RateLimits],
    settings: &Settings,
) -> Option<&'a str> {
    let other = other_agent(&part.agent);
    (settings.orchestrator_fallback
        && part.attempts < 2
        && is_limit_error(error)
        && agent_available(other, limits, settings))
    .then_some(other)
}
fn send_review_findings(part: &Part, settings: &Settings) -> bool {
    part.review_verdict.as_deref() == Some("changes")
        && part.review_rounds > 0
        && part.review_rounds <= settings.orchestrator_review_rounds
}
fn needs_review(part: &Part, settings: &Settings) -> bool {
    settings.orchestrator_cross_review
        && part.review_rounds < settings.orchestrator_review_rounds
        && !matches!(part.review_verdict.as_deref(), Some("ok" | "unclear"))
}
fn states(parts: &[Part]) -> Vec<parts::PartState> {
    parts
        .iter()
        .map(|p| match p.status.as_str() {
            "waiting" => parts::PartState::Pending,
            "merged" => parts::PartState::Done,
            "failed" | "cancelled" => parts::PartState::Failed,
            _ => parts::PartState::Running,
        })
        .collect()
}
pub fn startable(parts: &[Part]) -> Vec<usize> {
    parts::startable(
        &states(parts),
        &parts
            .iter()
            .map(|p| p.depends_on.clone())
            .collect::<Vec<_>>(),
    )
}
fn depends(parts: &[Part], a: usize, b: usize) -> bool {
    let mut todo = vec![a];
    let mut seen = HashSet::new();
    while let Some(i) = todo.pop() {
        if !seen.insert(i) {
            continue;
        }
        for &d in &parts[i].depends_on {
            if d == b {
                return true;
            }
            if d < parts.len() {
                todo.push(d);
            }
        }
    }
    false
}
// Product of two tiny glob automata. '*' includes '/' conservatively for advisory warnings.
fn glob_intersects(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut todo = VecDeque::from([(0, 0)]);
    let mut seen = HashSet::new();
    while let Some((i, j)) = todo.pop_front() {
        if !seen.insert((i, j)) {
            continue;
        }
        if i == a.len() && j == b.len() {
            return true;
        }
        if a.get(i) == Some(&b'*') {
            todo.push_back((i + 1, j));
        }
        if b.get(j) == Some(&b'*') {
            todo.push_back((i, j + 1));
        }
        if let (Some(&x), Some(&y)) = (a.get(i), b.get(j)) {
            if x == y || matches!(x, b'*' | b'?') || matches!(y, b'*' | b'?') {
                todo.push_back((
                    if x == b'*' { i } else { i + 1 },
                    if y == b'*' { j } else { j + 1 },
                ));
            }
        }
    }
    false
}
pub fn overlaps(parts: &[Part]) -> Vec<(usize, usize, String)> {
    let mut out = vec![];
    for i in 0..parts.len() {
        for j in i + 1..parts.len() {
            if depends(parts, i, j) || depends(parts, j, i) {
                continue;
            }
            for a in &parts[i].files {
                for b in &parts[j].files {
                    if glob_intersects(a, b) {
                        out.push((
                            i,
                            j,
                            if a == b {
                                a.clone()
                            } else {
                                format!("{a} / {b}")
                            },
                        ));
                    }
                }
            }
        }
    }
    out
}
/// A ready part passes through review policy before entering the merge path.
pub fn ready_to_merge(part: &Part) -> bool {
    part.status == "review"
}
fn load(state: &AppState, id: &str) -> CmdResult<OrchestrationView> {
    state
        .db()
        .orchestration(id)
        .map_err(err)?
        .ok_or_else(|| "Orchestration not found".into())
}
fn save(state: &AppState, o: &mut OrchestrationView) -> CmdResult<()> {
    o.updated_at = db::now();
    o.overlaps = overlaps(&o.parts);
    state.db().save_orchestration(o).map_err(err)
}
fn publish(
    app: &AppHandle,
    state: &AppState,
    o: &OrchestrationView,
    status: &str,
    part: Option<usize>,
    detail: Option<String>,
) {
    crate::on_agent_event(
        app,
        state,
        &o.lead_workspace_id,
        AgentEvent::Orchestration {
            status: status.into(),
            part: part.map(|i| i as u32),
            title: part.and_then(|i| o.parts.get(i)).map(|p| p.title.clone()),
            detail,
        },
    );
    let _ = app.emit("orchestration-changed", o);
}
fn workspace_args(
    repo: &str,
    title: &str,
    agent: String,
    model: Option<String>,
) -> NewWorkspaceArgs {
    NewWorkspaceArgs {
        repo_id: repo.into(),
        name: title.into(),
        agent,
        model,
        issue_number: None,
        profile: None,
        routine_id: None,
        branch_prefix: Some("orch/".into()),
        start_ref: None,
        attempt_group: None,
        branch_suffix: None,
        branch: None,
        existing_branch: false,
        effort: None,
    }
}

#[tauri::command]
pub async fn orchestrate_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: String,
    prompt: String,
) -> CmdResult<OrchestrationView> {
    if prompt.trim().is_empty() || prompt.len() > 24000 {
        return Err("Provide a prompt of 1-24000 bytes".into());
    }
    let settings = state.settings();
    let agent = if settings.orchestrator_agents == "codex" {
        "codex"
    } else {
        "claude"
    };
    let model = if agent == "codex" {
        &settings.orchestrator_codex_model
    } else {
        &settings.orchestrator_claude_model
    };
    let lead = crate::create_workspace_inner(
        &app,
        &state,
        workspace_args(
            &repo_id,
            &crate::report::clip(&prompt, 60),
            agent.into(),
            Some(model.clone()),
        ),
    )
    .await?;
    let mut o = OrchestrationView {
        id: uuid::Uuid::new_v4().to_string(),
        repo_id,
        lead_workspace_id: lead.id.clone(),
        prompt,
        summary: String::new(),
        status: "planning".into(),
        created_at: db::now(),
        updated_at: db::now(),
        error: None,
        parts: vec![],
        overlaps: vec![],
    };
    save(&state, &mut o)?;
    publish(&app, &state, &o, "planning", None, None);
    let repo = state.db().repo(&o.repo_id).map_err(err)?;
    let limits = crate::relock(&state.rate_limits).snapshots();
    let input = format!("Repository: {}\nShallow files: {}\nAvailable agents: {}\nStrengths: {AGENT_STRENGTHS}\nLimit snapshots (used percent): {}\nReroute threshold: {}\nRequest: {}",repo.name,parts::repo_listing(&repo.path).join(", "),settings.orchestrator_agents,serde_json::to_string(&limits).map_err(err)?,settings.orchestrator_limit_share,o.prompt);
    let schema = json!({"type":"object","properties":{"summary":{"type":"string"},"parts":{"type":"array","minItems":1,"maxItems":6,"items":{"type":"object","properties":{"title":{"type":"string"},"brief":{"type":"string"},"agent":{"type":"string","enum":["claude","codex"]},"model":{"type":"string"},"dependsOn":{"type":"array","items":{"type":"integer"}},"files":{"type":"array","items":{"type":"string"}},"checks":{"type":"array","items":{"type":"string"}},"why":{"type":"string"}},"required":["title","brief","agent","dependsOn","files","checks","why"]}}},"required":["summary","parts"]});
    let system = format!("{PLAN_SYSTEM}\n{AGENT_STRENGTHS}");
    let call = crate::llm::complete_json(
        &state,
        crate::llm::Task::OrchestratePlan,
        &system,
        &input,
        &schema,
    );
    let result = match trunk::bounded(std::time::Duration::from_secs(120), call).await {
        Some(v) => parse_orchestration(&v),
        None => Err("The planning call did not answer".into()),
    };
    let _guard = ADVANCE.lock().await;
    o = load(&state, &o.id)?;
    if o.status != "planning" {
        return Ok(o);
    }
    match result {
        Ok((summary, mut parts)) => {
            let routes = route(&parts, &limits, &settings);
            for (p, r) in parts.iter_mut().zip(routes) {
                p.id = uuid::Uuid::new_v4().to_string();
                p.created_at = db::now();
                p.updated_at = p.created_at;
                p.agent = r.agent;
                p.model = Some(r.model);
                p.reason = Some(r.why);
            }
            o.summary = summary;
            o.parts = parts;
            o.status = "proposed".into();
        }
        Err(e) => {
            o.status = "failed".into();
            o.error = Some(e);
        }
    }
    save(&state, &mut o)?;
    publish(&app, &state, &o, &o.status, None, o.error.clone());
    Ok(o)
}
#[tauri::command]
pub async fn orchestrate_edit(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    parts: Value,
) -> CmdResult<OrchestrationView> {
    let _guard = ADVANCE.lock().await;
    let mut o = load(&state, &id)?;
    if o.status != "proposed" {
        return Err("Only proposed plans can be edited".into());
    }
    let (_, mut parsed) = parse_orchestration(&json!({"summary":o.summary,"parts":parts}))?;
    let routes = route(
        &parsed,
        &crate::relock(&state.rate_limits).snapshots(),
        &state.settings(),
    );
    for (p, r) in parsed.iter_mut().zip(routes) {
        p.id = uuid::Uuid::new_v4().to_string();
        p.created_at = db::now();
        p.updated_at = p.created_at;
        p.agent = r.agent;
        p.model = Some(r.model);
        p.reason = Some(r.why);
    }
    o.parts = parsed;
    save(&state, &mut o)?;
    publish(
        &app,
        &state,
        &o,
        "proposed",
        None,
        Some("Plan edited".into()),
    );
    Ok(o)
}
// Recovery is explicit. Opening the database never runs an agent or merges a branch.
// Merged parts keep their original SHA. An interrupted conflict is verified by
// merge_part's ancestry check, never by trusting a stale completion event.
fn prepare_resume(o: &mut OrchestrationView) -> CmdResult<Vec<usize>> {
    if o.status != "paused" || o.parts.is_empty() {
        return Err("Only an interrupted split with saved parts can resume".into());
    }
    let mut interrupted = Vec::new();
    for (i, part) in o.parts.iter_mut().enumerate() {
        match part.status.as_str() {
            "running" => interrupted.push(i),
            "reviewing" => {
                // Recheck the same part with a fresh read-only reviewer. The
                // interrupted review did not produce a verdict or use a round.
                part.status = "review".into();
                part.review_rounds = part.review_rounds.saturating_sub(1);
                part.reviewer_workspace_id = None;
                part.updated_at = db::now();
            }
            _ => {}
        }
    }
    o.status = "running".into();
    o.error = None;
    Ok(interrupted)
}

fn resume_part(app: &AppHandle, state: &AppState, part: &Part) -> CmdResult<()> {
    let id = part.workspace_id.as_deref().ok_or("Missing interrupted workspace")?;
    let _operation = crate::rewind::operation_lock(id);
    let ws = state.db().live_workspace(id).map_err(err)?;
    if ws.status == "running" {
        return Err("Workspace is already busy. Let it finish and review the existing work.".into());
    }
    let settings = state.settings();
    let limits = crate::relock(&state.rate_limits).snapshots();
    if !agent_available(&part.agent, &limits, &settings) {
        return Err("The saved agent is unavailable or at its limit. Check the agent settings before retrying.".into());
    }
    let branch = git::run(Path::new(&ws.path), &["branch", "--show-current"]).map_err(err)?;
    if branch != ws.branch || ws.agent != part.agent {
        return Err("The saved branch or agent changed. Inspect the part workspace before retrying.".into());
    }
    let goal = state.db().goal_for_workspace(id).map_err(err)?;
    if let Some(g) = goal {
        if g.status != "paused" || g.reason.as_deref() != Some("Orbit restarted") {
            return Err("The part goal changed. Inspect its workspace before retrying.".into());
        }
        // Keep the existing budget, checks, history and test-first phase.
        goals::resume_inner(app, state, g.id, None)?;
    } else {
        let brief = format!("Orbit restarted. Inspect the existing changes and continue this part. Do not push or ship.\n{}", part.brief);
        run_part(app, state, part, &ws, brief)?;
    }
    Ok(())
}

fn cancel_parts(o: &mut OrchestrationView) -> Vec<String> {
    let mut stop = Vec::new();
    // Only interrupt turns owned by this split. Failed, merged and previously
    // paused parts may now be used for unrelated manual work.
    let running = o.status == "running";
    for p in &mut o.parts {
        if running {
            match p.status.as_str() {
                "running" => stop.extend(p.workspace_id.clone()),
                "reviewing" => stop.extend(p.reviewer_workspace_id.clone()),
                "merging" => stop.push(o.lead_workspace_id.clone()),
                _ => {}
            }
        }
        if p.status != "merged" {
            p.status = "cancelled".into();
            p.updated_at = db::now();
        }
    }
    stop.sort();
    stop.dedup();
    o.status = "cancelled".into();
    o.error = None;
    stop
}

#[tauri::command]
pub async fn orchestrate_start(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<OrchestrationView> {
    {
        let _guard = ADVANCE.lock().await;
        let mut o = load(&state, &id)?;
        state.db().require_access().map_err(err)?;
        state.db().require_trusted_repo(&o.repo_id, "starting the split").map_err(err)?;
        let resume = if o.status == "paused" {
            state.db().live_workspace(&o.lead_workspace_id).map_err(err)?;
            prepare_resume(&mut o)?
        } else {
            if o.status != "proposed" {
                return Err("Only a proposed or paused plan can start".into());
            }
            let limits = crate::relock(&state.rate_limits).snapshots();
            let routes = route(&o.parts, &limits, &state.settings());
            for (part, routed) in o.parts.iter_mut().zip(routes) {
                part.agent = routed.agent;
                part.model = Some(routed.model);
                part.reason = Some(routed.why);
                part.updated_at = db::now();
            }
            o.status = "running".into();
            Vec::new()
        };
        save(&state, &mut o)?;
        for i in resume {
            if let Err(reason) = resume_part(&app, &state, &o.parts[i]) {
                fail_part(&app, &state, &mut o, i, reason);
            }
        }
        publish(&app, &state, &o, "running", None, None);
    }
    advance(&app, &state, &id).await;
    load(&state, &id)
}
#[tauri::command]
pub async fn orchestrate_cancel(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<OrchestrationView> {
    let _guard = ADVANCE.lock().await;
    let mut o = load(&state, &id)?;
    if matches!(o.status.as_str(), "done" | "cancelled") {
        return Ok(o);
    }
    let workspaces = cancel_parts(&mut o);
    save(&state, &mut o)?;
    let (stop_app, stop_state) = (app.clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        for ws in workspaces {
            let _operation = crate::rewind::operation_lock(&ws);
            goals::pause_workspace(&stop_app, &stop_state, &ws, "Orchestration cancelled");
            if let Some(h) = stop_state.sessions_lock().get(&ws) {
                h.send(Command::Interrupt);
            }
        }
    })
    .await
    .map_err(err)?;
    publish(&app, &state, &o, "cancelled", None, None);
    Ok(o)
}
#[tauri::command]
pub async fn orchestrate_retry_part(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    part_idx: usize,
) -> CmdResult<OrchestrationView> {
    {
        let _guard = ADVANCE.lock().await;
        let mut o = load(&state, &id)?;
        if o.status != "running" {
            return Err("Only a running orchestration can retry a part".into());
        }
        let p = o.parts.get_mut(part_idx).ok_or("Part not found")?;
        if p.status != "failed" {
            return Err("Only failed parts can be retried".into());
        }
        if let Some(ws) = &p.workspace_id {
            if state.db().workspace(ws).map_err(err)?.status == "running" {
                return Err("Wait for the part to stop before retrying".into());
            }
        }
        p.status = "waiting".into();
        p.workspace_id = None;
        p.base_sha = None;
        p.reviewer_workspace_id = None;
        p.review_rounds = 0;
        p.review_verdict = None;
        p.review_findings.clear();
        p.reason = None;
        p.updated_at = db::now();
        save(&state, &mut o)?;
        publish(
            &app,
            &state,
            &o,
            "waiting",
            Some(part_idx),
            Some("Retry requested".into()),
        );
    }
    {
        let _guard = ADVANCE.lock().await;
        advance_locked(&app, &state, &id, Some(part_idx)).await;
    }
    load(&state, &id)
}
#[tauri::command]
pub fn orchestration_get(state: State<AppState>, id: String) -> CmdResult<OrchestrationView> {
    load(&state, &id)
}
#[tauri::command]
pub fn orchestrations_list(
    state: State<AppState>,
    repo_id: Option<String>,
) -> CmdResult<Vec<OrchestrationView>> {
    state.db().orchestrations(repo_id.as_deref()).map_err(err)
}
#[tauri::command]
pub fn orchestration_for_workspace(
    state: State<AppState>,
    workspace_id: String,
) -> CmdResult<Option<OrchestrationView>> {
    state
        .db()
        .orchestration_for_workspace(&workspace_id)
        .map_err(err)
}

async fn start_part(
    app: &AppHandle,
    state: &AppState,
    o: &mut OrchestrationView,
    i: usize,
) -> CmdResult<()> {
    let lead = state.db().workspace(&o.lead_workspace_id).map_err(err)?;
    // Pin HEAD while holding the same locks as merges, then release before workspace setup.
    let (st, path) = (state.clone(), lead.path.clone());
    let tip = tauri::async_runtime::spawn_blocking(move || {
        let _operation = crate::rewind::operation_lock(&lead.id);
        let _git = trunk::lock();
        if st.db().workspace(&lead.id).map_err(err)?.status == "running" {
            return Ok(None);
        }
        git::run(Path::new(&path), &["rev-parse", "HEAD"])
            .map(Some)
            .map_err(err)
    })
    .await
    .map_err(err)??;
    let Some(tip) = tip else {
        return Ok(());
    };
    let limits = crate::relock(&state.rate_limits).snapshots();
    let settings = state.settings();
    let routed = route(&o.parts[i..=i], &limits, &settings).remove(0);
    if !agent_available(&routed.agent, &limits, &settings) {
        return Err("No permitted agent has enough usage left. Retry after the limit resets.".into());
    }
    let p = &mut o.parts[i];
    p.agent = routed.agent;
    p.model = Some(routed.model);
    p.reason = Some(routed.why);
    p.attempts += 1;
    let mut args = workspace_args(&o.repo_id, &p.title, p.agent.clone(), p.model.clone());
    let lead = state.db().workspace(&o.lead_workspace_id).map_err(err)?;
    p.base_sha = Some(tip.clone());
    args.start_ref = Some(tip);
    args.branch = Some(format!(
        "{}-p{}-{}{}",
        lead.branch,
        i,
        git::slugify(&p.title),
        if p.attempts > 1 {
            format!("-r{}", p.attempts)
        } else {
            String::new()
        }
    ));
    let ws = crate::create_workspace_inner(app, state, args).await?;
    o.parts[i].workspace_id = Some(ws.id.clone());
    o.parts[i].status = "running".into();
    o.parts[i].updated_at = db::now();
    if let Err(e) = save(state, o) {
        let _ = crate::archive_inner(state, &ws.id, false, false).await;
        return Err(e);
    }
    let p = &o.parts[i];
    let priors = p
        .depends_on
        .iter()
        .filter_map(|&d| {
            let p = o.parts.get(d)?;
            let ws = p
                .workspace_id
                .as_deref()
                .and_then(|id| state.db().workspace(id).ok());
            Some(parts::Prior {
                title: p.title.clone(),
                agent: p.agent.clone(),
                summary: format!(
                    "Merged as {}. {}",
                    p.merged_sha.as_deref().unwrap_or("unknown"),
                    p.workspace_id
                        .as_deref()
                        .and_then(|id| state.db().summary(id).ok())
                        .and_then(|s| s.last_assistant_text)
                        .map(|s| crate::report::clip(&s, 200))
                        .unwrap_or_else(|| "Finished.".into())
                ),
                branch: ws.map(|w| w.branch),
            })
        })
        .collect::<Vec<_>>();
    let brief=format!("{}\n\nExpected areas: {}\nStay within your part; other parts are running in parallel in other worktrees; don't touch files outside your area unless required, and say so. Do not push or ship; Orbit will merge your branch.",parts::dependency_brief(&p.brief,&priors),p.files.join(", "));
    publish(
        app,
        state,
        o,
        "running",
        Some(i),
        Some(format!(
            "Part started on {} ({})",
            p.agent,
            p.model.as_deref().unwrap_or("default")
        )),
    );
    run_part(app, state, p, &ws, brief)
}
fn run_part(
    app: &AppHandle,
    state: &AppState,
    p: &Part,
    ws: &crate::Workspace,
    brief: String,
) -> CmdResult<()> {
    if !p.checks.is_empty() || trunk::resolve_command(state, ws).is_some() {
        goals::start_inner(
            app,
            state,
            ws.id.clone(),
            brief,
            p.checks.clone(),
            Some(state.settings().orchestrator_part_turns),
            None,
            None,
            false,
        )?;
    } else {
        crate::send(
            app,
            state,
            &ws.id,
            brief.clone(),
            Some(ORBIT_SKILL.into()),
            brief,
        )
        .map_err(err)?;
    }
    Ok(())
}

async fn start_review(
    app: &AppHandle,
    state: &AppState,
    o: &mut OrchestrationView,
    i: usize,
) -> CmdResult<()> {
    let p = &o.parts[i];
    let part = state
        .db()
        .workspace(p.workspace_id.as_deref().ok_or("Part has no workspace")?)
        .map_err(err)?;
    let (st, work) = (state.clone(), part.clone());
    let tip = tauri::async_runtime::spawn_blocking(move || -> CmdResult<Option<String>> {
        let _operation = crate::rewind::operation_lock(&work.id);
        let _git = trunk::lock();
        if st.db().workspace(&work.id).map_err(err)?.status == "running" {
            return Ok(None);
        }
        trunk::commit_save_point(Path::new(&work.path), "wip: before orchestration review")
            .map_err(err)?;
        git::run(Path::new(&work.path), &["rev-parse", "HEAD"])
            .map(Some)
            .map_err(err)
    })
    .await
    .map_err(err)??;
    let Some(tip) = tip else { return Ok(()) };
    let settings = state.settings();
    let limits = crate::relock(&state.rate_limits).snapshots();
    let other = other_agent(&p.agent);
    let agent = if agent_available(other, &limits, &settings) {
        other
    } else if agent_available(&p.agent, &limits, &settings) {
        &p.agent
    } else {
        return Err("No permitted reviewer has enough usage left. Retry after the limit resets.".into());
    };
    let model = if agent == "claude" {
        &settings.orchestrator_review_claude_model
    } else {
        &settings.orchestrator_review_codex_model
    };
    let mut args = workspace_args(
        &o.repo_id,
        &format!("Review: {}", p.title),
        agent.into(),
        Some(model.clone()),
    );
    args.start_ref = Some(tip);
    args.profile = Some("shipkit:reviewer".into());
    // Fail closed if the installed profile disappeared or lost its read-only flag.
    let profiles = crate::skills::list_profiles(&state.packs().map_err(err)?);
    if !profiles
        .iter()
        .any(|p| p.id == "shipkit:reviewer" && p.readonly)
    {
        return Err("Read-only Reviewer profile unavailable".into());
    }
    let base = p
        .base_sha
        .as_deref()
        .ok_or("Part has no pinned review base")?;
    let prompt = format!("{}\n\nReview the diff of this branch against {base} (`git diff {base}...HEAD`). Report only concrete bugs and missing requirements, max 5. Put findings in a numbered list above the final marker. End with exactly one line: REVIEW: OK or REVIEW: CHANGES.", p.brief);
    let reviewer = crate::create_workspace_inner(app, state, args).await?;
    o.parts[i].reviewer_workspace_id = Some(reviewer.id.clone());
    o.parts[i].review_rounds += 1;
    o.parts[i].status = "reviewing".into();
    if let Err(e) = save(state, o) {
        let _ = crate::archive_inner(state, &reviewer.id, false, false).await;
        return Err(e);
    }
    publish(app, state, o, "reviewing", Some(i), None);
    // A failed dispatch is never a review verdict.
    crate::send(
        app,
        state,
        &reviewer.id,
        prompt.clone(),
        Some(ORBIT_SKILL.into()),
        prompt,
    ).map_err(err)
}
async fn complete_review(
    app: &AppHandle,
    state: &AppState,
    o: &mut OrchestrationView,
    i: usize,
    ok: bool,
) -> CmdResult<()> {
    let id = o.parts[i]
        .reviewer_workspace_id
        .clone()
        .ok_or("Missing reviewer")?;
    let reviewer = state.db().workspace(&id).map_err(err)?;
    if reviewer.status == "running" {
        return Ok(());
    }
    if !ok {
        return Err("The reviewer stopped without completing the review. Inspect the part before retrying.".into());
    }
    let last = state.db().summary(&id).map_err(err)?.last_assistant_text.unwrap_or_default();
    let verdict = parse_review(&last);
    if verdict == ReviewVerdict::Unclear {
        return Err("The reviewer gave no clear verdict. Check the review before retrying.".into());
    }
    let p = &mut o.parts[i];
    p.review_findings = match &verdict {
        ReviewVerdict::Changes(f) => f.clone(),
        _ => vec![],
    };
    p.review_verdict = Some(
        match verdict {
            ReviewVerdict::Ok => "ok",
            ReviewVerdict::Changes(_) => "changes",
            ReviewVerdict::Unclear => "unclear",
        }
        .into(),
    );
    let fix = send_review_findings(p, &state.settings());
    p.status = if fix { "running" } else { "review" }.into();
    p.updated_at = db::now();
    save(state, o)?;
    crate::archive_inner(state, &id, false, false).await?;
    let _ = app.emit("workspace-archived", &id);
    let detail = if fix {
        format!("{} findings sent back", o.parts[i].review_findings.len())
    } else {
        "approved".into()
    };
    publish(
        app,
        state,
        o,
        "reviewed",
        Some(i),
        Some(format!(
            "Part {} reviewed by {}: {detail}",
            i + 1,
            agent_name(&reviewer.agent)
        )),
    );
    if fix {
        let p = &o.parts[i];
        let ws = state
            .db()
            .workspace(p.workspace_id.as_deref().ok_or("Missing part workspace")?)
            .map_err(err)?;
        let prompt = format!("A reviewer ({}) found:\n{}\nFix what's valid, explain what you disagree with, then stop.", reviewer.agent, p.review_findings.iter().enumerate().map(|(n,f)| format!("{}. {f}",n+1)).collect::<Vec<_>>().join("\n"));
        run_part(app, state, p, &ws, prompt)?;
    }
    Ok(())
}
async fn switch_part(
    app: &AppHandle,
    state: &AppState,
    o: &mut OrchestrationView,
    i: usize,
    agent: String,
) -> CmdResult<()> {
    let p = &o.parts[i];
    let old = state
        .db()
        .workspace(p.workspace_id.as_deref().ok_or("Missing part workspace")?)
        .map_err(err)?;
    let (st, work, stop_app) = (state.clone(), old.clone(), app.clone());
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        let _operation = crate::rewind::operation_lock(&work.id);
        goals::pause_workspace(&stop_app, &st, &work.id, "Agent limit; moving part");
        let _git = trunk::lock();
        trunk::commit_save_point(Path::new(&work.path), "wip: before agent limit fallback")
            .map_err(err)?;
        Ok(())
    })
    .await
    .map_err(err)??;
    o.parts[i].attempts += 1;
    save(state, o)?;
    crate::archive_inner(state, &old.id, false, false).await?;
    let _ = app.emit("workspace-archived", &old.id);
    // Keep the archived worktree and branch, freeing the branch for the replacement worktree.
    let path = old.path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _git = trunk::lock();
        git::run(Path::new(&path), &["switch", "--detach"])
    })
    .await
    .map_err(err)?
    .map_err(err)?;
    let s = state.settings();
    let model = if agent == "claude" {
        s.orchestrator_claude_model
    } else {
        s.orchestrator_codex_model
    };
    let mut args = workspace_args(
        &o.repo_id,
        &o.parts[i].title,
        agent.clone(),
        Some(model.clone()),
    );
    args.branch = Some(old.branch);
    args.existing_branch = true;
    let ws = crate::create_workspace_inner(app, state, args).await?;
    let p = &mut o.parts[i];
    p.agent = agent;
    p.model = Some(model);
    p.workspace_id = Some(ws.id.clone());
    p.status = "running".into();
    p.updated_at = db::now();
    let brief = format!("Continuing a part another agent started; check what's done first.\n{}\nDo not push or ship; Orbit will merge your branch.", p.brief);
    save(state, o)?;
    publish(
        app,
        state,
        o,
        "running",
        Some(i),
        Some(format!(
            "{} hit its limit; part {} moved to {}",
            agent_name(&old.agent),
            i + 1,
            agent_name(&ws.agent)
        )),
    );
    run_part(app, state, &o.parts[i], &ws, brief)
}

#[derive(Debug, PartialEq)]
enum MergeOutcome {
    Merged(String),
    Conflict(String),
    Deferred,
}
// Caller holds trunk's git lock and guarantees both workspaces are idle.
fn merge_git(
    lead: &Path,
    part: &Path,
    branch: &str,
    title: &str,
    idx: usize,
    squash: bool,
) -> CmdResult<MergeOutcome> {
    if !git::is_clean(lead) {
        return Err("Lead worktree has uncommitted changes; save them before merging".into());
    }
    trunk::commit_save_point(part, &format!("wip: {title}")).map_err(err)?;
    if squash
        && trunk::squash_wip(part, &git::run(lead, &["rev-parse", "HEAD"]).map_err(err)?)
            .map_err(err)?
            > 0
        && !git::is_clean(part)
    {
        git::run(
            part,
            &[
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--no-verify",
                "-m",
                &format!("orbit: part {idx} {title}"),
            ],
        )
        .map_err(err)?;
    }
    match git::run(
        lead,
        &[
            "merge",
            "--no-ff",
            branch,
            "-m",
            &format!("orbit: merge part {idx} {title}"),
        ],
    ) {
        Ok(_) => Ok(MergeOutcome::Merged(
            git::run(lead, &["rev-parse", "HEAD"]).map_err(err)?,
        )),
        Err(e) => {
            let merging = git::run(lead, &["rev-parse", "--verify", "MERGE_HEAD"]).is_ok();
            if !merging {
                return Err(err(e));
            }
            let conflicts = git::run(lead, &["diff", "--name-only", "--diff-filter=U"]);
            git::run(lead, &["merge", "--abort"]).map_err(err)?;
            let conflicts = conflicts.map_err(err)?;
            if conflicts.is_empty() {
                Err(err(e))
            } else {
                Ok(MergeOutcome::Conflict(conflicts))
            }
        }
    }
}
async fn merge_part(
    app: &AppHandle,
    state: &AppState,
    o: &mut OrchestrationView,
    i: usize,
) -> CmdResult<()> {
    let lead = state.db().workspace(&o.lead_workspace_id).map_err(err)?;
    let part = state
        .db()
        .workspace(
            o.parts[i]
                .workspace_id
                .as_deref()
                .ok_or("Part has no workspace")?,
        )
        .map_err(err)?;
    let (st, l, p, title, idx, squash) = (
        state.clone(),
        lead.clone(),
        part.clone(),
        o.parts[i].title.clone(),
        i,
        state.settings().squash_wip,
    );
    let resolving = o.parts[i].status == "merging";
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _operation = crate::rewind::operation_locks(&[&l.id, &p.id]);
        let _git = trunk::lock();
        if st.db().workspace(&l.id).map_err(err)?.status == "running"
            || st.db().workspace(&p.id).map_err(err)?.status == "running"
        {
            return Ok(MergeOutcome::Deferred);
        }
        if resolving {
            if git::run(
                Path::new(&l.path),
                &["merge-base", "--is-ancestor", &p.branch, "HEAD"],
            )
            .is_ok()
            {
                return Ok(MergeOutcome::Merged(
                    git::run(Path::new(&l.path), &["rev-parse", "HEAD"]).map_err(err)?,
                ));
            }
            return Err("Conflict resolution ended without merging the part branch".into());
        }
        merge_git(
            Path::new(&l.path),
            Path::new(&p.path),
            &p.branch,
            &title,
            idx,
            squash,
        )
    })
    .await
    .map_err(err)??;
    match result {
        MergeOutcome::Deferred => {}
        MergeOutcome::Merged(sha) => {
            o.parts[i].status = "merged".into();
            o.parts[i].merged_sha = Some(sha);
            o.parts[i].reason = None;
            o.parts[i].updated_at = db::now();
            save(state, o)?;
            publish(app, state, o, "merged", Some(i), None);
            match crate::archive_inner(state, &part.id, false, false).await {
                Ok(()) => {
                    let _ = app.emit("workspace-archived", &part.id);
                }
                Err(e) => publish(
                    app,
                    state,
                    o,
                    "merged",
                    Some(i),
                    Some(format!("Merged; could not archive part workspace: {e}")),
                ),
            }
        }
        MergeOutcome::Conflict(files) => {
            o.parts[i].status = "merging".into();
            o.parts[i].reason = Some(files.clone());
            o.parts[i].updated_at = db::now();
            save(state, o)?;
            publish(
                app,
                state,
                o,
                "merging",
                Some(i),
                Some(format!("Conflict: {files}")),
            );
            let prompt=format!("Orbit tried to merge part {i}: {}. Merge branch `{}` with git merge --no-ff and resolve conflicts keeping both sides' intent. Complete the merge commit. Conflicts:\n{files}",o.parts[i].title,part.branch);
            // Recheck under operation lock; a user turn may have started during the blocking job.
            let (app, st, id) = (app.clone(), state.clone(), lead.id.clone());
            let sent = tauri::async_runtime::spawn_blocking(move || -> CmdResult<bool> {
                let _operation = crate::rewind::operation_lock(&id);
                if st.db().workspace(&id).map_err(err)?.status == "running" {
                    return Ok(false);
                }
                crate::send(
                    &app,
                    &st,
                    &id,
                    prompt.clone(),
                    Some(ORBIT_SKILL.into()),
                    prompt,
                )
                .map_err(err)?;
                Ok(true)
            })
            .await
            .map_err(err)??;
            if !sent {
                o.parts[i].status = "review".into();
                save(state, o)?;
            }
        }
    }
    Ok(())
}

enum FinalCheck {
    Deferred,
    Checked(Option<crate::checks::CheckResult>),
}

pub async fn advance(app: &AppHandle, state: &AppState, id: &str) {
    let _guard = ADVANCE.lock().await;
    advance_locked(app, state, id, None).await;
}
/// Set when a part was kept back because too many tasks wait for the user.
static HELD: AtomicBool = AtomicBool::new(false);
/// Goes on with the splits that kept a part back, now that there is room.
pub async fn release_held(app: &AppHandle, state: &AppState) {
    if !HELD.swap(false, Ordering::Relaxed) {
        return;
    }
    let running = state.db().orchestrations(None).unwrap_or_default();
    for o in running.into_iter().filter(|o| o.status == "running") {
        advance(app, state, &o.id).await;
    }
}
/// Which parts may start now. While work is held, the first parts of a split the user just started and a part they
/// retried (`asked`) still go; the ones that would follow by themselves wait.
fn allowed(parts: &[Part], holding: bool, asked: Option<usize>) -> Vec<usize> {
    let begun = parts.iter().any(|p| p.workspace_id.is_some());
    startable(parts).into_iter().filter(|i| !holding || !begun || asked == Some(*i)).collect()
}
async fn advance_locked(app: &AppHandle, state: &AppState, id: &str, asked: Option<usize>) {
    let Ok(mut o) = load(state, id) else { return };
    if o.status != "running" {
        return;
    }
    for i in 0..o.parts.len() {
        if ready_to_merge(&o.parts[i]) && needs_review(&o.parts[i], &state.settings()) {
            if let Err(e) = start_review(app, state, &mut o, i).await {
                fail_part(app, state, &mut o, i, e);
            }
        } else if ready_to_merge(&o.parts[i]) || o.parts[i].status == "merging" {
            if let Err(e) = merge_part(app, state, &mut o, i).await {
                fail_part(app, state, &mut o, i, e);
            }
        }
    }
    // Merge failure never cancels independent work. Failed dependencies remain waiting for retry.
    let lead_running = state
        .db()
        .workspace(&o.lead_workspace_id)
        .map(|w| w.status == "running")
        .unwrap_or(true);
    let holding = crate::tasks::holding(state);
    let next = allowed(&o.parts, holding, asked);
    if next.len() < startable(&o.parts).len() {
        HELD.store(true, Ordering::Relaxed);
    }
    for i in next.into_iter().filter(|_| !lead_running) {
        if let Err(e) = start_part(app, state, &mut o, i).await {
            fail_part(app, state, &mut o, i, e);
        }
    }
    let deps = o
        .parts
        .iter()
        .map(|p| p.depends_on.clone())
        .collect::<Vec<_>>();
    let lead_idle = state
        .db()
        .workspace(&o.lead_workspace_id)
        .map(|w| w.status != "running")
        .unwrap_or(false);
    if parts::progress(&states(&o.parts), &deps) == parts::Progress::Done && lead_idle {
        o.status = "merging".into();
        if save(state, &mut o).is_err() {
            return;
        }
        publish(
            app,
            state,
            &o,
            "merging",
            None,
            Some("Running integrated checks".into()),
        );
        let (st, lead_id, check_app) = (state.clone(), o.lead_workspace_id.clone(), app.clone());
        let result = tauri::async_runtime::spawn_blocking(move || -> CmdResult<FinalCheck> {
            let (ws, generation) = {
                let _operation = crate::rewind::operation_lock(&lead_id);
                let ws = st.db().workspace(&lead_id).map_err(err)?;
                if ws.status == "running" {
                    return Ok(FinalCheck::Deferred);
                }
                (ws, crate::turn_checks::generation(&lead_id))
            };
            // Checks can take minutes; never hold the operation/Git locks while running them.
            let head = git::run(Path::new(&ws.path), &["rev-parse", "HEAD"]).map_err(err)?;
            let checked = trunk::resolve_command(&st, &ws)
                .map(|cmd| crate::turn_checks::run_check(&st, Path::new(&ws.path), &cmd));
            let _operation = crate::rewind::operation_lock(&lead_id);
            let fresh = st.db().workspace(&lead_id).map_err(err)?;
            if fresh.status == "running"
                || crate::turn_checks::generation(&lead_id) != generation
                || git::run(Path::new(&ws.path), &["rev-parse", "HEAD"]).map_err(err)? != head
            {
                return Ok(FinalCheck::Deferred);
            }
            if let Some(c) = &checked {
                let updated = st
                    .db()
                    .set_checks(&lead_id, !c.ok, &c.command, &c.output_tail)
                    .map_err(err)?;
                crate::emit_workspace(&check_app, &updated);
            }
            Ok(FinalCheck::Checked(checked))
        })
        .await;
        let (failure, failed_to_run) = match result {
            Ok(Ok(FinalCheck::Deferred)) => {
                o.status = "running".into();
                let _ = save(state, &mut o);
                publish(
                    app,
                    state,
                    &o,
                    "running",
                    None,
                    Some("Waiting for the lead before integrated checks".into()),
                );
                return;
            }
            Ok(Ok(FinalCheck::Checked(Some(c)))) => {
                crate::on_agent_event(
                    app,
                    state,
                    &o.lead_workspace_id,
                    AgentEvent::Checks {
                        status: if c.ok { "passed" } else { "failed" }.into(),
                        command: c.command.clone(),
                        tail: (!c.ok).then(|| c.output_tail.clone()),
                        attempt: 1,
                        max: 1,
                        duration_ms: Some(c.duration_ms),
                        // Ran on the integrated branch, not this chat's folder.
                        change: None,
                    },
                );
                (
                    (!c.ok).then(|| {
                        format!(
                            "Integrated checks failed: {}",
                            crate::turn_checks::failure_tail(&c.output_tail, 60, 6000)
                        )
                    }),
                    false,
                )
            }
            Ok(Ok(FinalCheck::Checked(None))) => (None, false),
            Ok(Err(e)) => (Some(e), true),
            Err(e) => (Some(err(e)), true),
        };
        o.error = failure;
        // Merges are complete even when acceptance checks fail; the lead's checks flag feeds the inbox.
        o.status = if failed_to_run { "failed" } else { "done" }.into();
        let _ = save(state, &mut o);
        publish(app, state, &o, &o.status, None, o.error.clone());
        let ws = state.db().workspace(&o.lead_workspace_id).ok();
        crate::notify_turn_done(
            app,
            &state.settings(),
            ws.as_ref(),
            o.error.is_some(),
            o.error.as_deref(),
        );
    }
}
fn fail_part(
    app: &AppHandle,
    state: &AppState,
    o: &mut OrchestrationView,
    i: usize,
    reason: String,
) {
    o.parts[i].status = "failed".into();
    o.parts[i].reason = Some(reason.clone());
    o.parts[i].updated_at = db::now();
    let _ = save(state, o);
    publish(app, state, o, "failed", Some(i), Some(reason));
}
pub fn goal_changed(app: &AppHandle, state: &AppState, g: &goals::Goal) {
    if matches!(g.status.as_str(), "running" | "paused") {
        return;
    }
    enqueue_completion(
        app,
        state,
        &g.workspace_id,
        Some((g.status == "done", g.reason.clone())),
        false,
    );
}
pub fn finish_turn(
    app: &AppHandle,
    state: &AppState,
    workspace: &str,
    event: &AgentEvent,
    goal_turn: bool,
) {
    if let AgentEvent::TurnCompleted {
        is_error,
        interrupted,
        error,
        ..
    } = event
    {
        let limit = *is_error && error.as_deref().is_some_and(is_limit_error);
        if limit && goal_turn {
            let current = state.db().orchestration_for_workspace(workspace).ok().flatten();
            if current.is_some_and(|o| o.status == "running" && o.parts.iter().any(|p|
                p.status == "running" && p.workspace_id.as_deref() == Some(workspace))) {
                // Invalidate the goal before after_turn can send a retry to the
                // capped provider, even when a provider switch is disallowed.
                goals::pause_workspace(app, state, workspace, "Agent limit reached");
            }
        }
        let outcome = split_outcome(goal_turn, *is_error, *interrupted, error.clone());
        enqueue_completion(app, state, workspace, outcome, true);
    }
}
// Ordinary goal turns, including retryable errors, belong to the goal loop.
// A limit or interruption must end this attempt without spending another turn.
fn split_outcome(
    goal_turn: bool,
    is_error: bool,
    interrupted: bool,
    error: Option<String>,
) -> Option<(bool, Option<String>)> {
    if interrupted {
        return Some((false, Some("Interrupted".into())));
    }
    if goal_turn && !(is_error && error.as_deref().is_some_and(is_limit_error)) {
        return None;
    }
    Some((!is_error, error))
}

pub(crate) fn owns_split_turn(o: &OrchestrationView, workspace: &str) -> bool {
    o.status == "running" && o.parts.iter().any(|p| match p.status.as_str() {
        "running" => p.workspace_id.as_deref() == Some(workspace),
        "reviewing" => p.reviewer_workspace_id.as_deref() == Some(workspace),
        "merging" => o.lead_workspace_id == workspace,
        _ => false,
    })
}

fn enqueue_completion(
    app: &AppHandle,
    state: &AppState,
    workspace: &str,
    outcome: Option<(bool, Option<String>)>,
    turn: bool,
) {
    let (app, state, workspace) = (app.clone(), state.clone(), workspace.to_string());
    tauri::async_runtime::spawn(async move {
        let _guard = ADVANCE.lock().await;
        let current = state
            .db()
            .orchestration_for_workspace(&workspace)
            .ok()
            .flatten();
        let Some(mut o) = current.filter(|o| o.status == "running") else {
            return;
        };
        if let Some(i) = o.parts.iter().position(|p| {
            p.reviewer_workspace_id.as_deref() == Some(&workspace) && p.status == "reviewing"
        }) {
            if let Some((ok, _)) = outcome {
                if let Err(e) = complete_review(&app, &state, &mut o, i, ok).await {
                    fail_part(&app, &state, &mut o, i, e);
                }
            }
            advance_locked(&app, &state, &o.id, None).await;
            return;
        }
        if let Some(i) = o
            .parts
            .iter()
            .position(|p| p.workspace_id.as_deref() == Some(&workspace) && p.status == "running")
        {
            if let Some((ok, reason)) = outcome {
                if ok {
                    let running = state
                        .db()
                        .workspace(&workspace)
                        .map(|w| w.status == "running")
                        .unwrap_or(true);
                    if running {
                        return;
                    }
                    o.parts[i].status = "review".into();
                    o.parts[i].updated_at = db::now();
                    let _ = save(&state, &mut o);
                    publish(&app, &state, &o, "review", Some(i), reason);
                } else {
                    let (stop_app, stop_state, stop_ws) =
                        (app.clone(), state.clone(), workspace.clone());
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        let _operation = crate::rewind::operation_lock(&stop_ws);
                        if goals::active(&stop_state, &stop_ws) {
                            goals::pause_workspace(
                                &stop_app,
                                &stop_state,
                                &stop_ws,
                                "Orchestration part failed",
                            );
                            if let Some(h) = stop_state.sessions_lock().get(&stop_ws) {
                                h.send(Command::Interrupt);
                            }
                        }
                    })
                    .await;
                    let reason = reason.unwrap_or_else(|| "Part failed".into());
                    let limits = crate::relock(&state.rate_limits).snapshots();
                    let alternate =
                        fallback_agent(&o.parts[i], &reason, &limits, &state.settings())
                            .map(str::to_string);
                    if let Some(agent) = alternate {
                        if let Err(e) = switch_part(&app, &state, &mut o, i, agent).await {
                            fail_part(&app, &state, &mut o, i, e);
                        }
                    } else {
                        fail_part(&app, &state, &mut o, i, reason);
                    }
                }
            }
        } else {
            let part_waits_for_idle = o
                .parts
                .iter()
                .any(|p| p.workspace_id.as_deref() == Some(&workspace) && ready_to_merge(p));
            if !turn || (workspace != o.lead_workspace_id && !part_waits_for_idle) {
                return;
            }
        }
        advance_locked(&app, &state, &o.id, None).await;
    });
}

pub(crate) fn active_workspace(state: &AppState, workspace: &str) -> bool {
    state
        .db()
        .orchestration_for_workspace(workspace)
        .ok()
        .flatten()
        .is_some_and(|o| matches!(o.status.as_str(), "running" | "merging" | "paused"))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(parts: Value) -> CmdResult<Vec<Part>> {
        parse_orchestration(&json!({"summary":"Split", "parts":parts})).map(|(_, p)| p)
    }
    fn part(agent: &str) -> Part {
        Part {
            agent: agent.into(),
            brief: "Implement".into(),
            title: "Part".into(),
            status: "waiting".into(),
            ..Default::default()
        }
    }
    #[test]
    fn reviews_require_a_terminal_marker_and_parse_numbered_findings() {
        for text in [
            "REVIEW: OK",
            " \n review : ok  \n",
            "Checked the diff.\nReViEw: oK",
        ] {
            assert_eq!(parse_review(text), ReviewVerdict::Ok);
        }
        assert_eq!(parse_review("1. src/a.rs:3 crashes on empty input\n   because index zero is missing\n2) Missing the required check.\n  review: changes "), ReviewVerdict::Changes(vec!["src/a.rs:3 crashes on empty input because index zero is missing".into(), "Missing the required check.".into()]));
        for text in [
            "",
            "Looks fine",
            "REVIEW: OK\nmore text",
            "REVIEW: MAYBE",
            "REVIEW: CHANGES",
            "Change this\nREVIEW: CHANGES",
        ] {
            assert_eq!(parse_review(text), ReviewVerdict::Unclear, "{text}");
        }
        let many = format!(
            "{}\nREVIEW: CHANGES",
            (1..8)
                .map(|n| format!("{n}. Bug {n}"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        assert!(matches!(parse_review(&many), ReviewVerdict::Changes(f) if f.len() == 5));
    }
    #[test]
    fn review_rounds_bound_review_and_fix_turns() {
        let mut p = part("claude");
        let mut s = Settings::default();
        assert!(needs_review(&p, &s));
        s.orchestrator_cross_review = false;
        assert!(!needs_review(&p, &s));
        s.orchestrator_cross_review = true;
        s.orchestrator_review_rounds = 0;
        assert!(!needs_review(&p, &s));
        for max in 1..=3 {
            s.orchestrator_review_rounds = max;
            p.review_verdict = None;
            p.review_rounds = 0;
            assert!(needs_review(&p, &s));
            for round in 1..=max {
                p.review_rounds = round;
                p.review_verdict = Some("changes".into());
                assert!(send_review_findings(&p, &s));
                assert_eq!(needs_review(&p, &s), round < max);
            }
            p.review_rounds += 1;
            assert!(!send_review_findings(&p, &s));
            for verdict in ["ok", "unclear"] {
                p.review_rounds = 1;
                p.review_verdict = Some(verdict.into());
                assert!(!needs_review(&p, &s));
                assert!(!send_review_findings(&p, &s));
            }
        }
    }
    #[test]
    fn limit_errors_are_specific_and_real_nonlimit_fixtures_stay_negative() {
        // No captured limit-failure stream exists yet; these message examples are synthetic.
        for text in [
            "You've hit your usage limit. Try again later.",
            "You've hit your limit - resets 4pm",
            "Rate limit reached",
            "rate-limit exceeded",
            "Usage limit exceeded",
            "HTTP 429 Too Many Requests",
            "usage_limit_reached",
            "rateLimitExceeded",
            "Limit reached for this account",
        ] {
            assert!(is_limit_error(text), "{text}");
        }
        for text in [
            "",
            "limit the diff to five files",
            "Unlimited access",
            "4290 tokens",
            "a rate limiter",
            "The limit is 5",
            "usage limits go further",
        ] {
            assert!(!is_limit_error(text), "{text}");
        }
        for fixture in [
            include_str!("../tests/fixtures/claude_auth_error.jsonl"),
            include_str!("../tests/fixtures/codex_model_error.jsonl"),
            include_str!("../tests/fixtures/claude_real_turn.jsonl"),
            include_str!("../tests/fixtures/codex_rate_limits.jsonl"),
        ] {
            assert!(!is_limit_error(fixture));
        }
    }
    #[test]
    fn fallback_requires_permission_headroom_and_an_unused_switch() {
        let mut s = Settings::default();
        let mut p = part("claude");
        p.attempts = 1;
        assert_eq!(fallback_agent(&p, "usage limit", &[], &s), Some("codex"));
        assert_eq!(fallback_agent(&p, "authentication failed", &[], &s), None);
        s.orchestrator_fallback = false;
        assert_eq!(fallback_agent(&p, "429", &[], &s), None);
        s.orchestrator_fallback = true;
        s.orchestrator_agents = "claude".into();
        assert_eq!(fallback_agent(&p, "429", &[], &s), None);
        s.orchestrator_agents = "codex".into();
        assert_eq!(fallback_agent(&p, "429", &[], &s), Some("codex"));
        s.orchestrator_agents = "both".into();
        for kind in ["fiveHour", "weekly"] {
            assert_eq!(
                fallback_agent(&p, "429", &[limits(AgentKind::Codex, kind, 85.0)], &s),
                None
            );
        }
        assert_eq!(
            fallback_agent(&p, "429", &[limits(AgentKind::Codex, "weekly", 84.0)], &s),
            Some("codex")
        );
        p.attempts = 2;
        assert_eq!(fallback_agent(&p, "429", &[], &s), None);
        p.agent = "codex".into();
        p.attempts = 1;
        assert_eq!(fallback_agent(&p, "429", &[], &s), Some("claude"));
        assert_eq!(
            fallback_agent(
                &p,
                "429",
                &[RateLimits {
                    agent: AgentKind::Claude,
                    windows: vec![],
                    status: Some("rejected".into())
                }],
                &s
            ),
            None
        );
    }
    #[test]
    fn parsing_validates_and_remaps_dependency_remapping() {
        let p=parse(json!([
            {"agent":"Claude","brief":"First", "files":["a/**"], "checks":["test a"],"model":"haiku","why":"Design"},
            {"agent":"unknown","brief":"Drop"},
            {"agent":"codex","brief":"Last","dependsOn":[0,1,2,99,0]},
            {"agent":"claude","brief":" "},
            {"agent":"codex","brief":"After","dependsOn":[2]}
        ])).unwrap();
        assert_eq!(p.len(), 3);
        assert_eq!(p[0].agent, "claude");
        assert_eq!(p[0].files, ["a/**"]);
        assert_eq!(p[0].checks, ["test a"]);
        assert_eq!(p[0].model.as_deref(), Some("haiku"));
        assert_eq!(p[1].depends_on, [0]);
        assert_eq!(p[2].depends_on, [1]);
        assert_eq!(p[2].idx, 2);
        assert!(parse(json!([{"agent":"unknown","brief":"x"}])).is_err());
        assert!(parse(json!([{"agent":"claude","brief":" "}])).is_err());
        assert!(parse_orchestration(&json!({})).is_err());
        assert!(parse(json!([{"agent":"claude","brief":"a","dependsOn":[1]},{"agent":"codex","brief":"b","dependsOn":[0]}])).unwrap_err().contains("cycle"));
        assert_eq!(
            parse(json!((0..9)
                .map(|_| json!({"agent":"claude","brief":"x"}))
                .collect::<Vec<_>>()))
            .unwrap()
            .len(),
            6
        );
    }
    fn limits(agent: AgentKind, kind: &str, used: f64) -> RateLimits {
        RateLimits {
            agent,
            windows: vec![crate::agent::LimitWindow {
                kind: kind.into(),
                used_percent: used,
                resets_at: None,
            }],
            status: None,
        }
    }
    #[test]
    fn routing_honors_modes_thresholds_models_and_headroom() {
        let mut s = Settings::default();
        let mut p = vec![part("claude"), part("codex")];
        let r = route(&p, &[], &s);
        assert_eq!((&*r[0].model, &*r[1].model), ("sonnet", "gpt-6.1-sol"));
        p[0].model = Some("haiku".into());
        assert_eq!(route(&p, &[], &s)[0].model, "haiku");
        for kind in ["fiveHour", "weekly"] {
            let c = limits(AgentKind::Claude, kind, 85.0);
            let r = route(&p, std::slice::from_ref(&c), &s);
            assert_eq!(r[0].agent, "codex");
            assert_eq!(r[0].model, "gpt-6.1-sol");
            assert!(r[0].why.contains("headroom"));
            assert_eq!(
                route(&p, &[c, limits(AgentKind::Codex, "weekly", 90.0)], &s)[0].agent,
                "claude"
            );
        }
        assert_eq!(
            route(&p, &[limits(AgentKind::Claude, "fiveHour", 84.9)], &s)[0].agent,
            "claude"
        );
        assert_eq!(
            route(&p, &[limits(AgentKind::Claude, "other", 100.0)], &s)[0].agent,
            "claude"
        );
        assert_eq!(
            route(&p, &[limits(AgentKind::Codex, "weekly", 85.0)], &s)[1].agent,
            "claude"
        );
        s.orchestrator_limit_share = 50;
        assert_eq!(
            route(&p, &[limits(AgentKind::Claude, "weekly", 50.0)], &s)[0].agent,
            "codex"
        );
        for agent in ["claude", "codex"] {
            s.orchestrator_agents = agent.into();
            assert!(route(
                &p,
                &[
                    limits(AgentKind::Claude, "weekly", 100.0),
                    limits(AgentKind::Codex, "weekly", 100.0)
                ],
                &s
            )
            .iter()
            .all(|r| r.agent == agent));
        }
        s.orchestrator_claude_model = "haiku".into();
        p[0].model = None;
        s.orchestrator_agents = "claude".into();
        assert_eq!(route(&p, &[], &s)[0].model, "haiku");
    }
    #[test]
    fn parallel_overlap_warnings_and_merged_dependency_scheduling() {
        let mut p = vec![part("claude"), part("codex"), part("claude")];
        p[0].files = vec!["src/*.rs".into()];
        p[1].files = vec!["src/db.rs".into()];
        p[2].files = vec!["docs/**".into()];
        assert_eq!(overlaps(&p), vec![(0, 1, "src/*.rs / src/db.rs".into())]);
        assert!(!glob_intersects("*.rs", "*.ts"));
        assert!(glob_intersects("src/a?.rs", "src/*.rs"));
        p[1].depends_on = vec![0];
        p[2].depends_on = vec![1];
        p[2].files = vec!["src/**".into()];
        assert!(overlaps(&p).is_empty());
        assert_eq!(startable(&p), [0]);
        p[0].status = "review".into();
        assert!(startable(&p).is_empty());
        assert!(ready_to_merge(&p[0]));
        p[0].status = "merged".into();
        assert_eq!(startable(&p), [1]);
        p[1].status = "failed".into();
        assert!(startable(&p).is_empty());
        p[1].status = "merged".into();
        assert_eq!(startable(&p), [2]);
    }
    #[test]
    fn database_round_trip_edits_and_workspace_lookup() {
        let db = db::Db::memory();
        let mut p = part("claude");
        p.id = "p".into();
        p.workspace_id = Some("child".into());
        p.files = vec!["src/**".into()];
        p.base_sha = Some("base".into());
        p.reviewer_workspace_id = Some("reviewer".into());
        p.review_verdict = Some("changes".into());
        p.review_findings = vec!["Missing validation".into()];
        p.review_rounds = 1;
        p.checks = vec!["cargo test".into()];
        let mut o = OrchestrationView {
            id: "o".into(),
            repo_id: "r".into(),
            lead_workspace_id: "lead".into(),
            prompt: "Do it".into(),
            summary: "Split".into(),
            status: "proposed".into(),
            created_at: 1,
            updated_at: 2,
            error: None,
            parts: vec![p],
            overlaps: vec![],
        };
        db.save_orchestration(&o).unwrap();
        assert_eq!(db.orchestration("o").unwrap(), Some(o.clone()));
        for ws in ["lead", "child", "reviewer"] {
            assert_eq!(db.orchestration_for_workspace(ws).unwrap(), Some(o.clone()));
        }
        assert!(db.orchestration_for_workspace("other").unwrap().is_none());
        assert!(db.orchestrations(Some("other")).unwrap().is_empty());
        o.parts[0].status = "merged".into();
        o.parts[0].merged_sha = Some("sha".into());
        o.status = "done".into();
        db.save_orchestration(&o).unwrap();
        assert_eq!(db.orchestrations(Some("r")).unwrap(), vec![o.clone()]);
        let mut invalid = o.clone();
        invalid.status = "running".into();
        invalid.parts.push(invalid.parts[0].clone());
        assert!(db.save_orchestration(&invalid).is_err());
        assert_eq!(db.orchestration("o").unwrap(), Some(o.clone()));
        o.parts.clear();
        db.save_orchestration(&o).unwrap();
        assert!(db.orchestration("o").unwrap().unwrap().parts.is_empty());
        assert!(db.orchestration_for_workspace("child").unwrap().is_none());
    }
    fn saved_split(status: &str, states: &[&str]) -> OrchestrationView {
        OrchestrationView {
            id: "split".into(), repo_id: "r".into(), lead_workspace_id: "lead".into(),
            prompt: "Do it".into(), summary: "Split".into(), status: status.into(),
            created_at: 1, updated_at: 2, error: None, overlaps: vec![],
            parts: states.iter().enumerate().map(|(i, status)| Part {
                id: format!("part-{i}"), idx: i, status: status.to_string(),
                workspace_id: Some(format!("child-{i}")), attempts: 1, ..part("claude")
            }).collect(),
        }
    }

    #[test]
    fn restart_stops_dispatch_and_resumes_only_incomplete_work() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let mut split = saved_split("running", &["merged", "running", "reviewing", "waiting", "merging"]);
        split.parts[0].merged_sha = Some("saved".into());
        split.parts[2].review_rounds = 1;
        split.parts[2].reviewer_workspace_id = Some("reviewer".into());
        split.parts[3].depends_on = vec![1];
        db::Db::open(&path).unwrap().save_orchestration(&split).unwrap();
        let mut recovered = db::Db::open(&path).unwrap().orchestration("split").unwrap().unwrap();
        assert_eq!(recovered.status, "paused");
        assert!(!owns_split_turn(&recovered, "child-1"));
        assert_eq!(recovered.parts, split.parts);
        assert_eq!(prepare_resume(&mut recovered).unwrap(), vec![1]);
        assert_eq!(recovered.parts[0].merged_sha.as_deref(), Some("saved"));
        assert_eq!(recovered.parts[1].workspace_id.as_deref(), Some("child-1"));
        assert_eq!(recovered.parts[2].status, "review");
        assert_eq!(recovered.parts[2].review_rounds, 0);
        assert!(recovered.parts[2].reviewer_workspace_id.is_none());
        assert_eq!(recovered.parts[4].status, "merging");
        assert!(startable(&recovered.parts).is_empty());
        assert!(prepare_resume(&mut recovered).is_err());
    }

    #[test]
    fn restart_does_not_reopen_cancelled_plans_or_repeat_planning() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        for (before, after) in [("planning", "failed"), ("proposed", "proposed"),
            ("cancelled", "cancelled"), ("done", "done"), ("merging", "paused")] {
            let split = saved_split(before, &["merged"]);
            db::Db::open(&path).unwrap().save_orchestration(&split).unwrap();
            let saved = db::Db::open(&path).unwrap().orchestration("split").unwrap().unwrap();
            assert_eq!(saved.status, after);
        }
    }

    #[test]
    fn failed_part_only_blocks_its_dependents() {
        let mut o = saved_split("running", &["failed", "waiting", "waiting", "waiting"]);
        o.parts[1].depends_on = vec![0];
        o.parts[3].depends_on = vec![1, 2];
        assert_eq!(startable(&o.parts), vec![2]);
        o.parts[2].status = "merged".into();
        assert!(startable(&o.parts).is_empty());
        o.parts[0].status = "merged".into();
        assert_eq!(startable(&o.parts), vec![1]);
        o.parts[1].status = "merged".into();
        assert_eq!(startable(&o.parts), vec![3]);
    }

    #[test]
    fn a_full_queue_holds_only_the_parts_that_would_follow_by_themselves() {
        let mut o = saved_split("running", &["merged", "waiting", "waiting"]);
        o.parts[1].depends_on = vec![0];
        for p in &mut o.parts { p.workspace_id = None; }
        // Just started: what the user pressed Start on goes ahead.
        assert_eq!(allowed(&o.parts, true, None), vec![1, 2]);
        o.parts[0].workspace_id = Some("child-0".into());
        assert!(allowed(&o.parts, true, None).is_empty());
        assert_eq!(allowed(&o.parts, true, Some(2)), vec![2]);
        assert_eq!(allowed(&o.parts, false, None), vec![1, 2]);
    }
    #[test]
    fn cancelling_interrupts_only_owned_turns_and_blocks_late_dispatch() {
        let mut o = saved_split("running", &["running", "reviewing", "merging", "merged", "failed", "waiting"]);
        o.parts[1].reviewer_workspace_id = Some("reviewer".into());
        o.parts[3].merged_sha = Some("kept".into());
        assert!(owns_split_turn(&o, "child-0"));
        assert!(owns_split_turn(&o, "reviewer"));
        assert!(!owns_split_turn(&o, "child-1"));
        assert_eq!(cancel_parts(&mut o), ["child-0", "lead", "reviewer"]);
        assert_eq!(o.parts[3].merged_sha.as_deref(), Some("kept"));
        assert_eq!(o.parts[3].status, "merged");
        assert!(o.parts.iter().all(|p| p.status == "cancelled" || p.status == "merged"));
        assert!(startable(&o.parts).is_empty());
        assert!(!owns_split_turn(&o, "child-0"));
        assert!(!owns_split_turn(&o, "reviewer"));
        assert!(cancel_parts(&mut o).is_empty());
        let mut paused = saved_split("paused", &["running"]);
        assert!(cancel_parts(&mut paused).is_empty());
    }

    #[test]
    fn goal_retries_do_not_race_a_limit_switch_or_an_interrupt() {
        let rate = Some("rate limit exceeded".to_string());
        assert_eq!(split_outcome(true, true, false, rate.clone()), Some((false, rate.clone())));
        assert_eq!(split_outcome(true, true, true, rate), Some((false, Some("Interrupted".into()))));
        assert_eq!(split_outcome(true, true, false, Some("temporary".into())), None);
        assert_eq!(split_outcome(true, false, false, None), None);
        assert_eq!(split_outcome(false, false, false, None), Some((true, None)));
        let settings = Settings::default();
        let capped = [limits(AgentKind::Codex, "weekly", 100.0), limits(AgentKind::Claude, "fiveHour", 100.0)];
        let routed = route(&[part("claude")], &capped, &settings);
        assert!(!agent_available(&routed[0].agent, &capped, &settings));
    }

    fn commit(path: &Path, file: &str, text: &str, message: &str) {
        std::fs::write(path.join(file), text).unwrap();
        git::run(path, &["add", "-A"]).unwrap();
        git::run(path, &["commit", "-qm", message]).unwrap();
    }
    fn repo() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let lead = tmp.path().join("lead");
        let part = tmp.path().join("part");
        std::fs::create_dir(&lead).unwrap();
        git::run(&lead, &["init", "-q", "-b", "main"]).unwrap();
        git::run(&lead, &["config", "core.autocrlf", "false"]).unwrap();
        git::run(&lead, &["config", "user.name", "Test"]).unwrap();
        git::run(&lead, &["config", "user.email", "test@example.com"]).unwrap();
        commit(&lead, "base.txt", "base\n", "base");
        git::run(
            &lead,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "part",
                part.to_str().unwrap(),
            ],
        )
        .unwrap();
        (tmp, lead, part)
    }
    #[test]
    fn fallback_preserves_dirty_work_on_the_same_branch() {
        let _git = trunk::lock();
        let (tmp, lead, part) = repo();
        std::fs::write(part.join("partial.txt"), "work so far").unwrap();
        trunk::commit_save_point(&part, "wip: before agent limit fallback").unwrap();
        let tip = git::run(&part, &["rev-parse", "HEAD"]).unwrap();
        git::run(&part, &["switch", "--detach"]).unwrap();
        let replacement = tmp.path().join("replacement");
        git::create_worktree_existing(&lead, &replacement, "part").unwrap();
        assert_eq!(git::run(&replacement, &["rev-parse", "HEAD"]).unwrap(), tip);
        assert_eq!(
            git::run(&replacement, &["branch", "--show-current"]).unwrap(),
            "part"
        );
        assert_eq!(
            std::fs::read_to_string(replacement.join("partial.txt")).unwrap(),
            "work so far"
        );
    }
    #[test]
    fn merge_part_commits_dirty_work_and_squashes_wip() {
        let _git = trunk::lock();
        let (_tmp, lead, part) = repo();
        commit(&part, "a.txt", "A\n", "wip: first");
        std::fs::write(part.join("b.txt"), "B\n").unwrap();
        let outcome = merge_git(&lead, &part, "part", "Files", 0, true).unwrap();
        assert!(matches!(outcome, MergeOutcome::Merged(_)));
        assert_eq!(std::fs::read_to_string(lead.join("a.txt")).unwrap(), "A\n");
        assert_eq!(std::fs::read_to_string(lead.join("b.txt")).unwrap(), "B\n");
        assert!(git::is_clean(&lead));
        assert!(git::is_clean(&part));
        assert!(git::run(&lead, &["merge-base", "--is-ancestor", "part", "HEAD"]).is_ok());
        assert_eq!(
            git::run(&part, &["log", "--format=%s", "main~1..HEAD"]).unwrap(),
            "orbit: part 0 Files"
        );
    }
    #[test]
    fn merge_part_conflict_aborts_and_keeps_lead_clean() {
        let _git = trunk::lock();
        let (_tmp, lead, part) = repo();
        commit(&lead, "base.txt", "lead\n", "lead");
        commit(&part, "base.txt", "part\n", "part");
        let before = git::run(&lead, &["rev-parse", "HEAD"]).unwrap();
        assert!(matches!(
            merge_git(&lead, &part, "part", "Conflict", 0, false).unwrap(),
            MergeOutcome::Conflict(_)
        ));
        assert_eq!(git::run(&lead, &["rev-parse", "HEAD"]).unwrap(), before);
        assert!(git::is_clean(&lead));
        assert!(git::run(&lead, &["rev-parse", "--verify", "MERGE_HEAD"]).is_err());
        assert_eq!(
            std::fs::read_to_string(lead.join("base.txt")).unwrap(),
            "lead\n"
        );
    }
    #[test]
    fn orchestrator_settings_validation() {
        let s = Settings::default();
        for patch in [
            json!({"orchestratorReviewRounds":4}),
            json!({"orchestratorReviewRounds":-1}),
            json!({"orchestratorReviewClaudeModel":" "}),
            json!({"orchestratorReviewCodexModel":""}),
            json!({"orchestratorCrossReview":"true"}),
            json!({"orchestratorFallback":1}),
            json!({"orchestratorAgents":"unknown"}),
            json!({"orchestratorLimitShare":101}),
            json!({"orchestratorLimitShare":0}),
            json!({"orchestratorPartTurns":0}),
            json!({"orchestratorClaudeModel":" "}),
            json!({"modelOrchestratePlan":"off"}),
        ] {
            assert!(s.patched(&patch).is_err(), "{patch}");
        }
        assert_eq!(
            s.patched(
                &json!({"modelOrchestratePlan":"local:planner","orchestratorAgents":"codex"})
            )
            .unwrap()
            .orchestrator_agents,
            "codex"
        );
        assert!(!crate::llm::Task::OrchestratePlan.optional());
    }
}
