//! Linear as an issue source (PLANNING: intake). Personal API key, GraphQL over HTTPS. The list feeds the
//! Issues view, `start_linear_issue` creates a workspace named after the issue, and the report-back
//! hooks comment on the issue when the PR opens and optionally complete it when the PR merges.
//! Parsing, branch naming, filters and state selection are pure and tested from recorded JSON.

use crate::agent::AgentKind;
use crate::db::{Repo, Workspace};
use crate::{emit_workspace, err, AppState, CmdResult, NewWorkspaceArgs};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use crate::AppHandle;
use tauri::State;

const ENDPOINT: &str = "https://api.linear.app/graphql";

/// `ORBIT_TEST_LINEAR_URL` (set only by the e2e harness) points the GraphQL calls at a local fake.
fn endpoint() -> String {
    std::env::var("ORBIT_TEST_LINEAR_URL").ok().filter(|_| cfg!(debug_assertions)).filter(|u| !u.trim().is_empty()).unwrap_or_else(|| ENDPOINT.to_string())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinearIssue {
    pub id: String,
    pub identifier: String,
    pub title: String,
    pub description: String,
    pub state: String,
    /// triage | backlog | unstarted | started | completed | canceled
    pub state_type: String,
    pub priority: u8,
    pub priority_label: String,
    pub labels: Vec<String>,
    pub url: String,
    pub updated_at: String,
    pub team_key: String,
    pub project: Option<String>,
    /// The Orbit repo the Settings mapping points this issue's team/project at.
    pub repo_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Viewer {
    pub id: String,
    pub name: String,
    pub email: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    pub id: String,
    pub key: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowState {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub position: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ListFilter {
    /// Only issues assigned to the key's owner.
    pub mine: bool,
    /// None = the Settings default team; Some("") = every team.
    pub team: Option<String>,
    pub query: Option<String>,
}

// ---------------------------------------------------------------- pure

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}

/// The `errors` of a GraphQL reply as one message, or the `data` object.
pub fn data_of(reply: &Value) -> Result<&Value, String> {
    if let Some(first) = reply["errors"].as_array().and_then(|e| e.first()) {
        return Err(first["message"].as_str().unwrap_or("Linear returned an error").to_string());
    }
    if reply["data"].is_object() {
        Ok(&reply["data"])
    } else {
        Err("Linear returned no data".into())
    }
}

pub fn parse_viewer(data: &Value) -> Result<Viewer, String> {
    let v = &data["viewer"];
    let id = s(v, "id");
    if id.is_empty() {
        return Err("Linear did not say who this key belongs to".into());
    }
    Ok(Viewer { id, name: s(v, "name"), email: s(v, "email") })
}

pub fn parse_teams(data: &Value) -> Vec<Team> {
    data["teams"]["nodes"]
        .as_array()
        .map(|a| a.iter().map(|t| Team { id: s(t, "id"), key: s(t, "key"), name: s(t, "name") }).filter(|t| !t.key.is_empty()).collect())
        .unwrap_or_default()
}

fn parse_issue_node(n: &Value) -> Option<LinearIssue> {
    let identifier = s(n, "identifier");
    if identifier.is_empty() {
        return None;
    }
    Some(LinearIssue {
        id: s(n, "id"),
        identifier,
        title: s(n, "title"),
        description: s(n, "description"),
        state: s(&n["state"], "name"),
        state_type: s(&n["state"], "type"),
        priority: n["priority"].as_u64().unwrap_or(0).min(4) as u8,
        priority_label: s(n, "priorityLabel"),
        labels: n["labels"]["nodes"].as_array().map(|a| a.iter().map(|l| s(l, "name")).filter(|l| !l.is_empty()).collect()).unwrap_or_default(),
        url: s(n, "url"),
        updated_at: s(n, "updatedAt"),
        team_key: s(&n["team"], "key"),
        project: n["project"]["name"].as_str().filter(|p| !p.is_empty()).map(String::from),
        repo_id: None,
    })
}

pub fn parse_issues(data: &Value) -> Vec<LinearIssue> {
    data["issues"]["nodes"].as_array().map(|a| a.iter().filter_map(parse_issue_node).collect()).unwrap_or_default()
}

pub fn parse_issue(data: &Value) -> Result<LinearIssue, String> {
    parse_issue_node(&data["issue"]).ok_or_else(|| "That Linear issue was not found".to_string())
}

pub fn parse_states(data: &Value) -> Vec<WorkflowState> {
    data["workflowStates"]["nodes"]
        .as_array()
        .map(|a| a.iter().map(|n| WorkflowState { id: s(n, "id"), name: s(n, "name"), kind: s(n, "type"), position: n["position"].as_f64().unwrap_or(0.0) }).filter(|w| !w.id.is_empty()).collect())
        .unwrap_or_default()
}

/// The team's "done" state: a `completed`-type state, preferring one named Done, else the earliest.
pub fn pick_done_state(states: &[WorkflowState]) -> Option<&WorkflowState> {
    let done = || states.iter().filter(|w| w.kind == "completed");
    done().find(|w| w.name.eq_ignore_ascii_case("done")).or_else(|| done().min_by(|a, b| a.position.total_cmp(&b.position)))
}

/// `eng-123-fix-the-login-test`: the identifier first so the branch is recognisable.
pub fn branch_name(identifier: &str, title: &str) -> String {
    let id: String = identifier.to_ascii_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    format!("{id}-{}", crate::git::slugify(title))
}

/// `ENG-123` -> (`ENG`, 123).
pub fn parse_identifier(q: &str) -> Option<(String, u64)> {
    let (team, n) = q.trim().split_once('-')?;
    if team.is_empty() || !team.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    Some((team.to_ascii_uppercase(), n.parse().ok()?))
}

/// The GraphQL `IssueFilter`: open issues, optionally mine / one team / matching a search.
pub fn issue_filter(mine: bool, team: &str, query: &str) -> Value {
    let mut f = serde_json::Map::new();
    f.insert("state".into(), json!({ "type": { "nin": ["completed", "canceled"] } }));
    if mine {
        f.insert("assignee".into(), json!({ "isMe": { "eq": true } }));
    }
    let query = query.trim();
    if let Some((key, number)) = parse_identifier(query) {
        f.insert("team".into(), json!({ "key": { "eqIgnoreCase": key } }));
        f.insert("number".into(), json!({ "eq": number }));
    } else {
        if !team.trim().is_empty() {
            f.insert("team".into(), json!({ "key": { "eqIgnoreCase": team.trim() } }));
        }
        if !query.is_empty() {
            f.insert("title".into(), json!({ "containsIgnoreCase": query }));
        }
    }
    Value::Object(f)
}

/// The Orbit repo for an issue: the mapping is keyed by lowercase team key or project name (project wins).
/// Values are repo ids or names.
pub fn repo_for(team_key: &str, project: Option<&str>, map: &BTreeMap<String, String>, repos: &[Repo]) -> Option<String> {
    let find = |target: &str| repos.iter().find(|r| r.id == target || r.name.eq_ignore_ascii_case(target)).map(|r| r.id.clone());
    project.and_then(|p| map.get(&p.to_lowercase())).and_then(|t| find(t)).or_else(|| map.get(&team_key.to_lowercase()).and_then(|t| find(t)))
}

/// The first message of a workspace started from a Linear issue.
pub fn first_message(i: &LinearIssue, plan_only: bool) -> String {
    let head = if plan_only {
        format!("Plan Linear issue {}: {}. Explore the relevant code and write an implementation plan. Don't change anything.", i.identifier, i.title)
    } else {
        format!("Work on Linear issue {}: {}.", i.identifier, i.title)
    };
    let desc = if i.description.trim().is_empty() { "(no description)".to_string() } else { i.description.trim().to_string() };
    format!("{head}\n{}\n\n{desc}", i.url)
}

/// One line for the agent's system prompt.
pub fn context_line(identifier: &str, url: &str) -> String {
    format!("- Linear issue {identifier}: {url}. Mention it in the PR description.\n")
}

/// What to do for a workspace's PR, given what was already reported.
#[derive(Debug, PartialEq, Eq, Default)]
pub struct ReportPlan {
    pub comment: bool,
    pub complete: bool,
}

pub fn report_plan(report_back: bool, auto_complete: bool, pr_state: &str, commented: bool, completed: bool) -> ReportPlan {
    let live = pr_state == "OPEN" || pr_state == "MERGED";
    ReportPlan {
        comment: report_back && live && !commented,
        complete: auto_complete && pr_state == "MERGED" && !completed,
    }
}

pub fn comment_body(pr_url: &str, merged: bool) -> String {
    if merged {
        format!("Orbit: the pull request was merged: {pr_url}")
    } else {
        format!("Orbit opened a pull request for this issue: {pr_url}")
    }
}

// ---------------------------------------------------------------- http

fn explain(status: u16, message: String) -> String {
    if status == 401 || message.contains("not authenticated") {
        "Linear rejected the API key. Paste a new one in Settings > Integrations.".into()
    } else {
        message
    }
}

async fn graphql(token: &str, query: &str, variables: Value) -> Result<Value, String> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().map_err(err)?;
    let reply = client
        .post(endpoint())
        // Personal API keys go in the header as they are, without a Bearer prefix.
        .header("Authorization", token)
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(|e| format!("Could not reach Linear: {e}"))?;
    let status = reply.status();
    let body: Value = reply.json().await.map_err(|_| format!("Linear answered {status} with something unexpected"))?;
    data_of(&body).cloned().map_err(|m| explain(status.as_u16(), m))
}

const ISSUE_FIELDS: &str = "id identifier title description url priority priorityLabel updatedAt state { name type } team { id key name } project { name } labels { nodes { name } }";

pub async fn viewer(token: &str) -> Result<(Viewer, Vec<Team>), String> {
    let data = graphql(token, "query { viewer { id name email } teams(first: 100) { nodes { id key name } } }", json!({})).await?;
    Ok((parse_viewer(&data)?, parse_teams(&data)))
}

pub async fn list(token: &str, f: &ListFilter, default_team: &str) -> Result<Vec<LinearIssue>, String> {
    let team = f.team.clone().unwrap_or_else(|| default_team.to_string());
    let filter = issue_filter(f.mine, &team, f.query.as_deref().unwrap_or(""));
    let q = format!("query($filter: IssueFilter) {{ issues(filter: $filter, first: 100, orderBy: updatedAt) {{ nodes {{ {ISSUE_FIELDS} }} }} }}");
    Ok(parse_issues(&graphql(token, &q, json!({ "filter": filter })).await?))
}

pub async fn get(token: &str, identifier: &str) -> Result<LinearIssue, String> {
    let q = format!("query($id: String!) {{ issue(id: $id) {{ {ISSUE_FIELDS} }} }}");
    parse_issue(&graphql(token, &q, json!({ "id": identifier })).await?)
}

pub async fn comment(token: &str, identifier: &str, body: &str) -> Result<(), String> {
    let issue = get(token, identifier).await?;
    let data = graphql(
        token,
        "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }",
        json!({ "input": { "issueId": issue.id, "body": body } }),
    )
    .await?;
    if data["commentCreate"]["success"].as_bool() == Some(true) { Ok(()) } else { Err("Linear did not accept the comment".into()) }
}

pub async fn complete(token: &str, identifier: &str) -> Result<String, String> {
    let q = "query($id: String!) { issue(id: $id) { id team { id } } }";
    let found = graphql(token, q, json!({ "id": identifier })).await?;
    let (id, team) = (s(&found["issue"], "id"), s(&found["issue"]["team"], "id"));
    if id.is_empty() || team.is_empty() {
        return Err("That Linear issue was not found".into());
    }
    let states = graphql(
        token,
        "query($team: ID!) { workflowStates(filter: { team: { id: { eq: $team } } }) { nodes { id name type position } } }",
        json!({ "team": team }),
    )
    .await?;
    let states = parse_states(&states);
    let done = pick_done_state(&states).ok_or("The team has no completed workflow state")?;
    let data = graphql(
        token,
        "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }",
        json!({ "id": id, "input": { "stateId": done.id } }),
    )
    .await?;
    if data["issueUpdate"]["success"].as_bool() == Some(true) { Ok(done.name.clone()) } else { Err("Linear did not accept the update".into()) }
}

// ---------------------------------------------------------------- commands

fn token(state: &AppState) -> Result<String, String> {
    crate::integrations::get(state, crate::integrations::LINEAR_KEY).ok_or_else(|| "Add a Linear API key in Settings > Integrations".to_string())
}

#[tauri::command]
pub async fn linear_teams(state: State<'_, AppState>) -> CmdResult<Vec<Team>> {
    let token = token(&state)?;
    viewer(&token).await.map(|(_, teams)| teams)
}

#[tauri::command]
pub async fn linear_list_issues(state: State<'_, AppState>, filter: ListFilter) -> CmdResult<Vec<LinearIssue>> {
    let token = token(&state)?;
    let settings = state.settings();
    let mut issues = list(&token, &filter, &settings.linear_default_team).await?;
    let repos = state.db().repos().map_err(err)?;
    for i in &mut issues {
        i.repo_id = repo_for(&i.team_key, i.project.as_deref(), &settings.linear_repo_map, &repos);
    }
    Ok(issues)
}

/// Creates a workspace on `<identifier>-<slug>` and sends the issue as the first message.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri command: one parameter per UI field
pub async fn start_linear_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: String,
    identifier: String,
    profile: Option<String>,
    agent: String,
    model: Option<String>,
) -> CmdResult<Workspace> {
    AgentKind::parse(&agent).ok_or("unknown agent")?;
    let token = token(&state)?;
    let issue = get(&token, &identifier).await?;
    let base = branch_name(&issue.identifier, &issue.title);
    let name = format!("{} {}", issue.identifier, issue.title);
    let mut last = String::new();
    let mut created = None;
    // The branch name is fixed by the issue; if it exists already, a short suffix makes it unique.
    for attempt in 0..2 {
        let branch = if attempt == 0 { base.clone() } else { format!("{base}-{}", &uuid::Uuid::new_v4().simple().to_string()[..4]) };
        let args = NewWorkspaceArgs {
            repo_id: repo_id.clone(), name: name.clone(), agent: agent.clone(), model: model.clone(), issue_number: None,
            profile: profile.clone(), routine_id: None, branch_prefix: None, start_ref: None,
            attempt_group: None, branch_suffix: None, branch: Some(branch), existing_branch: false,
        };
        match crate::create_workspace_inner(&app, &state, args).await {
            Ok(ws) => {
                created = Some(ws);
                break;
            }
            Err(e) => last = e,
        }
    }
    let ws = created.ok_or(last)?;
    // Before the first message, so the agent's system prompt already names the issue.
    let ws = state.db().set_linear(&ws.id, &issue.identifier, &issue.url).map_err(err)?;
    emit_workspace(&app, &ws);
    let plan_only = crate::resolve_profile(&state, &ws).is_some_and(|p| p.readonly);
    let text = first_message(&issue, plan_only);
    crate::send(&app, &state, &ws.id, text.clone(), None, crate::external_data("Linear", &text)).map_err(err)?;
    Ok(state.db().workspace(&ws.id).unwrap_or(ws))
}

/// URL of the Linear issue linked to the workspace.
#[tauri::command]
pub fn linear_issue_url(state: State<AppState>, workspace_id: String) -> CmdResult<String> {
    let ws = state.db().workspace(&workspace_id).map_err(err)?;
    ws.linear_url.filter(|u| !u.is_empty()).ok_or_else(|| "This workspace has no linked Linear issue".to_string())
}

// ---------------------------------------------------------------- report back

fn in_flight() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(Default::default)
}

