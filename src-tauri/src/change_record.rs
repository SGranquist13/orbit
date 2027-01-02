//! The change record: who asked, which plan was approved, what Orbit tested, who reviewed and what is
//! still open. Every line comes from something Orbit stored or measured, and gaps are stated. `build`
//! is pure over loaded data; nothing here is sent anywhere.
use crate::{
    agent::{AgentEvent, AgentKind, SessionConfig},
    approvals::Approval,
    db::{StoredEvent, Workspace},
    toolbox::{
        runs::{FindingStatus, LaneStatus, Record as Run},
        Masker, Severity,
    },
    AppState, CmdResult,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

const TASK_CHARS: usize = 4_000;
const PLAN_CHARS: usize = 8_000;
const LINE_CHARS: usize = 300;
const LIST: usize = 50;
const LEFT_OUT: &str = "Some changed files are left out by the Toolbox, so its tests and reviews are not matched against them.";

// ---- what is recorded while the work happens ----

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Access {
    pub level: String,
    pub at: i64,
}

const FULL_OPEN: &str = "Full access, commands not held";

fn access_level(readonly: bool, full: bool, held: bool) -> &'static str {
    match (readonly, full, held) {
        (true, ..) => "Read only",
        (false, true, false) => FULL_OPEN,
        (false, true, true) => "Full access, risky commands held",
        (false, false, true) => "Limited access, risky commands held",
        (false, false, false) => "Limited access, commands not held",
    }
}

fn access_key(workspace_id: &str) -> String {
    format!("change_access:{workspace_id}")
}

fn access_of(state: &AppState, workspace_id: &str) -> Vec<Access> {
    let saved = state.db().setting(&access_key(workspace_id));
    saved.ok().flatten().and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default()
}

/// Keeps each access level an agent session of this chat was started with.
pub fn note_access(state: &AppState, workspace_id: &str, cfg: &SessionConfig) {
    let full = match cfg.kind {
        AgentKind::Claude => cfg.permission_mode == "bypassPermissions",
        AgentKind::Codex => cfg.sandbox == "danger-full-access",
    };
    let readonly = cfg.readonly || (cfg.kind == AgentKind::Codex && cfg.sandbox == "read-only");
    let level = access_level(readonly, full, cfg.approvals.is_some());
    let mut all = access_of(state, workspace_id);
    if all.iter().any(|a| a.level == level) {
        return;
    }
    all.push(Access { level: level.into(), at: crate::db::now() });
    if let Ok(json) = serde_json::to_string(&all) {
        let saved = state.db().set_setting(&access_key(workspace_id), &json);
        if let Err(e) = saved {
            eprintln!("could not record the access level: {e:#}");
        }
    }
}

/// Someone's approval on GitHub, as of the last time Orbit read the pull request.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Approver {
    pub login: String,
    /// The commit they approved.
    pub commit: Option<String>,
}

fn approvers_key(workspace_id: &str) -> String {
    format!("change_approvers:{workspace_id}")
}

fn approvers_of(state: &AppState, workspace_id: &str) -> Vec<Approver> {
    let saved = state.db().setting(&approvers_key(workspace_id));
    saved.ok().flatten().and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default()
}

/// Keeps who stands by an approval now, so one that is withdrawn goes away here too.
pub fn note_approvals(state: &AppState, workspace_id: &str, reviewers: &[crate::gh::Reviewer]) {
    let now: Vec<Approver> = reviewers.iter().filter(|r| r.state == "approved").map(|r| Approver { login: r.login.clone(), commit: r.commit.clone() }).collect();
    if now == approvers_of(state, workspace_id) {
        return;
    }
    if let Ok(json) = serde_json::to_string(&now) {
        let saved = state.db().set_setting(&approvers_key(workspace_id), &json);
        if let Err(e) = saved {
            eprintln!("could not record the approvals: {e:#}");
        }
    }
}

fn merge_base(path: &Path, base: &str) -> anyhow::Result<String> {
    crate::git::run(path, &["merge-base", "HEAD", &crate::trunk::base_ref(path, base)])
}

/// A hash of the chat's whole change as it stands, or None when it can't be read (a remote chat,
/// no git). Stored with each check, to tell later whether that check still covers the change.
pub fn fingerprint(state: &AppState, ws: &Workspace) -> Option<String> {
    if ws.target_id.is_some() {
        return None;
    }
    let repo = state.db().repo(&ws.repo_id);
    let base = repo.ok()?.base_branch;
    let path = Path::new(&ws.path);
    let since = merge_base(path, &base).ok()?;
    crate::toolbox::change_diff(path, &since, &[]).ok().map(|d| d.hash)
}

// ---- the record ----

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Version {
    Current,
    Earlier,
    Unknown,
}

