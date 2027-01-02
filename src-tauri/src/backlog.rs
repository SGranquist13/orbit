//! Task templates and the per-repo backlog.
//!
//! A template is a saved prompt with blanks (`{{name}}`, `{{name:default}}`) plus optional agent, model,
//! role and goal defaults. The backlog is a per-repo list of someday tasks; while `backlogAutoStart` is on,
//! the routines tick starts the top item (a workspace on a `backlog/` branch) when the fleet has been idle
//! for `backlogIdleMinutes`. "Idle" is deliberately conservative: nothing running (backlog's own
//! workspaces aside, up to `backlogConcurrency`), no goal or orchestration running, you have not typed to
//! an agent recently, and neither agent is close to its 5-hour limit. It also waits while too many tasks
//! wait for you (`tasks::holding`).
use crate::agent::{AgentKind, RateLimits};
use crate::db::{self, Workspace};
use crate::{create_workspace_inner, err, AppState, CmdResult, NewWorkspaceArgs};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;
use crate::AppHandle;
use tauri::{Emitter, State};

pub const BRANCH_PREFIX: &str = "backlog/";
/// Skip pickup while either agent's 5-hour window is at least this full.
pub const LIMIT_SHARE: f64 = 85.0;
/// A started item is not called finished before this, so a workspace that has not begun its turn yet is not mistaken for idle.
const FINISH_GRACE_MS: i64 = 90_000;
const SEEDED_KEY: &str = "templates_seeded";

/// When Orbit started: counts as activity, so opening the app never starts backlog work at once.
static BOOT: LazyLock<i64> = LazyLock::new(db::now);

// ---------------------------------------------------------------- placeholders

enum Piece<'a> {
    Text(&'a str),
    Slot { name: &'a str, default: Option<&'a str> },
}

/// A slot starts right after `{{` with a name (letters, digits, `_`, `-`; not starting with a digit or `-`),
/// then `}}` or `:default}}`. Anything else (`{{ spaced }}`, `{{{`, code braces) stays literal text.
fn slot_at(body: &str, i: usize) -> Option<(usize, &str, Option<&str>)> {
    let rest = &body[i + 2..];
    let name_len = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(rest.len());
    let first = rest.chars().next()?;
    if name_len == 0 || !(first.is_ascii_alphabetic() || first == '_') {
        return None;
    }
    let name = &rest[..name_len];
    let after = &rest[name_len..];
    if after.starts_with("}}") {
        return Some((i + 2 + name_len + 2, name, None));
    }
    let tail = after.strip_prefix(':')?;
    let close = tail.find("}}")?;
    let default = &tail[..close];
    if default.contains('\n') {
        return None;
    }
    Some((i + 2 + name_len + 1 + close + 2, name, Some(default)))
}

fn parse(body: &str) -> Vec<Piece<'_>> {
    let b = body.as_bytes();
    let (mut out, mut last, mut i) = (Vec::new(), 0, 0);
    while i + 1 < b.len() {
        if b[i] == b'{' && b[i + 1] == b'{' {
            if let Some((end, name, default)) = slot_at(body, i) {
                if last < i {
                    out.push(Piece::Text(&body[last..i]));
                }
                out.push(Piece::Slot { name, default });
                i = end;
                last = end;
                continue;
            }
        }
        i += 1;
    }
    if last < body.len() {
        out.push(Piece::Text(&body[last..]));
    }
    out
}

/// The distinct blanks of a template in order of first appearance, each with its default (the first one
/// written, when a name is repeated).
pub fn placeholders(body: &str) -> Vec<(String, Option<String>)> {
    let mut out: Vec<(String, Option<String>)> = Vec::new();
    for piece in parse(body) {
        if let Piece::Slot { name, default } = piece {
            match out.iter_mut().find(|(n, _)| n == name) {
                Some(entry) => {
                    if entry.1.is_none() {
                        entry.1 = default.map(String::from);
                    }
                }
                None => out.push((name.to_string(), default.map(String::from))),
            }
        }
    }
    out
}