fn marker(state: &AppState, key: &str) -> bool {
    let v = state.db().setting(key);
    v.ok().flatten().is_some_and(|v| !v.is_empty())
}

/// Called with every fresh PR status of a workspace (`pr_status`) and when a merge goes through.
pub fn observe(app: &AppHandle, state: &AppState, ws_id: &str, pr_state: &str, pr_url: &str) {
    let settings = state.settings();
    if !settings.linear_report_back && !settings.linear_auto_complete {
        return;
    }
    let ws = state.db().workspace(ws_id);
    let Some(identifier) = ws.ok().and_then(|w| w.linear_issue).filter(|i| !i.is_empty()) else { return };
    let (commented_key, completed_key) = (format!("linear_commented:{ws_id}"), format!("linear_completed:{ws_id}"));
    let plan = report_plan(settings.linear_report_back, settings.linear_auto_complete, pr_state, marker(state, &commented_key), marker(state, &completed_key));
    if !plan.comment && !plan.complete {
        return;
    }
    let Some(token) = crate::integrations::get(state, crate::integrations::LINEAR_KEY) else { return };
    if !in_flight().lock().map(|mut s| s.insert(ws_id.to_string())).unwrap_or(false) {
        return;
    }
    let (app, state, ws_id, pr_url, merged) = (app.clone(), state.clone(), ws_id.to_string(), pr_url.to_string(), pr_state == "MERGED");
    tauri::async_runtime::spawn(async move {
        if plan.comment {
            match comment(&token, &identifier, &comment_body(&pr_url, merged)).await {
                Ok(()) => { let _ = state.db().set_setting(&commented_key, &pr_url); }
                Err(e) => report_failed(&app, &state, &ws_id, format!("Couldn't comment on the Linear issue {identifier}. {e}")),
            }
        }
        if plan.complete {
            match complete(&token, &identifier).await {
                Ok(_) => { let _ = state.db().set_setting(&completed_key, "1"); }
                Err(e) => report_failed(&app, &state, &ws_id, format!("Couldn't mark the Linear issue {identifier} done. {e}")),
            }
        }
        if let Ok(mut set) = in_flight().lock() {
            set.remove(&ws_id);
        }
    });
}