fn version(of: Option<&str>, now: Option<&str>) -> Version {
    match (of, now) {
        (Some(a), Some(b)) if a == b => Version::Current,
        (Some(_), Some(_)) => Version::Earlier,
        _ => Version::Unknown,
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub task: String,
    pub project: String,
    pub branch: String,
    pub base: String,
    pub base_commit: Option<String>,
    pub head_commit: Option<String>,
    pub head_is_save_point: bool,
    pub files: Vec<String>,
    pub file_count: u32,
    pub additions: u32,
    pub deletions: u32,
    pub uncommitted: Option<bool>,
    pub diff_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanFact {
    pub text: String,
    /// None for runs from before the time was kept.
    pub approved_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub what: String,
    /// allowed | refused | unanswered | waiting
    pub outcome: String,
    pub by: String,
    pub at: Option<i64>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestFact {
    pub command: String,
    pub source: String,
    pub passed: bool,
    pub version: Version,
    pub at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFact {
    pub name: String,
    pub agent: Option<String>,
    pub same_agent: Option<bool>,
    /// passed | findings | failed | skipped
    pub outcome: String,
    pub version: Version,
    pub open: Vec<String>,
    /// Open findings above low severity.
    pub serious: u32,
    pub fixed: u32,
    /// Findings Orbit keeps without tracking whether they were fixed.
    pub untracked: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub key: String,
    /// check | none | bad
    pub state: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRecord {
    pub chat: String,
    pub change: Change,
    pub asked_by: Option<String>,
    pub routine: bool,
    pub plans: Vec<PlanFact>,
    pub decisions: Vec<Decision>,
    pub tests: Vec<TestFact>,
    pub agent_test_commands: Vec<String>,
    pub reviews: Vec<ReviewFact>,
    pub agents: Vec<String>,
    pub models: Vec<String>,
    pub access: Vec<String>,
    pub approvers: Vec<Approver>,
    pub tokens: u64,
    pub toolbox_tokens: u64,
    pub unread: Vec<String>,
    pub rows: Vec<Row>,
    pub open: Vec<String>,
    /// Nothing has been done in this chat that could be recorded.
    pub empty: bool,
    pub pr_text: String,
}

/// What git says about the change. All of it may be missing.
#[derive(Debug, Default)]
pub struct GitFacts {
    pub base_commit: Option<String>,
    pub head: Option<String>,
    pub head_subject: String,
    pub files: Vec<String>,
    pub additions: u32,
    pub deletions: u32,
    pub uncommitted: Option<bool>,
    pub hash: Option<String>,
    /// Each Toolbox run's change as it stands now, hashed the way the run hashed it.
    pub run_hashes: HashMap<String, String>,
    pub unread: Vec<String>,
}

/// A split part's review, from the orchestration it belongs to.
pub struct PartReview {
    pub title: String,
    pub agent: Option<String>,
    pub verdict: String,
    pub findings: Vec<String>,
}

pub struct Loaded {
    pub ws: Workspace,
    pub project: String,
    pub base: String,
    pub events: Vec<StoredEvent>,
    pub approvals: Vec<Approval>,
    pub runs: Vec<Run>,
    pub pr_reviews: Vec<crate::review::Review>,
    pub part_reviews: Vec<PartReview>,
    pub access: Vec<Access>,
    pub approvers: Vec<Approver>,
    pub asked_by: Option<String>,
    pub git: GitFacts,
}

fn agent_name(kind: &str) -> String {
    match kind {
        "claude" => "Claude".into(),
        "codex" => "Codex".into(),
        other => other.into(),
    }
}

fn kind_name(kind: AgentKind) -> String {
    agent_name(match kind {
        AgentKind::Claude => "claude",
        AgentKind::Codex => "codex",
    })
}

/// Masks first, then cuts, so a secret is never left half shown.
fn bounded(mask: &dyn Fn(&str) -> String, text: &str, max: usize) -> String {
    let text = mask(text.trim());
    match text.char_indices().nth(max) {
        None => text,
        Some((end, _)) => format!("{} [cut: {} more characters]", &text[..end], text[end..].chars().count()),
    }
}

fn plural(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

fn when(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms).map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_else(|| "an unknown time".into())
}

fn decision(a: &Approval, mask: &dyn Fn(&str) -> String) -> Decision {
    // A rule that refuses writes the row already decided, in the same instant.
    let by_rule = a.status == "denied" && !a.rule.is_empty() && a.decided_at == Some(a.created_at);
    let (outcome, by) = match a.status.as_str() {
        "allowed" => ("allowed", "you"),
        "denied" if by_rule => ("refused", "an approval rule"),
        "denied" => ("refused", "you"),
        "pending" => ("waiting", "nobody yet"),
        _ => ("unanswered", match a.note.as_deref() {
            Some("No answer in time") => "nobody: the time ran out",
            Some(_) => "nobody: the turn ended",
            None => "nobody: Orbit restarted",
        }),
    };
    let note = a.note.as_deref().filter(|_| outcome == "refused" || outcome == "allowed");
    Decision {
        what: bounded(mask, &a.summary, LINE_CHARS),
        outcome: outcome.into(),
        by: by.into(),
        at: a.decided_at,
        note: note.map(|n| bounded(mask, n, LINE_CHARS)),
    }
}

static TEST_COMMAND: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)(^|[\s;&|/\\])(pytest|jest|vitest|ctest|rspec|playwright test|((cargo|go|bun|npm|pnpm|yarn|dotnet|make|gradle|mvn|deno)(\.cmd|\.exe)?( run)? (test|nextest)))($|[\s;&|:])").expect("static regex")
});

/// Commands the agent ran that look like tests. Orbit did not judge their results.
fn agent_tests(events: &[StoredEvent], mask: &dyn Fn(&str) -> String) -> Vec<String> {
    let commands = events.iter().filter_map(|e| match &e.event {
        AgentEvent::ToolCall { input, .. } => input["command"].as_str(),
        _ => None,
    });
    let found: BTreeSet<String> = commands.filter(|c| TEST_COMMAND.is_match(c)).map(|c| bounded(mask, c, LINE_CHARS)).collect();
    found.into_iter().collect()
}

/// The newest result of each command Orbit ran itself.
fn tests(loaded: &Loaded, mask: &dyn Fn(&str) -> String) -> Vec<TestFact> {
    let now = loaded.git.hash.as_deref();
    let mut all: Vec<TestFact> = vec![];
    for e in &loaded.events {
        let AgentEvent::Checks { status, command, change, .. } = &e.event else { continue };
        if status == "running" {
            continue;
        }
        all.push(TestFact { command: command.clone(), source: "check".into(), passed: status == "passed", version: version(change.as_deref(), now), at: e.ts });
    }
    for rec in &loaded.runs {
        let Some(result) = &rec.run.tests else { continue };
        let at = rec.internal.tested_at.unwrap_or(rec.run.updated_at);
        let mut add = |command: &str, passed: bool, version: Version| {
            all.push(TestFact { command: command.into(), source: "Toolbox test".into(), passed, version, at });
        };
        match &rec.internal.tested {
            // Every command passed on this hash.
            Some(hash) if result.ok => {
                let v = version(Some(hash), loaded.git.run_hashes.get(&rec.run.id).map(String::as_str));
                rec.internal.toolbox.environment.test.iter().for_each(|c| add(c, true, v));
            }
            _ => add(&result.command, result.ok, Version::Unknown),
        }
    }
    all.sort_by_key(|t| t.at);
    let mut latest = BTreeMap::new();
    for mut t in all {
        t.command = bounded(mask, &t.command, LINE_CHARS);
        latest.insert(t.command.clone(), t);
    }
    latest.into_values().collect()
}

fn reviews(loaded: &Loaded, writers: &BTreeSet<String>, mask: &dyn Fn(&str) -> String) -> Vec<ReviewFact> {
    let mut out = vec![];
    let same = |agent: &str| Some(writers.contains(agent));
    for rec in &loaded.runs {
        let now = loaded.git.run_hashes.get(&rec.run.id).map(String::as_str);
        let t = &rec.internal.toolbox;
        let ran = !rec.run.lanes.is_empty();
        for lane in t.lanes.iter().filter(|l| l.enabled && ran) {
            let result = rec.run.lanes.iter().find(|l| l.id == lane.id);
            let agent = kind_name(lane.agent.unwrap_or(t.planner.agent));
            let outcome = match result.map(|l| l.status) {
                Some(LaneStatus::Passed) => "passed",
                Some(LaneStatus::Findings) => "findings",
                Some(LaneStatus::Failed) => "failed",
                _ => "skipped",
            };
            let mine = || rec.run.findings.iter().filter(|f| f.lane == lane.id);
            let open: Vec<_> = mine().filter(|f| f.status == FindingStatus::Open).collect();
            let reviewed = rec.internal.lanes.get(&lane.id).and_then(|m| m.reviewed_diff.as_deref());
            out.push(ReviewFact {
                name: bounded(mask, &lane.id.replace('_', " "), LINE_CHARS),
                same_agent: same(&agent),
                agent: Some(agent),
                outcome: outcome.into(),
                version: version(reviewed, now),
                serious: open.iter().filter(|f| matches!(f.severity, Severity::Critical | Severity::High | Severity::Medium)).count() as u32,
                open: open.iter().map(|f| bounded(mask, &format!("{:?}, {}: {}", f.severity, f.file, f.title), LINE_CHARS)).collect(),
                fixed: mine().filter(|f| f.status == FindingStatus::Fixed).count() as u32,
                untracked: 0,
            });
        }
    }
    // Only Claude reviews a shipped branch (review.rs).
    for r in &loaded.pr_reviews {
        let covers = loaded.git.head.as_ref().map(|head| *head == r.head_sha && loaded.git.uncommitted == Some(false));
        out.push(ReviewFact {
            name: format!("pull request #{}", r.pr_number),
            agent: Some("Claude".into()),
            same_agent: same("Claude"),
            outcome: if r.findings.is_empty() { "passed" } else { "findings" }.into(),
            version: match covers { Some(true) => Version::Current, Some(false) => Version::Earlier, None => Version::Unknown },
            open: r.findings.iter().map(|f| bounded(mask, &format!("{}, {}: {}", f.severity, f.path, f.title), LINE_CHARS)).collect(),
            serious: 0,
            fixed: 0,
            untracked: r.findings.len() as u32,
        });
    }
    for p in &loaded.part_reviews {
        let passed = p.verdict == "ok";
        out.push(ReviewFact {
            name: bounded(mask, &format!("split part {}", p.title), LINE_CHARS),
            same_agent: p.agent.as_deref().and_then(|a| same(&agent_name(a))),
            agent: p.agent.as_deref().map(agent_name),
            outcome: match p.verdict.as_str() { "ok" => "passed", "changes" => "findings", _ => "failed" }.into(),
            version: Version::Unknown,
            open: if passed { vec![] } else { p.findings.iter().map(|f| bounded(mask, f, LINE_CHARS)).collect() },
            serious: 0,
            fixed: 0,
            untracked: if passed { 0 } else { p.findings.len() as u32 },
        });
    }
    out
}

fn row(key: &str, state: &str, text: impl Into<String>) -> Row {
    Row { key: key.into(), state: state.into(), text: text.into() }
}

fn plan_row(plans: &[PlanFact]) -> Row {
    match plans.first() {
        None => row("plan", "none", "No approved plan is recorded."),
        Some(PlanFact { approved_at: Some(at), .. }) => row("plan", "check", format!("A plan was approved on {}.", when(*at))),
        Some(_) => row("plan", "check", "A plan was approved. The time was not recorded."),
    }
}

fn tested_row(tests: &[TestFact]) -> Row {
    let failed = tests.iter().filter(|t| !t.passed).count();
    let current = tests.iter().filter(|t| t.passed && t.version == Version::Current).count();
    if failed > 0 {
        row("tested", "bad", format!("{} failed the last time Orbit ran {}.", plural(failed, "command"), if failed == 1 { "it" } else { "them" }))
    } else if tests.is_empty() {
        row("tested", "none", "Orbit ran no test or check on this change.")
    } else if current == tests.len() {
        row("tested", "check", format!("{} run by Orbit passed on the current change.", plural(current, "command")))
    } else if current > 0 {
        row("tested", "none", format!("{current} of {} commands passed on the current change, the rest on another or unrecorded version.", tests.len()))
    } else if tests.iter().any(|t| t.version == Version::Earlier) {
        row("tested", "none", "Tests passed, but on an earlier version of the change.")
    } else {
        row("tested", "none", "Tests passed, but which version they ran on was not recorded.")
    }
}

fn reviewed_row(reviews: &[ReviewFact]) -> Row {
    let serious: u32 = reviews.iter().map(|r| r.serious).sum();
    let open: usize = reviews.iter().map(|r| r.open.len()).sum();
    let ran = |r: &&ReviewFact| matches!(r.outcome.as_str(), "passed" | "findings");
    let current: Vec<_> = reviews.iter().filter(ran).filter(|r| r.version == Version::Current).collect();
    if reviews.is_empty() {
        row("reviewed", "none", "No review run by Orbit is recorded.")
    } else if reviews.iter().any(|r| r.outcome == "failed") {
        row("reviewed", "bad", "A reviewer failed, so the change is not fully reviewed.")
    } else if serious > 0 {
        row("reviewed", "bad", format!("{} still open.", plural(serious as usize, "serious finding")))
    } else if current.is_empty() {
        let text = if reviews.iter().filter(ran).any(|r| r.version == Version::Earlier) {
            "The change moved after it was reviewed."
        } else {
            "A review is recorded, but not which version it covers."
        };
        row("reviewed", "none", text)
    } else {
        let who = if current.iter().any(|r| r.same_agent == Some(false)) { "a different agent" } else { "the same agent that wrote it" };
        let skipped = reviews.iter().filter(|r| r.outcome == "skipped").count();
        let mut text = format!("Reviewed on the current change by {who}.");
        if open > 0 {
            text.push_str(&format!(" {} open.", plural(open, "finding")));
        }
        if skipped > 0 {
            text.push_str(&format!(" {} did not run.", plural(skipped, "reviewer")));
        }
        row("reviewed", if skipped > 0 { "none" } else { "check" }, text)
    }
}

/// An approval covers the change only if nothing was committed or edited after it.
fn approved_row(approvers: &[Approver], change: &Change) -> Row {
    let on = |a: &Approver| match version(a.commit.as_deref(), change.head_commit.as_deref()) {
        Version::Current if change.uncommitted == Some(true) => Version::Earlier,
        v => v,
    };
    let by = |v: Version| approvers.iter().filter(|a| on(a) == v).map(|a| a.login.as_str()).collect::<Vec<_>>().join(", ");
    let (current, earlier, unknown) = (by(Version::Current), by(Version::Earlier), by(Version::Unknown));
    if !current.is_empty() {
        row("approved", "check", format!("Approved on GitHub by {current}."))
    } else if !earlier.is_empty() {
        row("approved", "none", format!("Approved on GitHub by {earlier}, but the change has moved since."))
    } else if !unknown.is_empty() {
        row("approved", "none", format!("Approved on GitHub by {unknown}, but which version was not recorded."))
    } else {
        row("approved", "none", "No approval by another person is recorded.")
    }
}

fn decisions_row(decisions: &[Decision]) -> Row {
    if decisions.is_empty() {
        return row("decisions", "none", "No approval requests are recorded.");
    }
    let count = |o: &str| decisions.iter().filter(|d| d.outcome == o).count();
    let parts: Vec<String> = [("allowed", "allowed"), ("refused", "refused"), ("unanswered", "not answered"), ("waiting", "still waiting")]
        .iter()
        .filter(|(o, _)| count(o) > 0)
        .map(|(o, label)| format!("{} {label}", count(o)))
        .collect();
    let settled = count("unanswered") + count("waiting") == 0;
    row("decisions", if settled { "check" } else { "none" }, format!("{}: {}.", plural(decisions.len(), "request"), parts.join(", ")))
}

fn still_open(r: &ChangeRecord) -> Vec<String> {
    let mut out = r.unread.clone();
    let failed: Vec<_> = r.tests.iter().filter(|t| !t.passed).collect();
    out.extend(failed.iter().map(|t| format!("“{}” failed the last time Orbit ran it.", t.command)));
    if !r.tests.iter().any(|t| t.passed && t.version == Version::Current) {
        out.push("No test Orbit ran covers the current change.".into());
    }
    let open: usize = r.reviews.iter().map(|v| v.open.len()).sum();
    if open > 0 {
        out.push(format!("{} still open or not tracked as fixed.", plural(open, "review finding")));
    }
    for (outcome, what) in [("failed", "failed"), ("skipped", "did not run")] {
        let names: Vec<&str> = r.reviews.iter().filter(|v| v.outcome == outcome).map(|v| v.name.as_str()).collect();
        if !names.is_empty() {
            out.push(format!("Reviewers that {what}: {}.", names.join(", ")));
        }
    }
    let covering: Vec<_> = r.reviews.iter().filter(|v| v.version == Version::Current && matches!(v.outcome.as_str(), "passed" | "findings")).collect();
    if covering.is_empty() {
        out.push("No review Orbit ran covers the current change.".into());
    } else if covering.iter().all(|v| v.same_agent != Some(false)) {
        out.push("Orbit has no review of the current change by a different agent.".into());
    }
    if r.change.uncommitted == Some(true) {
        out.push("There are uncommitted changes.".into());
    }
    if r.plans.is_empty() {
        out.push("No approved plan is recorded.".into());
    }
    if r.access.iter().any(|a| a == FULL_OPEN) {
        out.push("The agent had full access, so its commands were not held for approval.".into());
    }
    if r.access.is_empty() {
        out.push("The access level during the work was not recorded.".into());
    }
    if r.approvers.is_empty() {
        out.push("Orbit has no record of another person approving it.".into());
    } else if r.rows.iter().any(|row| row.key == "approved" && row.state != "check") {
        out.push("No approval by another person covers the current change.".into());
    }
    if !r.agent_test_commands.is_empty() {
        out.push(format!("Reported by the agent, not checked by Orbit: {}.", plural(r.agent_test_commands.len(), "test command")));
    }
    out
}

pub fn build(loaded: &Loaded, mask: &dyn Fn(&str) -> String) -> ChangeRecord {
    let ws = &loaded.ws;
    let line = |s: &str| bounded(mask, s, LINE_CHARS);
    let mut runs: Vec<&Run> = loaded.runs.iter().collect();
    runs.sort_by_key(|r| std::cmp::Reverse(r.run.created_at));
    let asked = loaded.events.iter().find_map(|e| match &e.event {
        AgentEvent::UserMessage { text, .. } => Some(text.as_str()),
        _ => None,
    });
    let task = runs.last().map(|r| r.run.task.as_str()).or(asked).unwrap_or_default();

    let plans: Vec<PlanFact> = runs
        .iter()
        .filter_map(|rec| {
            // Older runs kept no approval, but only an approved plan ever got a starting commit.
            let (plan, at) = match &rec.internal.approved {
                Some(a) => (&a.plan, Some(a.at)),
                None => (rec.run.plan.as_ref().filter(|_| rec.internal.start_sha.is_some())?, None),
            };
            let text = if plan.markdown.trim().is_empty() { plan.render() } else { plan.markdown.clone() };
            Some(PlanFact { text: bounded(mask, &text, PLAN_CHARS), approved_at: at })
        })
        .collect();

    let mut writers: BTreeSet<String> = runs.iter().filter(|r| r.internal.start_sha.is_some()).map(|r| kind_name(r.internal.toolbox.implementer.agent)).collect();
    if asked.is_some() || writers.is_empty() {
        writers.insert(agent_name(&ws.agent));
    }
    let mut models: BTreeSet<String> = ws.model.iter().map(|m| line(m)).collect();
    let mut tokens = 0u64;
    for e in &loaded.events {
        if let AgentEvent::Usage { input_tokens, output_tokens, cache_write_tokens, model, .. } = &e.event {
            tokens = [*input_tokens, *output_tokens, *cache_write_tokens].iter().fold(tokens, |sum, n| sum.saturating_add(*n));
            models.extend(model.iter().map(|m| line(m)));
        }
    }
    let handed_over = loaded.events.iter().any(|e| matches!(e.event, AgentEvent::SessionReset | AgentEvent::HandoffBrief { .. }));

    let mut unread = loaded.git.unread.clone();
    if handed_over {
        unread.push("This chat was restarted or handed over, and which agent wrote each turn was not recorded.".into());
    }
    let first_turn = loaded.events.iter().find(|e| matches!(e.event, AgentEvent::UserMessage { .. })).map(|e| e.ts);
    if first_turn.zip(loaded.access.first()).is_some_and(|(turn, a)| a.at > turn + 60_000) {
        unread.push("The access level was not recorded for the earlier turns.".into());
    }

    let git = &loaded.git;
    let mut record = ChangeRecord {
        chat: line(&ws.name),
        change: Change {
            task: bounded(mask, task, TASK_CHARS),
            project: line(&loaded.project),
            branch: line(&ws.branch),
            base: line(&loaded.base),
            base_commit: git.base_commit.clone(),
            head_commit: git.head.clone(),
            head_is_save_point: crate::trunk::is_wip(&git.head_subject),
            files: git.files.iter().take(LIST).map(|f| line(f)).collect(),
            file_count: git.files.len() as u32,
            additions: git.additions,
            deletions: git.deletions,
            uncommitted: git.uncommitted,
            diff_hash: git.hash.clone(),
        },
        asked_by: loaded.asked_by.as_deref().map(line),
        routine: ws.routine_id.is_some(),
        decisions: loaded.approvals.iter().map(|a| decision(a, mask)).collect(),
        tests: tests(loaded, mask),
        agent_test_commands: agent_tests(&loaded.events, mask),
        reviews: reviews(loaded, &writers, mask),
        agents: writers.into_iter().collect(),
        models: models.into_iter().collect(),
        access: loaded.access.iter().map(|a| a.level.clone()).collect(),
        tokens,
        toolbox_tokens: runs.iter().fold(0, |sum, r| sum.saturating_add(r.run.tokens_used)),
        approvers: loaded.approvers.iter().map(|a| Approver { login: line(&a.login), commit: a.commit.clone() }).collect(),
        unread,
        plans,
        ..Default::default()
    };
    record.empty = asked.is_none() && runs.is_empty() && record.change.file_count == 0 && record.decisions.is_empty() && record.tests.is_empty();
    record.rows = vec![plan_row(&record.plans), tested_row(&record.tests), reviewed_row(&record.reviews), decisions_row(&record.decisions), approved_row(&record.approvers, &record.change)];
    record.open = still_open(&record);
    record.pr_text = pr_text(&record);
    record
}

// ---- Markdown ----

/// Glyphs that read as a mark someone gave, and characters that reorder or hide text.
fn plain(s: &str) -> String {
    s.chars()
        .filter(|c| (!c.is_control() || matches!(c, '\n' | '\t')) && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .map(|c| if matches!(c, '\u{2610}'..='\u{2612}' | '\u{2705}' | '\u{2713}'..='\u{2718}' | '\u{274c}' | '\u{274e}' | '\u{1f5f8}' | '\u{1f5f9}') { '?' } else { c })
        .collect()
}

/// Outside text on one line: it cannot start a heading, a list, a link, a mention or HTML.
fn inline(s: &str) -> String {
    let joined = plain(s).split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::with_capacity(joined.len());
    for c in joined.chars() {
        if matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '#' | '|' | '~' | '&' | '!') {
            out.push('\\');
        }
        out.push(c);
        // Keeps a pull request from notifying people or closing issues.
        if matches!(c, '@' | '#') {
            out.push('\u{200b}');
        }
    }
    out
}

/// Longer outside text, in a fence it cannot close.
fn fenced(s: &str) -> String {
    let s = plain(s);
    let longest = s.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat((longest + 1).max(3));
    format!("{fence}text\n{s}\n{fence}\n")
}

fn short(sha: &str) -> &str {
    &sha[..sha.len().min(10)]
}

fn summary_of_change(c: &Change) -> String {
    let mut out = format!("{} into {}", inline(&c.branch), inline(&c.base));
    match &c.head_commit {
        Some(sha) => out.push_str(&format!(", at {}{}", short(sha), if c.head_is_save_point { " (an Orbit save point)" } else { "" })),
        None => out.push_str(", commit not read"),
    }
    if c.base_commit.is_some() {
        out.push_str(&format!(", {} (+{} -{})", plural(c.file_count as usize, "file"), c.additions, c.deletions));
    }
    out
}

fn list(out: &mut String, items: impl Iterator<Item = String>) {
    let all: Vec<String> = items.collect();
    all.iter().take(LIST).for_each(|i| out.push_str(&format!("- {i}\n")));
    if all.len() > LIST {
        out.push_str(&format!("- {} more not listed\n", all.len() - LIST));
    }
}

/// For a pull request description: no command output, and short.
fn pr_text(r: &ChangeRecord) -> String {
    let title = r.change.task.lines().next().unwrap_or_default();
    let mut out = String::from("## Change record\n\n");
    if !title.is_empty() {
        out.push_str(&format!("- Task: {}\n", inline(&title.chars().take(200).collect::<String>())));
    }
    out.push_str(&format!("- Change: {}\n", summary_of_change(&r.change)));
    for (row, label) in r.rows.iter().zip(["Plan", "Tested", "Reviewed", "Decisions", "Approved"]) {
        out.push_str(&format!("- {label}: {}\n", inline(&row.text)));
    }
    let commands: Vec<String> = r.tests.iter().take(5).map(|t| format!("{} ({})", inline(&t.command), outcome(t))).collect();
    if !commands.is_empty() {
        out.push_str(&format!("- Commands Orbit ran: {}\n", commands.join("; ")));
    }
    out.push_str("\n### Still open\n\n");
    list(&mut out, r.open.iter().map(|o| inline(o)));
    out.push_str("\nTaken from Orbit's records on one PC. Nobody else has checked those records.\n");
    out
}

fn outcome(t: &TestFact) -> String {
    let version = match t.version {
        Version::Current => "current change",
        Version::Earlier => "earlier version",
        Version::Unknown => "version not recorded",
    };
    format!("{}, {version}", if t.passed { "passed" } else { "failed" })
}

/// The whole record as a file.
pub fn markdown(r: &ChangeRecord, generated: i64) -> String {
    let c = &r.change;
    let mut out = format!("# Change record: {}\n\nWritten by Orbit on {}.\n\n## Change\n\n", inline(&r.chat), when(generated));
    let unknown = "not read".to_string();
    list(&mut out, [
        format!("Project: {}", inline(&c.project)),
        format!("Branch: {}", summary_of_change(c)),
        format!("Base commit: {}", c.base_commit.clone().unwrap_or_else(|| unknown.clone())),
        format!("Head commit: {}", c.head_commit.clone().unwrap_or_else(|| unknown.clone())),
        format!("Uncommitted changes: {}", c.uncommitted.map_or("not read", |u| if u { "yes" } else { "no" })),
        format!("SHA-256 of the diff: {}", c.diff_hash.clone().unwrap_or(unknown)),
    ].into_iter());
    if !c.files.is_empty() {
        out.push_str("\nFiles:\n\n");
        list(&mut out, c.files.iter().map(|f| inline(f)));
        if c.file_count as usize > c.files.len() {
            out.push_str(&format!("- {} more not listed\n", c.file_count as usize - c.files.len()));
        }
    }
    out.push_str("\nTask:\n\n");
    out.push_str(&if c.task.is_empty() { "Not recorded.\n".to_string() } else { fenced(&c.task) });

    out.push_str("\n## Asked by\n\n");
    match &r.asked_by {
        Some(name) => out.push_str(&format!("{} (the Git name set on this PC, unverified)\n", inline(name))),
        None => out.push_str("No Git name is set on this PC.\n"),
    }
    if r.routine {
        out.push_str("This chat was started by a routine.\n");
    }

    out.push_str(&format!("\n## Plan\n\n{}\n", r.rows[0].text));
    for p in &r.plans {
        let at = p.approved_at.map(when).unwrap_or_else(|| "time not recorded".into());
        out.push_str(&format!("\nApproved plan ({at}):\n\n{}", fenced(&p.text)));
    }

    out.push_str(&format!("\n## Decisions\n\n{}\nOnly requests Orbit held or refused are listed.\n\n", r.rows[3].text));
    list(&mut out, r.decisions.iter().map(|d| {
        let note = d.note.as_ref().map(|n| format!(". Note: {}", inline(n))).unwrap_or_default();
        format!("{}: {} by {}{}{note}", inline(&d.what), d.outcome, d.by, d.at.map(|at| format!(", {}", when(at))).unwrap_or_default())
    }));

    out.push_str(&format!("\n## Tested\n\n{}\nOnly commands Orbit ran itself are listed here.\n\n", r.rows[1].text));
    list(&mut out, r.tests.iter().map(|t| format!("{}: {} ({}, {})", inline(&t.command), outcome(t), t.source, when(t.at))));
    if !r.agent_test_commands.is_empty() {
        out.push_str("\nReported by the agent, not checked by Orbit:\n\n");
        list(&mut out, r.agent_test_commands.iter().map(|c| inline(c)));
    }

    out.push_str(&format!("\n## Reviewed\n\n{}\n\n", r.rows[2].text));
    for v in r.reviews.iter().take(LIST) {
        let agent = v.agent.as_deref().unwrap_or("agent not recorded");
        let relation = match v.same_agent { Some(true) => ", the same agent that wrote the change", Some(false) => ", a different agent", None => "" };
        let version = match v.version { Version::Current => "current change", Version::Earlier => "an earlier version", Version::Unknown => "version not recorded" };
        out.push_str(&format!("- {}: {agent}{relation}. Result: {}, on {version}. Open: {}. No longer reported: {}.\n", inline(&v.name), v.outcome, v.open.len(), v.fixed));
        v.open.iter().take(LIST).for_each(|f| out.push_str(&format!("  - {}\n", inline(f))));
    }

    out.push_str(&format!("\n## Approved\n\n{}\nAs GitHub said when Orbit last read the pull request.\n", inline(&r.rows[4].text)));

    out.push_str("\n## Written by\n\n");
    let join = |v: &[String]| if v.is_empty() { "not recorded".to_string() } else { v.iter().map(|s| inline(s)).collect::<Vec<_>>().join(", ") };
    list(&mut out, [
        format!("Agents: {}", join(&r.agents)),
        format!("Models: {}", join(&r.models)),
        format!("Access during the work: {}", join(&r.access)),
        format!("Tokens in this chat: {} (cache reads not counted)", r.tokens),
        format!("Tokens used by Toolbox runs, partly the same ones: {}", r.toolbox_tokens),
    ].into_iter());

    out.push_str("\n## Not shown by this record\n\n");
    list(&mut out, r.open.iter().map(|o| inline(o)));
    out.push_str("\nThis is a local file and can be edited.\n");
    let hash = format!("{:x}", Sha256::digest(out.as_bytes()));
    out.push_str(&format!("SHA-256 of the text above this line: {hash}\n"));
    out
}

// ---- loading ----

fn read_git(path: &Path, repo_path: &Path, ws: &Workspace, base: &str, runs: &[Run]) -> GitFacts {
    let mut facts = GitFacts::default();
    if ws.target_id.is_some() {
        facts.unread.push("This chat runs on a remote target, so its files and commits could not be read.".into());
        return facts;
    }
    let live = path.is_dir();
    // An archived chat keeps its branch in the project, but not its working folder.
    let (root, tip) = if live { (path, "HEAD") } else { (repo_path, ws.branch.as_str()) };
    let git = |args: &[&str]| crate::git::run(root, args);
    facts.head = git(&["rev-parse", "--verify", tip]).ok();
    if facts.head.is_none() {
        facts.unread.push("The chat's branch could not be read.".into());
        return facts;
    }
    facts.head_subject = git(&["log", "-1", "--format=%s", tip]).unwrap_or_default();
    facts.base_commit = git(&["merge-base", tip, &crate::trunk::base_ref(root, base)]).ok();
    let since = facts.base_commit.clone();
    if live {
        facts.uncommitted = git(&["status", "--porcelain"]).ok().map(|s| !s.is_empty());
        if let Some(since) = &since {
            match crate::toolbox::change_diff(path, since, &[]) {
                Ok(d) => (facts.files, facts.additions, facts.deletions, facts.hash) = (d.files, d.additions, d.deletions, Some(d.hash)),
                Err(_) => facts.base_commit = None,
            }
        }
        for rec in runs {
            let Some(start) = &rec.internal.start_sha else { continue };
            let excludes = &rec.internal.toolbox.context.exclude_globs;
            if let Ok(d) = crate::toolbox::change_diff(path, start, excludes) {
                let left_out = crate::toolbox::change_diff(path, start, &[]).is_ok_and(|all| all.hash != d.hash);
                if left_out && !facts.unread.iter().any(|u| u == LEFT_OUT) {
                    facts.unread.push(LEFT_OUT.into());
                }
                facts.run_hashes.insert(rec.run.id.clone(), d.hash);
            }
        }
    } else {
        facts.unread.push("The chat's folder is gone, so uncommitted work and whether checks still apply could not be read.".into());
        if let Some(stat) = since.as_ref().and_then(|since| git(&["diff", "--no-renames", "--numstat", since, tip]).ok()) {
            for row in stat.lines() {
                let mut parts = row.splitn(3, '\t');
                let (Some(a), Some(d), Some(file)) = (parts.next(), parts.next(), parts.next()) else { continue };
                facts.additions += a.parse().unwrap_or(0);
                facts.deletions += d.parse().unwrap_or(0);
                facts.files.push(file.into());
            }
        }
    }
    if facts.base_commit.is_none() {
        facts.unread.push("The files changed could not be read.".into());
    }
    facts
}

fn load(state: &AppState, workspace_id: &str) -> anyhow::Result<(Loaded, Vec<PathBuf>)> {
    let (ws, repo, events, approvals, runs, pr_reviews, orchestrations) = {
        let db = state.db();
        let ws = db.workspace(workspace_id)?;
        let repo = db.repo(&ws.repo_id)?;
        let runs: Vec<Run> = db.toolbox_runs(Some(&ws.repo_id))?.into_iter().filter(|r| r.run.workspace_id.as_deref() == Some(workspace_id)).collect();
        (ws, repo, db.events(workspace_id), db.approvals_for(workspace_id), runs, db.reviews_for(workspace_id), db.orchestrations(None))
    };
    let mut git = read_git(Path::new(&ws.path), Path::new(&repo.path), &ws, &repo.base_branch, &runs);
    let mut part_reviews = vec![];
    match orchestrations {
        Ok(all) => {
            for part in all.iter().flat_map(|o| o.parts.iter().map(move |p| (o, p))).filter(|(o, p)| o.lead_workspace_id == workspace_id || p.workspace_id.as_deref() == Some(workspace_id)).map(|(_, p)| p) {
                let Some(verdict) = part.review_verdict.clone() else { continue };
                let reviewer = part.reviewer_workspace_id.as_ref().and_then(|id| {
                    let found = state.db().workspace(id);
                    found.ok()
                });
                part_reviews.push(PartReview { title: part.title.clone(), agent: reviewer.map(|w| w.agent), verdict, findings: part.review_findings.clone() });
            }
        }
        Err(_) => git.unread.push("Split reviews could not be read.".into()),
    }
    let mut unread_table = |what: &str| git.unread.push(format!("{what} could not be read."));
    let events = events.unwrap_or_else(|_| {
        unread_table("The chat's history");
        vec![]
    });
    let approvals = approvals.unwrap_or_else(|_| {
        unread_table("Approval requests");
        vec![]
    });
    let pr_reviews = pr_reviews.unwrap_or_else(|_| {
        unread_table("Pull request reviews");
        vec![]
    });
    let asked_by = crate::git::run(Path::new(&repo.path), &["config", "user.name"]).ok().filter(|n| !n.is_empty());
    let access = access_of(state, workspace_id);
    let approvers = approvers_of(state, workspace_id);
    let dirs = vec![PathBuf::from(&repo.path)];
    let loaded = Loaded { project: repo.name, base: repo.base_branch, ws, events, approvals, runs, pr_reviews, part_reviews, access, approvers, asked_by, git };
    Ok((loaded, dirs))
}

/// Secrets and the home folder, always.
fn masker(dirs: &[PathBuf], home: String, user: String) -> impl Fn(&str) -> String {
    let secrets = Masker::load(&dirs.iter().map(PathBuf::as_path).collect::<Vec<_>>());
    move |text| crate::run_export::redact(&secrets.mask(text), &home, &user, true)
}

fn record(state: &AppState, workspace_id: &str) -> CmdResult<ChangeRecord> {
    let (loaded, dirs) = load(state, workspace_id).map_err(crate::err)?;
    let var = |a: &str, b: &str| std::env::var(a).or_else(|_| std::env::var(b)).unwrap_or_default();
    Ok(build(&loaded, &masker(&dirs, var("USERPROFILE", "HOME"), var("USERNAME", "USER"))))
}

#[tauri::command]
pub async fn change_record(state: tauri::State<'_, AppState>, workspace_id: String) -> CmdResult<ChangeRecord> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || record(&state, &workspace_id)).await.map_err(crate::err)?
}

#[tauri::command]
pub async fn save_change_record(state: tauri::State<'_, AppState>, workspace_id: String, destination: String) -> CmdResult<String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&destination);
        if !path.extension().is_some_and(|v| v.eq_ignore_ascii_case("md")) {
            return Err("The record's file name must end in .md".into());
        }
        let text = markdown(&record(&state, &workspace_id)?, crate::db::now());
        crate::code::fs::replace_file(&path, text.as_bytes()).map_err(crate::err)?;
        Ok(destination)
    })
    .await
    .map_err(crate::err)?
}

#[cfg(test)]
#[path = "change_record_tests.rs"]
mod tests;