/// Replaces every blank. A value that is missing or blank falls back to the default, and a blank with
/// neither is an error naming it. A repeated name gets the same value everywhere.
pub fn fill(body: &str, values: &HashMap<String, String>) -> Result<String, String> {
    let defaults = placeholders(body);
    let mut out = String::with_capacity(body.len());
    for piece in parse(body) {
        match piece {
            Piece::Text(t) => out.push_str(t),
            Piece::Slot { name, default } => {
                let given = values.get(name).map(|v| v.trim()).filter(|v| !v.is_empty());
                let fallback = default.or_else(|| defaults.iter().find(|(n, _)| n == name).and_then(|(_, d)| d.as_deref()));
                match given.or(fallback) {
                    Some(v) => out.push_str(v),
                    None => return Err(format!("Missing a value for {name}")),
                }
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- types

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: String,
    pub name: String,
    pub body: String,
    pub agent: Option<String>,
    pub model: Option<String>,
    pub profile: Option<String>,
    pub run_as_goal: bool,
    pub goal_checks: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInput {
    pub id: Option<String>,
    pub name: String,
    pub body: String,
    pub agent: Option<String>,
    pub model: Option<String>,
    pub profile: Option<String>,
    #[serde(default)]
    pub run_as_goal: bool,
    #[serde(default)]
    pub goal_checks: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BacklogItem {
    pub id: String,
    pub repo_id: String,
    /// What gets sent: the filled-in text when the item came from a template.
    pub text: String,
    pub template_id: Option<String>,
    pub values: HashMap<String, String>,
    pub agent: Option<String>,
    pub model: Option<String>,
    pub run_as_goal: bool,
    pub priority: i64,
    /// queued | started | done | dropped
    pub status: String,
    pub workspace_id: Option<String>,
    pub created_at: i64,
    pub started_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklogInput {
    pub repo_id: String,
    pub text: Option<String>,
    pub template_id: Option<String>,
    #[serde(default)]
    pub values: HashMap<String, String>,
    pub agent: Option<String>,
    pub model: Option<String>,
    pub run_as_goal: Option<bool>,
}

/// What the database knows about how busy the fleet is.
#[derive(Debug, Clone, Copy, Default)]
pub struct Busy {
    pub running_other: usize,
    pub goals: usize,
    pub orchestrations: usize,
    pub backlog: usize,
}

fn starters() -> Vec<(&'static str, &'static str)> {
    vec![
        (
            "Fix a bug ({{what}})",
            "Fix this bug: {{what}}\n\nFind the root cause first, add a test that fails without the fix, then make the smallest change that fixes it.",
        ),
        (
            "Add tests for {{path}}",
            "Add tests for {{path}}. Cover the main behaviour and the edge cases, follow the existing test style, and do not change the code under test unless it has a bug (report it instead).",
        ),
        (
            "Refactor {{area}} without behaviour change",
            "Refactor {{area}} for clarity and less duplication without changing behaviour. Keep the public interface, run the existing tests before and after, and do not touch unrelated code.",
        ),
        (
            "Upgrade {{dependency}} to {{version:latest}}",
            "Upgrade {{dependency}} to {{version:latest}}. Read its changelog for breaking changes, update the code that needs it, and run the checks.",
        ),
    ]
}

/// Seeds the starter templates once (they are ordinary templates afterwards: editable and deletable) and
/// notes when Orbit started.
pub fn init(state: &AppState) {
    LazyLock::force(&BOOT);
    let seeded = state.db().setting(SEEDED_KEY).ok().flatten().is_some();
    if seeded {
        return;
    }
    let now = db::now();
    for (i, (name, body)) in starters().into_iter().enumerate() {
        let t = Template {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
            body: body.into(),
            agent: None,
            model: None,
            profile: None,
            run_as_goal: false,
            goal_checks: vec![],
            created_at: now + i as i64,
            updated_at: now + i as i64,
        };
        let _ = state.db().save_template(&t);
    }
    let _ = state.db().set_setting(SEEDED_KEY, "1");
}

// ---------------------------------------------------------------- decisions (pure)

/// Everything the pickup decision looks at.
#[derive(Debug, Clone, Default)]
pub struct Fleet {
    pub enabled: bool,
    pub queued: usize,
    /// Running workspaces that are not backlog work.
    pub running_other: usize,
    pub goals_running: usize,
    pub orchestrations_running: usize,
    pub backlog_running: usize,
    pub concurrency: usize,
    /// Latest user message or app start, ms.
    pub last_active: Option<i64>,
    pub now: i64,
    pub idle_minutes: u32,
    pub limited: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Start,
    Wait(&'static str),
}

pub fn decide(f: &Fleet) -> Decision {
    if !f.enabled {
        return Decision::Wait("auto-start is off");
    }
    if f.queued == 0 {
        return Decision::Wait("nothing queued");
    }
    if f.running_other > 0 {
        return Decision::Wait("a workspace is running");
    }
    if f.goals_running > 0 {
        return Decision::Wait("a goal is running");
    }
    if f.orchestrations_running > 0 {
        return Decision::Wait("an orchestration is running");
    }
    if f.backlog_running >= f.concurrency.max(1) {
        return Decision::Wait("backlog concurrency reached");
    }
    if f.limited {
        return Decision::Wait("an agent is near its usage limit");
    }
    let quiet_for = f.last_active.map_or(i64::MAX, |t| f.now.saturating_sub(t));
    if quiet_for < i64::from(f.idle_minutes) * 60_000 {
        return Decision::Wait("you were active recently");
    }
    Decision::Start
}

/// True when either agent is rejecting requests or its 5-hour window is at least `LIMIT_SHARE` full.
pub fn rate_limited(limits: &[RateLimits]) -> bool {
    limits.iter().any(|l| l.status.as_deref() == Some("rejected") || l.windows.iter().any(|w| w.kind == "fiveHour" && w.used_percent >= LIMIT_SHARE))
}

/// Queue order: priority, then oldest first.
pub fn sort_queue(items: &mut [BacklogItem]) {
    items.sort_by(|a, b| (a.priority, a.created_at, &a.id).cmp(&(b.priority, b.created_at, &b.id)));
}

/// The queued item to start next across repos: each repo's first item in queue order, the oldest of those.
pub fn next_item(items: &[BacklogItem]) -> Option<&BacklogItem> {
    let mut by_repo: HashMap<&str, &BacklogItem> = HashMap::new();
    for it in items.iter().filter(|i| i.status == "queued") {
        let better = by_repo.get(it.repo_id.as_str()).is_none_or(|cur| (it.priority, it.created_at, &it.id) < (cur.priority, cur.created_at, &cur.id));
        if better {
            by_repo.insert(&it.repo_id, it);
        }
    }
    by_repo.into_values().min_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)))
}

/// Priority for an item appended to the queue.
pub fn next_priority(items: &[BacklogItem]) -> i64 {
    items.iter().filter(|i| i.status == "queued").map(|i| i.priority).max().map_or(0, |p| p + 1)
}

/// A started item is done once its workspace is gone or stopped running, no goal is driving it, and it has had time to begin.
pub fn is_finished(workspace_status: Option<&str>, goal_running: bool, age_ms: i64) -> bool {
    match workspace_status {
        None => true,
        Some(s) => s != "running" && !goal_running && age_ms >= FINISH_GRACE_MS,
    }
}

fn title_from(text: &str) -> String {
    crate::git::short_title(text, 48)
}

// ---------------------------------------------------------------- runtime

fn changed(app: &AppHandle) {
    let _ = app.emit("backlog-changed", ());
}

/// Starts one queued item: a workspace on a `backlog/` branch with the text sent (or started as a goal).
pub async fn start_item(app: &AppHandle, state: &AppState, id: &str) -> Result<Workspace, String> {
    let claimed = state.db().claim_backlog(id, db::now()).map_err(err)?;
    if !claimed {
        return Err("Only a queued item can be started".into());
    }
    changed(app);
    let result = launch(app, state, id).await;
    if let Err((_, false)) = &result {
        // Without a workspace the item goes back in the queue; with one it stays started (the work is there to see).
        let _ = state.db().unclaim_backlog(id);
    }
    changed(app);
    result.map_err(|(e, _)| e)
}

/// The error carries whether a workspace was already linked to the item.
async fn launch(app: &AppHandle, state: &AppState, id: &str) -> Result<Workspace, (String, bool)> {
    let item = state.db().backlog_item(id).map_err(|e| (err(e), false))?;
    let template = item.template_id.as_deref().and_then(|t| state.db().template(t).ok());
    let settings = state.settings();
    let agent = item.agent.clone().or_else(|| template.as_ref().and_then(|t| t.agent.clone())).unwrap_or_else(|| settings.default_agent.clone());
    let model = item.model.clone().or_else(|| template.as_ref().and_then(|t| t.model.clone())).or_else(|| {
        let m = if agent == "codex" { &settings.default_model_codex } else { &settings.default_model_claude };
        (!m.is_empty()).then(|| m.clone())
    });
    let ws = create_workspace_inner(
        app,
        state,
        NewWorkspaceArgs {
            repo_id: item.repo_id.clone(),
            name: title_from(&item.text),
            agent,
            model,
            issue_number: None,
            profile: template.as_ref().and_then(|t| t.profile.clone()),
            routine_id: None,
            branch_prefix: Some(BRANCH_PREFIX.into()),
            start_ref: None,
            attempt_group: None,
            branch_suffix: None,
            branch: None,
            existing_branch: false,
            effort: None,
        },
    )
    .await
    .map_err(|e| (e, false))?;
    state.db().link_backlog_workspace(id, &ws.id).map_err(|e| (err(e), true))?;
    if item.run_as_goal {
        let checks = template.map(|t| t.goal_checks).unwrap_or_default();
        crate::goals::start_inner(app, state, ws.id.clone(), item.text.clone(), checks, None, None, None, false).map_err(|e| (e, true))?;
    } else {
        crate::send(app, state, &ws.id, item.text.clone(), None, item.text.clone()).map_err(|e| (err(e), true))?;
    }
    Ok(ws)
}

/// Marks started items whose workspace is finished; called from the routines tick.
fn finish_started(app: &AppHandle, state: &AppState) {
    let started = state.db().backlog_started().unwrap_or_default();
    let now = db::now();
    let mut any = false;
    for item in started {
        let Some(ws_id) = item.workspace_id.as_deref() else { continue };
        let status = state.db().workspace(ws_id).ok().map(|w| w.status);
        let goal_running = status.is_some() && crate::goals::active(state, ws_id);
        let age = now - item.started_at.unwrap_or(now);
        if is_finished(status.as_deref(), goal_running, age) {
            let _ = state.db().set_backlog_status(&item.id, "done");
            any = true;
        }
    }
    if any {
        changed(app);
    }
}

/// One pickup round (called from the routines tick): settle finished items, then start the top item when
/// the fleet is idle.
pub async fn pickup(app: &AppHandle, state: &AppState) {
    finish_started(app, state);
    let settings = state.settings();
    if !settings.backlog_auto_start || crate::tasks::holding(state) {
        return;
    }
    let mut queued = state.db().backlog_queued().unwrap_or_default();
    // Untrusted projects' items wait in the queue (the Backlog says why) instead of failing every round.
    let repos = state.db().repos().unwrap_or_default();
    queued.retain(|i| repos.iter().any(|r| r.id == i.repo_id && r.trusted));
    let limited = rate_limited(&crate::relock(&state.rate_limits).snapshots());
    let busy = state.db().fleet_busy().unwrap_or_default();
    let mut fleet = Fleet {
        enabled: true,
        queued: queued.len(),
        running_other: busy.running_other,
        goals_running: busy.goals,
        orchestrations_running: busy.orchestrations,
        backlog_running: busy.backlog,
        concurrency: settings.backlog_concurrency as usize,
        last_active: Some(*BOOT),
        now: db::now(),
        idle_minutes: settings.backlog_idle_minutes,
        limited,
    };
    // The activity query scans events, so it only runs when everything cheaper already says go.
    if decide(&Fleet { idle_minutes: 0, last_active: None, ..fleet.clone() }) != Decision::Start {
        return;
    }
    let last_message = state.db().last_user_message().ok().flatten();
    fleet.last_active = Some(last_message.map_or(*BOOT, |t| t.max(*BOOT)));
    if decide(&fleet) != Decision::Start {
        return;
    }
    let Some(item) = next_item(&queued) else { return };
    if let Err(e) = start_item(app, state, &item.id).await {
        eprintln!("backlog item {} failed to start: {e}", item.id);
    }
}

// ---------------------------------------------------------------- commands

fn valid_agent(agent: &Option<String>) -> CmdResult<()> {
    match agent.as_deref().filter(|a| !a.is_empty()) {
        Some(a) if AgentKind::parse(a).is_none() => Err(format!("unknown agent {a}")),
        _ => Ok(()),
    }
}

fn blank_to_none(s: Option<String>) -> Option<String> {
    s.filter(|v| !v.trim().is_empty())
}

#[tauri::command]
pub fn template_list(state: State<AppState>) -> CmdResult<Vec<Template>> {
    state.db().templates().map_err(err)
}

#[tauri::command]
pub fn template_save(state: State<AppState>, input: TemplateInput) -> CmdResult<Template> {
    let name = input.name.trim().to_string();
    let body = input.body.trim().to_string();
    if name.is_empty() || name.len() > 160 {
        return Err("A template needs a name (up to 160 characters)".into());
    }
    if body.is_empty() || body.len() > 12_000 {
        return Err("A template needs a body (up to 12000 characters)".into());
    }
    if input.goal_checks.len() > 20 {
        return Err("At most 20 acceptance checks".into());
    }
    valid_agent(&input.agent)?;
    let now = db::now();
    let existing = input.id.as_deref().and_then(|id| state.db().template(id).ok());
    let t = Template {
        id: existing.as_ref().map_or_else(|| uuid::Uuid::new_v4().to_string(), |e| e.id.clone()),
        name,
        body,
        agent: blank_to_none(input.agent),
        model: blank_to_none(input.model),
        profile: blank_to_none(input.profile),
        run_as_goal: input.run_as_goal,
        goal_checks: input.goal_checks.into_iter().map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect(),
        created_at: existing.map_or(now, |e| e.created_at),
        updated_at: now,
    };
    state.db().save_template(&t).map_err(err)?;
    Ok(t)
}

#[tauri::command]
pub fn template_delete(state: State<AppState>, id: String) -> CmdResult<()> {
    state.db().delete_template(&id).map_err(err)
}

#[tauri::command]
pub fn backlog_list(state: State<AppState>, repo_id: Option<String>) -> CmdResult<Vec<BacklogItem>> {
    state.db().backlog(repo_id.as_deref()).map_err(err)
}

#[tauri::command]
pub fn backlog_add(app: AppHandle, state: State<AppState>, input: BacklogInput) -> CmdResult<BacklogItem> {
    valid_agent(&input.agent)?;
    state.db().repo(&input.repo_id).map_err(err)?;
    let template = match input.template_id.as_deref().filter(|t| !t.is_empty()) {
        Some(id) => Some(state.db().template(id).map_err(err)?),
        None => None,
    };
    let text = match &template {
        Some(t) => fill(&t.body, &input.values)?,
        None => input.text.clone().unwrap_or_default(),
    };
    let text = text.trim().to_string();
    if text.is_empty() || text.len() > 12_000 {
        return Err("A backlog item needs some text (up to 12000 characters)".into());
    }
    crate::toolbox::refuse_command(&text).map_err(err)?;
    let existing = state.db().backlog(Some(&input.repo_id)).map_err(err)?;
    let item = BacklogItem {
        id: uuid::Uuid::new_v4().to_string(),
        repo_id: input.repo_id,
        text,
        template_id: template.as_ref().map(|t| t.id.clone()),
        values: input.values,
        agent: blank_to_none(input.agent).or_else(|| template.as_ref().and_then(|t| t.agent.clone())),
        model: blank_to_none(input.model).or_else(|| template.as_ref().and_then(|t| t.model.clone())),
        run_as_goal: input.run_as_goal.unwrap_or_else(|| template.as_ref().is_some_and(|t| t.run_as_goal)),
        priority: next_priority(&existing),
        status: "queued".into(),
        workspace_id: None,
        created_at: db::now(),
        started_at: None,
    };
    state.db().insert_backlog(&item).map_err(err)?;
    changed(&app);
    Ok(item)
}

#[tauri::command]
pub fn backlog_edit(app: AppHandle, state: State<AppState>, id: String, text: String, agent: Option<String>, model: Option<String>, run_as_goal: bool) -> CmdResult<BacklogItem> {
    valid_agent(&agent)?;
    let text = text.trim().to_string();
    if text.is_empty() || text.len() > 12_000 {
        return Err("A backlog item needs some text (up to 12000 characters)".into());
    }
    crate::toolbox::refuse_command(&text).map_err(err)?;
    let item = state.db().backlog_item(&id).map_err(err)?;
    if item.status != "queued" {
        return Err("Only a queued item can be edited".into());
    }
    state.db().edit_backlog(&id, &text, blank_to_none(agent).as_deref(), blank_to_none(model).as_deref(), run_as_goal).map_err(err)?;
    changed(&app);
    state.db().backlog_item(&id).map_err(err)
}

/// Puts the given queued items in this order (queued ids not listed keep their relative order after them).
#[tauri::command]
pub fn backlog_reorder(app: AppHandle, state: State<AppState>, repo_id: String, ids: Vec<String>) -> CmdResult<Vec<BacklogItem>> {
    let mut items = state.db().backlog(Some(&repo_id)).map_err(err)?;
    items.retain(|i| i.status == "queued");
    sort_queue(&mut items);
    let mut order: Vec<String> = Vec::new();
    for id in ids {
        if items.iter().any(|i| i.id == id) && !order.contains(&id) {
            order.push(id);
        }
    }
    for it in &items {
        if !order.contains(&it.id) {
            order.push(it.id.clone());
        }
    }
    for (p, id) in order.iter().enumerate() {
        state.db().set_backlog_priority(id, p as i64).map_err(err)?;
    }
    changed(&app);
    state.db().backlog(Some(&repo_id)).map_err(err)
}

#[tauri::command]
pub fn backlog_drop(app: AppHandle, state: State<AppState>, id: String) -> CmdResult<()> {
    let item = state.db().backlog_item(&id).map_err(err)?;
    if item.status != "queued" {
        return Err("Only a queued item can be dropped".into());
    }
    state.db().set_backlog_status(&id, "dropped").map_err(err)?;
    changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn backlog_start_now(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<Workspace> {
    start_item(&app, &state, &id).await
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::LimitWindow;
    use crate::db::{Db, Repo};

    fn vals(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn placeholders_in_order_with_defaults() {
        let p = placeholders("Upgrade {{dependency}} to {{version:latest}} and {{dependency}} again");
        assert_eq!(p, vec![("dependency".to_string(), None), ("version".to_string(), Some("latest".to_string()))]);
        assert!(placeholders("no blanks here").is_empty());
    }

    #[test]
    fn repeated_name_keeps_first_default() {
        let p = placeholders("{{a}} {{a:one}} {{a:two}}");
        assert_eq!(p, vec![("a".to_string(), Some("one".to_string()))]);
        assert_eq!(fill("{{a}} {{a:one}}", &HashMap::new()).unwrap(), "one one");
    }

    #[test]
    fn fill_uses_values_then_defaults() {
        let body = "Upgrade {{dependency}} to {{version:latest}}";
        assert_eq!(fill(body, &vals(&[("dependency", "react"), ("version", "19")])).unwrap(), "Upgrade react to 19");
        assert_eq!(fill(body, &vals(&[("dependency", "react")])).unwrap(), "Upgrade react to latest");
        // A blank value counts as missing.
        assert_eq!(fill(body, &vals(&[("dependency", "react"), ("version", "  ")])).unwrap(), "Upgrade react to latest");
    }

    #[test]
    fn fill_names_the_missing_value() {
        let e = fill("Fix {{what}} in {{where}}", &vals(&[("what", "x")])).unwrap_err();
        assert!(e.contains("where"), "{e}");
    }

    #[test]
    fn repeated_names_get_one_value() {
        assert_eq!(fill("{{w}}, {{w}}!", &vals(&[("w", "hi")])).unwrap(), "hi, hi!");
    }

    #[test]
    fn code_braces_are_left_alone() {
        let body = "fn f() { if x { y } }\nlet s = `${a}`;\n{{ spaced }} {{{what}}} {{1x}} {{what}}";
        let out = fill(body, &vals(&[("what", "Z")])).unwrap();
        assert_eq!(out, "fn f() { if x { y } }\nlet s = `${a}`;\n{{ spaced }} {Z} {{1x}} Z");
        assert_eq!(placeholders(body).len(), 1);
        // Unterminated and multi-line defaults are literal.
        assert!(placeholders("{{a:b").is_empty());
        assert!(placeholders("{{a:b\nc}}").is_empty());
        assert_eq!(fill("{{a:b}c}} {{", &HashMap::new()).unwrap(), "b}c {{");
    }

    #[test]
    fn non_ascii_text_survives() {
        assert_eq!(fill("caf\u{e9} {{x}} \u{2014} ok", &vals(&[("x", "\u{4e16}")])).unwrap(), "caf\u{e9} \u{4e16} \u{2014} ok");
    }

    fn fleet() -> Fleet {
        Fleet { enabled: true, queued: 2, concurrency: 1, last_active: Some(0), now: 60 * 60_000, idle_minutes: 20, ..Default::default() }
    }

    #[test]
    fn idle_decision_starts_when_everything_is_quiet() {
        assert_eq!(decide(&fleet()), Decision::Start);
        // Never active at all counts as idle.
        assert_eq!(decide(&Fleet { last_active: None, ..fleet() }), Decision::Start);
    }

    #[test]
    fn idle_decision_each_condition_blocks() {
        let blocked = |f: Fleet| matches!(decide(&f), Decision::Wait(_));
        assert!(blocked(Fleet { enabled: false, ..fleet() }));
        assert!(blocked(Fleet { queued: 0, ..fleet() }));
        assert!(blocked(Fleet { running_other: 1, ..fleet() }));
        assert!(blocked(Fleet { goals_running: 1, ..fleet() }));
        assert!(blocked(Fleet { orchestrations_running: 1, ..fleet() }));
        assert!(blocked(Fleet { backlog_running: 1, ..fleet() }));
        assert!(blocked(Fleet { limited: true, ..fleet() }));
        // Active 19 minutes ago blocks, 20 does not.
        assert!(blocked(Fleet { last_active: Some(60 * 60_000 - 19 * 60_000), ..fleet() }));
        assert_eq!(decide(&Fleet { last_active: Some(60 * 60_000 - 20 * 60_000), ..fleet() }), Decision::Start);
    }

    #[test]
    fn backlog_concurrency_allows_more_than_one() {
        assert_eq!(decide(&Fleet { backlog_running: 1, concurrency: 2, ..fleet() }), Decision::Start);
        assert!(matches!(decide(&Fleet { backlog_running: 2, concurrency: 2, ..fleet() }), Decision::Wait(_)));
    }

    #[test]
    fn limit_check_reads_the_five_hour_window() {
        let l = |kind: &str, used: f64, status: Option<&str>| RateLimits {
            agent: AgentKind::Claude,
            windows: vec![LimitWindow { kind: kind.into(), used_percent: used, resets_at: None }],
            status: status.map(String::from),
        };
        assert!(!rate_limited(&[]));
        assert!(!rate_limited(&[l("fiveHour", 84.9, None)]));
        assert!(rate_limited(&[l("fiveHour", 85.0, None)]));
        assert!(!rate_limited(&[l("weekly", 99.0, None)]));
        assert!(rate_limited(&[l("fiveHour", 1.0, Some("rejected"))]));
    }

    fn item(id: &str, repo: &str, priority: i64, created: i64, status: &str) -> BacklogItem {
        BacklogItem {
            id: id.into(),
            repo_id: repo.into(),
            text: id.into(),
            template_id: None,
            values: HashMap::new(),
            agent: None,
            model: None,
            run_as_goal: false,
            priority,
            status: status.into(),
            workspace_id: None,
            created_at: created,
            started_at: None,
        }
    }

    #[test]
    fn queue_order_is_priority_then_age() {
        let mut v = vec![item("c", "r", 1, 1, "queued"), item("b", "r", 0, 5, "queued"), item("a", "r", 0, 2, "queued")];
        sort_queue(&mut v);
        assert_eq!(v.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
    }

    #[test]
    fn next_item_is_the_top_queued_one_oldest_repo_first() {
        let v = vec![
            item("r1-late", "r1", 1, 10, "queued"),
            item("r1-top", "r1", 0, 30, "queued"),
            item("r2-top", "r2", 0, 20, "queued"),
            item("r2-done", "r2", 0, 1, "done"),
            item("r2-dropped", "r2", 0, 1, "dropped"),
        ];
        assert_eq!(next_item(&v).unwrap().id, "r2-top");
        assert!(next_item(&[item("x", "r", 0, 1, "started")]).is_none());
        assert!(next_item(&[]).is_none());
    }

    #[test]
    fn appended_items_go_last() {
        assert_eq!(next_priority(&[]), 0);
        let v = vec![item("a", "r", 3, 1, "queued"), item("b", "r", 9, 1, "done")];
        assert_eq!(next_priority(&v), 4);
    }

    #[test]
    fn finished_detection() {
        assert!(is_finished(None, false, 0));
        assert!(!is_finished(Some("running"), false, 10 * 60_000));
        assert!(!is_finished(Some("idle"), false, 1_000));
        assert!(!is_finished(Some("idle"), true, 10 * 60_000));
        assert!(is_finished(Some("idle"), false, 10 * 60_000));
    }

    #[test]
    fn titles_are_one_short_line() {
        assert_eq!(title_from("  Fix\n the thing "), "Fix");
        assert_eq!(title_from(&"x".repeat(80)).chars().count(), 48);
        assert_eq!(title_from("Add one short sentence about the tests at the end of README.md so people know"), "Add one short sentence about the tests at the…");
    }

    #[test]
    fn starters_parse_and_fill() {
        for (name, body) in starters() {
            assert!(!placeholders(name).is_empty(), "{name}");
            let v: HashMap<String, String> = placeholders(body).into_iter().map(|(n, _)| (n, "X".into())).collect();
            assert!(fill(body, &v).is_ok());
        }
    }

    // ---- database round trips

    fn db_with_repo() -> Db {
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "r".into(), path: "/r".into(), base_branch: "main".into(), trusted: true }).unwrap();
        db
    }

    #[test]
    fn template_round_trip() {
        let db = Db::memory();
        let mut t = Template {
            id: "t".into(),
            name: "Fix {{what}}".into(),
            body: "Fix {{what}}".into(),
            agent: Some("codex".into()),
            model: None,
            profile: Some("builder".into()),
            run_as_goal: true,
            goal_checks: vec!["cargo test".into()],
            created_at: 1,
            updated_at: 1,
        };
        db.save_template(&t).unwrap();
        assert_eq!(db.template("t").unwrap(), t);
        t.body = "Changed".into();
        t.updated_at = 2;
        db.save_template(&t).unwrap();
        assert_eq!(db.templates().unwrap(), vec![t.clone()]);
        db.delete_template("t").unwrap();
        assert!(db.templates().unwrap().is_empty());
        assert!(db.template("t").is_err());
    }

    #[test]
    fn backlog_round_trip_and_lifecycle() {
        let db = db_with_repo();
        let mut a = item("a", "r", 0, 1, "queued");
        a.values = vals(&[("what", "x")]);
        a.template_id = Some("t".into());
        a.run_as_goal = true;
        db.insert_backlog(&a).unwrap();
        db.insert_backlog(&item("b", "r", 1, 2, "queued")).unwrap();
        assert_eq!(db.backlog_item("a").unwrap(), a);
        assert_eq!(db.backlog(Some("r")).unwrap().len(), 2);
        assert!(db.backlog(Some("other")).unwrap().is_empty());

        db.set_backlog_priority("b", -1).unwrap();
        assert_eq!(db.backlog_queued().unwrap().iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);

        db.edit_backlog("a", "new text", Some("codex"), None, false).unwrap();
        let edited = db.backlog_item("a").unwrap();
        assert_eq!((edited.text.as_str(), edited.agent.as_deref(), edited.run_as_goal), ("new text", Some("codex"), false));

        assert!(db.claim_backlog("a", 100).unwrap());
        assert!(!db.claim_backlog("a", 200).unwrap());
        db.link_backlog_workspace("a", "w").unwrap();
        let started = db.backlog_item("a").unwrap();
        assert_eq!((started.status.as_str(), started.workspace_id.as_deref(), started.started_at), ("started", Some("w"), Some(100)));
        assert_eq!(db.backlog_started().unwrap().len(), 1);
        assert_eq!(db.backlog_queued().unwrap().len(), 1);

        db.set_backlog_status("a", "done").unwrap();
        assert!(db.backlog_started().unwrap().is_empty());
        db.set_backlog_status("b", "dropped").unwrap();
        assert!(db.backlog_queued().unwrap().is_empty());

        db.insert_backlog(&item("c", "r", 0, 3, "queued")).unwrap();
        assert!(db.claim_backlog("c", 5).unwrap());
        db.unclaim_backlog("c").unwrap();
        let back = db.backlog_item("c").unwrap();
        assert_eq!((back.status.as_str(), back.started_at), ("queued", None));
    }

    fn workspace(id: &str, status: &str, routine: Option<&str>) -> Workspace {
        Workspace { id: id.into(), repo_id: "r".into(), name: id.into(), branch: id.into(), path: format!("/{id}"), agent: "claude".into(), status: status.into(), routine_id: routine.map(String::from), ..Default::default() }
    }

    #[test]
    fn fleet_busy_ignores_backlog_workspaces() {
        let db = db_with_repo();
        for (id, status) in [("own", "running"), ("other", "running"), ("idle", "idle")] {
            db.insert_workspace(&workspace(id, status, None)).unwrap();
        }
        let mut started = item("a", "r", 0, 1, "started");
        started.workspace_id = Some("own".into());
        db.insert_backlog(&started).unwrap();
        let busy = db.fleet_busy().unwrap();
        assert_eq!((busy.running_other, busy.backlog, busy.goals, busy.orchestrations), (1, 1, 0, 0));
    }

    #[test]
    fn last_user_message_skips_backlog_and_routine_workspaces() {
        let db = db_with_repo();
        db.insert_workspace(&workspace("mine", "idle", None)).unwrap();
        db.insert_workspace(&workspace("bl", "idle", None)).unwrap();
        db.insert_workspace(&workspace("rt", "idle", Some("routine"))).unwrap();
        let mut b = item("a", "r", 0, 1, "started");
        b.workspace_id = Some("bl".into());
        db.insert_backlog(&b).unwrap();
        assert_eq!(db.last_user_message().unwrap(), None);
        let msg = |t: &str| crate::agent::AgentEvent::UserMessage { text: t.into(), skill: None, images: vec![], files: vec![], origin: None };
        db.append_event("bl", &msg("backlog")).unwrap();
        db.append_event("rt", &msg("routine")).unwrap();
        assert_eq!(db.last_user_message().unwrap(), None);
        db.append_event("mine", &msg("hi")).unwrap();
        assert!(db.last_user_message().unwrap().is_some());
    }
}