/// A merged workspace is archived straight away, so this is also shown as an error.
fn report_failed(app: &AppHandle, state: &AppState, ws_id: &str, message: String) {
    if crate::note_once(app, state, ws_id, message.clone()) {
        let _ = tauri::Emitter::emit(app, "app-error", message);
    }
}

/// After a merge from Orbit (the workspace may be archived before the next PR poll).
pub fn on_merged(app: &AppHandle, state: &AppState, ws_id: &str) {
    let ws = state.db().workspace(ws_id);
    let Ok(ws) = ws else { return };
    if ws.linear_issue.is_none() {
        return;
    }
    let pr = crate::gh::pr_status(std::path::Path::new(&ws.path), &ws.branch);
    let url = pr.ok().flatten().map(|p| p.url).unwrap_or_default();
    observe(app, state, ws_id, "MERGED", &url);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rejected_key_says_where_to_replace_it() {
        for reply in [explain(401, "Authentication required".into()), explain(400, "Authentication required, not authenticated".into())] {
            assert!(reply.contains("Linear") && reply.contains("Settings > Integrations"), "{reply}");
        }
        assert_eq!(explain(400, "Bad query".into()), "Bad query");
    }

    fn fixture(name: &str) -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name);
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn repo(id: &str, name: &str) -> Repo {
        Repo { id: id.into(), name: name.into(), path: format!("/{name}"), base_branch: "main".into(), trusted: true }
    }

    #[test]
    fn viewer_and_teams_parse() {
        let reply = fixture("linear_viewer.json");
        let data = data_of(&reply).unwrap();
        let v = parse_viewer(data).unwrap();
        assert_eq!((v.name.as_str(), v.email.as_str()), ("Sam Rivera", "sam@example.com"));
        let teams = parse_teams(data);
        assert_eq!(teams.iter().map(|t| t.key.as_str()).collect::<Vec<_>>(), ["ENG", "DES"]);
    }

    #[test]
    fn graphql_errors_become_messages() {
        let reply = fixture("linear_error.json");
        assert_eq!(data_of(&reply).unwrap_err(), "Authentication required, not authenticated");
        assert!(data_of(&json!({})).is_err());
    }

    #[test]
    fn issues_parse_with_missing_fields() {
        let reply = fixture("linear_issues.json");
        let issues = parse_issues(data_of(&reply).unwrap());
        assert_eq!(issues.len(), 3);
        let a = &issues[0];
        assert_eq!((a.identifier.as_str(), a.state.as_str(), a.state_type.as_str(), a.priority), ("ENG-123", "In Progress", "started", 2));
        assert_eq!(a.labels, ["bug", "ci"]);
        assert_eq!(a.project.as_deref(), Some("Web app"));
        assert!(a.description.contains("1 in 10"));
        // null description, null project, empty labels
        assert_eq!(issues[1].description, "");
        assert_eq!(issues[1].project, None);
        assert!(issues[1].labels.is_empty());
        assert_eq!(issues[2].team_key, "DES");
        assert!(parse_issue(&json!({ "issue": null })).is_err());
    }

    #[test]
    fn done_state_prefers_the_one_named_done() {
        let reply = fixture("linear_states.json");
        let states = parse_states(data_of(&reply).unwrap());
        assert_eq!(states.len(), 6);
        // "Released" is a completed state too and sits later; "Done" wins even though its position is lower here.
        assert_eq!(pick_done_state(&states).unwrap().id, "s-done");
        let no_done: Vec<_> = states.iter().filter(|s| s.name != "Done").cloned().collect();
        assert_eq!(pick_done_state(&no_done).unwrap().id, "s-rel");
        let none: Vec<_> = states.iter().filter(|s| s.kind != "completed").cloned().collect();
        assert!(pick_done_state(&none).is_none());
        let renamed = vec![
            WorkflowState { id: "b".into(), name: "Shipped".into(), kind: "completed".into(), position: 9.0 },
            WorkflowState { id: "a".into(), name: "Finished".into(), kind: "completed".into(), position: 2.0 },
        ];
        assert_eq!(pick_done_state(&renamed).unwrap().id, "a");
    }

    #[test]
    fn branch_names_lead_with_the_identifier() {
        assert_eq!(branch_name("ENG-123", "Flaky login test on CI"), "eng-123-flaky-login-test-on-ci");
        assert_eq!(branch_name("ENG-9", "  !!! "), "eng-9-task");
        assert!(branch_name("ENG-1", &"word ".repeat(40)).len() <= "eng-1-".len() + 40);
        assert_eq!(branch_name("A/B-1", "x"), "ab-1-x");
    }

    #[test]
    fn filters_cover_mine_team_search_and_identifiers() {
        let f = issue_filter(true, "ENG", "login");
        assert_eq!(f["assignee"]["isMe"]["eq"], true);
        assert_eq!(f["team"]["key"]["eqIgnoreCase"], "ENG");
        assert_eq!(f["title"]["containsIgnoreCase"], "login");
        assert_eq!(f["state"]["type"]["nin"], json!(["completed", "canceled"]));
        let all = issue_filter(false, "", "");
        assert!(all.get("assignee").is_none() && all.get("team").is_none() && all.get("title").is_none());
        // Typing an identifier looks it up by team key and number, whatever the team filter says.
        let by_id = issue_filter(false, "DES", "eng-123");
        assert_eq!(by_id["team"]["key"]["eqIgnoreCase"], "ENG");
        assert_eq!(by_id["number"]["eq"], 123);
        assert!(by_id.get("title").is_none());
        assert_eq!(parse_identifier("ENG-12x"), None);
        assert_eq!(parse_identifier("fix-it"), None);
    }

    #[test]
    fn repo_mapping_prefers_the_project() {
        let repos = vec![repo("r1", "web"), repo("r2", "Brand-site")];
        let map: BTreeMap<String, String> = [("eng", "web"), ("brand", "r2")].map(|(k, v)| (k.to_string(), v.to_string())).into();
        assert_eq!(repo_for("ENG", None, &map, &repos).as_deref(), Some("r1"));
        assert_eq!(repo_for("ENG", Some("Brand"), &map, &repos).as_deref(), Some("r2"));
        assert_eq!(repo_for("DES", None, &map, &repos), None);
        let dangling: BTreeMap<String, String> = [("des".to_string(), "gone".to_string())].into();
        assert_eq!(repo_for("DES", None, &dangling, &repos), None);
    }

    #[test]
    fn first_message_carries_title_url_and_description() {
        let reply = fixture("linear_issues.json");
        let issues = parse_issues(data_of(&reply).unwrap());
        let m = first_message(&issues[0], false);
        assert!(m.starts_with("Work on Linear issue ENG-123: Flaky login test on CI."));
        assert!(m.contains("https://linear.app/acme/issue/ENG-123") && m.contains("1 in 10"));
        assert!(first_message(&issues[1], false).contains("(no description)"));
        assert!(first_message(&issues[0], true).contains("Don't change anything"));
        assert!(context_line("ENG-123", "https://x/y").contains("Mention it in the PR description"));
    }

    #[test]
    fn report_plan_follows_settings_and_markers() {
        let p = |rb, ac, st, c, d| report_plan(rb, ac, st, c, d);
        assert_eq!(p(true, false, "OPEN", false, false), ReportPlan { comment: true, complete: false });
        assert_eq!(p(true, false, "OPEN", true, false), ReportPlan::default());
        assert_eq!(p(false, false, "OPEN", false, false), ReportPlan::default());
        assert_eq!(p(true, true, "MERGED", true, false), ReportPlan { comment: false, complete: true });
        assert_eq!(p(true, true, "MERGED", false, false), ReportPlan { comment: true, complete: true });
        assert_eq!(p(true, true, "MERGED", true, true), ReportPlan::default());
        // Completing never happens for an open or closed PR, and never when the setting is off.
        assert!(!p(true, true, "OPEN", true, false).complete);
        assert!(!p(true, true, "CLOSED", false, false).comment);
        assert!(!p(true, false, "MERGED", true, false).complete);
        assert!(comment_body("https://x/pull/1", true).contains("merged") && comment_body("https://x/pull/1", false).contains("opened"));
    }

    /// Live: needs LINEAR_API_KEY. `cargo test -- --ignored linear_live`.
    #[tokio::test]
    #[ignore = "needs LINEAR_API_KEY (a personal Linear API key)"]
    async fn linear_live() {
        let key = std::env::var("LINEAR_API_KEY").expect("set LINEAR_API_KEY");
        let (viewer, teams) = viewer(&key).await.unwrap();
        assert!(!viewer.id.is_empty());
        let issues = list(&key, &ListFilter { mine: false, team: Some(String::new()), query: None }, "").await.unwrap();
        println!("{} teams, {} open issues", teams.len(), issues.len());
        if let Some(first) = issues.first() {
            assert_eq!(get(&key, &first.identifier).await.unwrap().identifier, first.identifier);
        }
        if let Ok(id) = std::env::var("LINEAR_TEST_ISSUE") {
            comment(&key, &id, "Orbit live test comment").await.unwrap();
        }
    }
}
