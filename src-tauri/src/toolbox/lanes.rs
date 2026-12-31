//! Review lanes: concurrent, stateless, read-only reviewers of the run's diff. A lane that gives no
//! usable result is `failed`, which blocks success; it is never read as "nothing found".
use super::agent::{self, CallError, Calls};
use super::config::{Lane, ReReview, Severity};
use super::engine::{self, Ctx, End};
use super::prompts;
use super::runs::{Counts, Finding, FindingStatus, LaneRun, LaneStatus, Record, RunState, Spend};
use crate::{git, trunk, AppState};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// How many lanes work at once.
const AT_ONCE: usize = 4;
/// The most of a diff a reviewer is sent.
const DIFF_BYTES: usize = 120_000;
/// The most findings kept from one lane, worst first.
const MAX_FINDINGS: usize = 50;
/// The most of one lock file's lines that name a download location.
const SOURCE_BYTES: usize = 4 * 1024;
/// How many files the run's note names.
const NAMED: usize = 10;
/// How that note starts, so that a later pass replaces it.
const NOT_SENT: &str = "Reviewers were not sent the full content of these generated files, so check them yourself:";

/// "codebase_standards", 1 reads as "Codebase standards review: 1 finding".
fn review_line(lane: &str, found: usize) -> String {
    let mut name = lane.replace('_', " ");
    if let Some(first) = name.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    format!("{name} review: {found} finding{}", if found == 1 { "" } else { "s" })
}

fn lane_run(id: &str, status: LaneStatus, summary: impl Into<Option<String>>, findings: &[Finding]) -> LaneRun {
    let mut counts = Counts::default();
    findings.iter().filter(|f| f.lane == id && f.status == FindingStatus::Open).for_each(|f| counts.add(f.severity));
    LaneRun { id: id.into(), status, summary: summary.into(), counts }
}

/// Marks every enabled lane as not run this pass.
pub fn skip(rec: &mut Record, why: &str) {
    rec.run.lanes = rec.internal.toolbox.lanes.iter().filter(|l| l.enabled).map(|l| lane_run(&l.id, LaneStatus::Skipped, why.to_string(), &[])).collect();
}

fn schema() -> Value {
    json!({ "type": "object", "additionalProperties": false, "required": ["summary", "findings"], "properties": {
        "summary": { "type": "string" },
        "findings": { "type": "array", "items": { "type": "object", "additionalProperties": false,
            "required": ["severity", "file", "line", "title", "description", "suggestedFix"],
            "properties": {
                "severity": { "type": "string", "enum": ["critical", "high", "medium", "low", "nit"] },
                "file": { "type": "string" }, "line": { "type": ["integer", "null"] },
                "title": { "type": "string" }, "description": { "type": "string" },
                "suggestedFix": { "type": ["string", "null"] }
            } } } } })
}

/// The same problem reads the same on the next pass, whatever id or line a reviewer gives it.
pub fn signature(lane: &str, file: &str, title: &str, severity: Severity) -> String {
    let title = title.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let digest = Sha256::digest(format!("{lane}\0{file}\0{title}\0{severity:?}").as_bytes());
    format!("{digest:x}")[..16].to_string()
}

/// Reads and checks a lane's reply. Anything off rejects the whole reply, so a half-read review is
/// never taken for a complete one.
pub fn parse(lane: &str, text: &str) -> Result<(String, Vec<Finding>), String> {
    let v = agent::json_object(text)?;
    let summary = v["summary"].as_str().ok_or("\"summary\" must be text")?;
    let items = v["findings"].as_array().ok_or("\"findings\" must be a list")?;
    let mut findings: Vec<Finding> = vec![];
    for (i, item) in items.iter().enumerate() {
        let field = |key: &str| item[key].as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| format!("findings[{i}].{key} must be non-empty text"));
        let severity = item["severity"].as_str().and_then(Severity::parse).ok_or_else(|| format!("findings[{i}].severity must be critical, high, medium, low or nit"))?;
        let file = field("file")?.replace('\\', "/");
        let file = file.trim_start_matches("./").to_string();
        let title = field("title")?;
        let line = match &item["line"] {
            Value::Null => None,
            n => Some(n.as_u64().and_then(|n| u32::try_from(n).ok()).ok_or_else(|| format!("findings[{i}].line must be a line number or null"))?),
        };
        let fix = item.get("suggestedFix").or_else(|| item.get("suggested_fix")).and_then(Value::as_str);
        let signature = signature(lane, &file, title, severity);
        if findings.iter().any(|f| f.signature == signature) {
            continue;
        }
        findings.push(Finding {
            signature,
            lane: lane.into(),
            severity,
            line: line.filter(|n| *n > 0),
            title: prompts::clip(title, 300).into(),
            description: prompts::clip(field("description")?, 4000).into(),
            suggested_fix: fix.map(str::trim).filter(|s| !s.is_empty()).map(|s| prompts::clip(s, 4000).into()),
            file,
            status: FindingStatus::Open,
        });
    }
    findings.sort_by_key(|f| std::cmp::Reverse(f.severity));
    findings.truncate(MAX_FINDINGS);
    Ok((prompts::clip(summary.trim(), 2000).into(), findings))
}

fn prompt(lane: &Lane, guidance: &str, plan: &str, diff: &str) -> String {
    let guidance = if guidance.trim().is_empty() { String::new() } else { format!("## Project guidance\n{}\n\n", guidance.trim()) };
    let cut = if diff.len() > DIFF_BYTES { "The diff is cut off; read the remaining changed files yourself.\n" } else { "" };
    format!(
        "You are the \"{}\" reviewer of one change. {}\nJudge only this change, against the plan. Do not edit anything. Report real problems with a concrete effect; \
         an empty list is a valid answer. Severity: critical, high or medium for what must be fixed, low or nit for the rest.\n\n{guidance}{}\n{}{cut}\n\
         Reply with only a JSON object: {{\"summary\": string, \"findings\": [{{\"severity\": \"critical|high|medium|low|nit\", \"file\": string, \"line\": number|null, \
         \"title\": string, \"description\": string, \"suggestedFix\": string|null}}]}}.",
        lane.id,
        lane.prompt,
        prompts::data("## Plan", plan),
        prompts::data("## Diff", prompts::clip(diff, DIFF_BYTES)),
    )
}

fn is_lock(name: &str) -> bool {
    const LOCKS: [&str; 12] = [
        "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "Cargo.lock", "poetry.lock", "uv.lock",
        "Gemfile.lock", "composer.lock", "go.sum", "packages.lock.json",
    ];
    LOCKS.contains(&name)
}

/// Files a tool writes. Reviewers are told they changed, not sent their content.
fn is_generated(name: &str) -> bool {
    is_lock(name) || [".min.js", ".min.css", ".map"].iter().any(|end| name.ends_with(end))
}

/// A lock file's added lines that say where something is downloaded from, up to a cap, so that a
/// changed location is still seen.
fn sources(added: &[&str]) -> String {
    const WORDS: [&str; 7] = ["resolved", "registry", "source =", "url", "git+", "http:", "https:"];
    let (mut out, mut left) = (String::new(), 0);
    for line in added.iter().filter(|l| WORDS.iter().any(|w| l.contains(w))) {
        let line = prompts::clip(line, 500);
        if out.len() + line.len() < SOURCE_BYTES {
            out.push_str(line);
            out.push('\n');
        } else {
            left += 1;
        }
    }
    if out.is_empty() && left == 0 {
        return out;
    }
    let more = if left > 0 { format!("{left} more such lines are not shown.\n") } else { String::new() };
    format!("Added lines that name where something is downloaded from:\n{out}{more}")
}

/// One file's part of a diff, header line first, or a line in its place when the file is generated.
/// The path too when content was left out.
fn shorten(section: &str) -> (String, Option<&str>) {
    let header = section.lines().next().unwrap_or_default();
    // Renames are off, so the header ends with the file's name; git quotes a path with unusual characters.
    let name = header.rsplit('/').next().unwrap_or_default().trim_end_matches('"');
    if !header.starts_with("diff --git ") || !is_generated(name) {
        return (section.to_string(), None);
    }
    let (mut added, mut removed, mut in_hunk) = (vec![], 0, false);
    for line in section.lines() {
        in_hunk |= line.starts_with("@@");
        if in_hunk && line.starts_with('+') {
            added.push(line);
        }
        removed += usize::from(in_hunk && line.starts_with('-'));
    }
    let named = if is_lock(name) { sources(&added) } else { String::new() };
    let short = format!("{header}\nThis generated file changed by +{}/-{removed} lines, not shown here. Read it in the workspace if you need to.\n{named}", added.len());
    if short.len() >= section.len() {
        return (section.to_string(), None);
    }
    (short, Some(path_of(header).unwrap_or(name)))
}

/// The path in `diff --git a/P b/P`, quoted or not. Renames are off, so both halves are the same
/// length; a path may itself hold " b/".
fn path_of(header: &str) -> Option<&str> {
    let both = header.strip_prefix("diff --git ")?;
    let around = if both.starts_with('"') { 9 } else { 5 };
    let length = both.len().checked_sub(around)? / 2;
    both.trim_end_matches('"').get(both.trim_end_matches('"').len().checked_sub(length)?..)
}

/// The diff as reviewers get it, and the files whose content it leaves out. Only a file header starts a
/// line with `diff --git`: every line of a file's content starts with a space, `+`, `-`, `@` or a backslash.
fn for_review(diff: &str) -> (String, Vec<&str>) {
    let (mut out, mut left_out, mut from, mut at) = (String::new(), vec![], 0, 0);
    let mut add = |section| {
        let (text, path) = shorten(section);
        out.push_str(&text);
        left_out.extend(path);
    };
    for line in diff.split_inclusive('\n') {
        if at > from && line.starts_with("diff --git ") {
            add(&diff[from..at]);
            from = at;
        }
        at += line.len();
    }
    add(&diff[from..]);
    (out, left_out)
}

/// What the run says about content its reviewers did not get.
fn not_sent(paths: &[&str]) -> Option<String> {
    if paths.is_empty() {
        return None;
    }
    let named: Vec<&str> = paths.iter().take(NAMED).map(|p| prompts::clip(p, 200)).collect();
    let more = match paths.len().saturating_sub(NAMED) {
        0 => String::new(),
        n => format!(" and {n} more"),
    };
    Some(format!("{NOT_SENT} {}{more}.", named.join(", ")))
}

struct Done {
    lane: String,
    /// `None` when the token budget was gone before it could start.
    result: Option<Result<(String, Vec<Finding>), String>>,
    tokens: u64,
}

/// One lane: a call, and one repair if the reply cannot be used.
async fn run_lane(state: AppState, path: PathBuf, lane: Lane, fallback: crate::agent::AgentKind, prompt: String, masker: Arc<super::exec::Masker>, calls: Calls) -> Done {
    let kind = lane.agent.unwrap_or(fallback);
    let schema = schema();
    let mut ask = prompt.clone();
    let mut tokens = 0;
    let mut problem = String::new();
    for _ in 0..2 {
        let text = match agent::ask(&state, &path, kind, lane.model.as_deref(), lane.effort.as_deref(), &ask, &schema, &calls).await {
            Ok(reply) => {
                tokens += reply.tokens;
                masker.mask(&reply.text)
            }
            Err(CallError { message, tokens: spent }) => {
                return Done { lane: lane.id, result: Some(Err(masker.mask(&message))), tokens: tokens + spent };
            }
        };
        match parse(&lane.id, &text) {
            Ok(found) => return Done { lane: lane.id, result: Some(Ok(found)), tokens },
            Err(e) => {
                ask = prompts::repair(&prompt, &text, &e);
                problem = e;
            }
        }
    }
    Done { lane: lane.id, result: Some(Err(format!("The reply could not be used, twice: {problem}."))), tokens }
}

/// Which enabled lanes look at this pass.
fn selected(rec: &Record, diff_hash: &str) -> Vec<Lane> {
    let t = &rec.internal.toolbox;
    t.lanes
        .iter()
        .filter(|l| l.enabled)
        .filter(|l| {
            let Some(last) = rec.internal.lanes.get(&l.id) else { return true };
            let changed = last.reviewed_diff.as_deref() != Some(diff_hash);
            // The polish pass also has to check what it was asked to polish.
            let polishing = rec.internal.polish && rec.run.findings.iter().any(|f| f.lane == l.id && f.status == FindingStatus::Open);
            t.limits.re_review == ReReview::Full || last.failed || last.blocking || polishing || (l.id == "correctness" && changed)
        })
        .cloned()
        .collect()
}

pub async fn review(cx: &mut Ctx, rec: &mut Record) -> Result<(), End> {
    rec.run.state = RunState::Reviewing;
    cx.save(rec);
    cx.check()?;
    let failed = |e: anyhow::Error| End::Failed(format!("Could not prepare the review: {e:#}. Resume to try again."));
    // Committed first, so that undoing a reviewer that wrote cannot lose the run's work.
    {
        let _git = trunk::save_lock();
        trunk::commit_save_point(&cx.path, "wip: toolbox run before review").map_err(failed)?;
    }
    let diff = engine::current_diff(cx, rec).await?;
    let lanes = selected(rec, &diff.hash);
    let enabled: Vec<String> = rec.internal.toolbox.lanes.iter().filter(|l| l.enabled).map(|l| l.id.clone()).collect();
    rec.run.lanes = enabled
        .iter()
        .map(|id| match lanes.iter().any(|l| &l.id == id) {
            true => lane_run(id, LaneStatus::Queued, None, &[]),
            false => {
                let found = rec.run.findings.iter().any(|f| &f.lane == id && f.status == FindingStatus::Open);
                let status = if found { LaneStatus::Findings } else { LaneStatus::Passed };
                lane_run(id, status, "Not run again after the last fix: it had found nothing blocking.".to_string(), &rec.run.findings)
            }
        })
        .collect();
    let too_big = "The change was too large to send to reviewers whole, so read the diff with extra care.";
    // Only what reviewers read is shortened; the hash, counts and file list are of the whole change.
    let (shown, left_out) = for_review(&diff.text);
    rec.internal.notes.retain(|n| !n.starts_with(NOT_SENT));
    rec.internal.notes.extend(not_sent(&left_out).map(|n| cx.masker.mask(&n)));
    if shown.len() > DIFF_BYTES && !rec.internal.notes.iter().any(|n| n == too_big) {
        rec.internal.notes.push(too_big.into());
    }
    cx.save(rec);

    let plan = rec.run.plan.as_ref().map(|p| p.markdown.clone()).unwrap_or_default();
    let toolbox = rec.internal.toolbox.clone();
    let max = rec.run.max_tokens;
    let spent = Arc::new(AtomicU64::new(rec.run.tokens_used));
    let permits = Arc::new(Semaphore::new(AT_ONCE));
    let before = engine::fingerprint(&cx.path);
    let mut tasks = JoinSet::new();
    for lane in lanes {
        let prompt = cx.masker.mask(&prompt(&lane, &toolbox.guidance, &plan, &shown));
        let (state, path, masker, permits, spent) = (cx.state.clone(), cx.path.clone(), cx.masker.clone(), permits.clone(), spent.clone());
        let (fallback, calls) = (toolbox.planner.agent, cx.control.calls.clone());
        tasks.spawn(async move {
            let _permit = permits.acquire_owned().await;
            if max.is_some_and(|max| spent.load(Ordering::SeqCst) >= max) {
                return Done { lane: lane.id, result: None, tokens: 0 };
            }
            let done = run_lane(state, path, lane, fallback, prompt, masker, calls).await;
            spent.fetch_add(done.tokens, Ordering::SeqCst);
            done
        });
    }
    for lane in rec.run.lanes.iter_mut().filter(|l| l.status == LaneStatus::Queued) {
        lane.status = LaneStatus::Running;
    }
    cx.save(rec);
    let mut over_budget = false;
    let control = cx.control.clone();
    loop {
        // Ending the set on a stop ends every reviewer's process; `drive` waits for them to go.
        let done = tokio::select! {
            done = tasks.join_next() => Ok(done),
            why = control.stop_requested() => Err(why),
        };
        let done = match done {
            Ok(done) => done,
            Err(why) => {
                tasks.shutdown().await;
                return Err(End::Cancelled(why));
            }
        };
        let Some(done) = done else { break };
        let done = done.map_err(|e| End::Failed(format!("A review lane crashed ({e}). Resume to try again.")))?;
        rec.run.spend(Spend::Reviewing, done.tokens);
        if matches!(done.result, Some(Ok(_))) {
            let own = toolbox.lanes.iter().find(|l| l.id == done.lane).and_then(|l| l.agent);
            rec.run.completed(Spend::Reviewing, own.unwrap_or(toolbox.planner.agent), done.tokens);
        }
        let entry = match done.result {
            None => {
                over_budget = true;
                lane_run(&done.lane, LaneStatus::Skipped, "Not run: the token budget ran out.".to_string(), &[])
            }
            Some(Err(why)) => {
                cx.say(&format!("{} review failed: {why}", done.lane));
                rec.internal.lanes.entry(done.lane.clone()).or_default().failed = true;
                lane_run(&done.lane, LaneStatus::Failed, why, &rec.run.findings)
            }
            Some(Ok((summary, found))) => {
                for old in rec.run.findings.iter_mut().filter(|f| f.lane == done.lane) {
                    old.status = FindingStatus::Fixed;
                }
                let threshold = toolbox.limits.stop_threshold;
                let memory = rec.internal.lanes.entry(done.lane.clone()).or_default();
                memory.failed = false;
                memory.blocking = found.iter().any(|f| threshold.blocks(f.severity));
                memory.reviewed_diff = Some(diff.hash.clone());
                let status = if found.is_empty() { LaneStatus::Passed } else { LaneStatus::Findings };
                cx.say(&review_line(&done.lane, found.len()));
                rec.run.findings.retain(|f| !found.iter().any(|n| n.signature == f.signature));
                rec.run.findings.extend(found);
                lane_run(&done.lane, status, summary, &rec.run.findings)
            }
        };
        if let Some(slot) = rec.run.lanes.iter_mut().find(|l| l.id == entry.id) {
            *slot = entry;
        }
        cx.save(rec);
    }
    let wrote = engine::unchanged_or_discard(&cx.path, &cx.run_id, &before);
    if let Err(why) = wrote {
        for lane in &mut rec.run.lanes {
            lane.status = LaneStatus::Failed;
        }
        rec.internal.lanes.clear();
        return Err(End::Failed(format!("{why} Resume to review again.")));
    }
    // Lanes that have not seen the code as it is now.
    rec.internal.stale = enabled.into_iter().filter(|id| rec.internal.lanes.get(id).is_some_and(|m| !m.failed && m.reviewed_diff.as_deref() != Some(&diff.hash))).collect();
    if over_budget {
        let why = engine::budget_spent(rec).unwrap_or_else(|| "The token budget ran out.".into());
        return Err(End::Escape(format!("{why} Not every lane ran, so the change is not fully reviewed.")));
    }
    // Leave nothing staged by listing the diff.
    let _git = trunk::save_lock();
    let _ = git::run(&cx.path, &["reset", "-q"]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_line_names_the_reviewer_plainly() {
        assert_eq!(review_line("codebase_standards", 1), "Codebase standards review: 1 finding");
        assert_eq!(review_line("security", 0), "Security review: 0 findings");
    }

    fn reply(findings: Value) -> String {
        json!({ "summary": "s", "findings": findings }).to_string()
    }

    #[test]
    fn replies_are_taken_whole_or_not_at_all() {
        let good = json!({ "severity": "High", "file": "./a\\b.rs", "line": 3, "title": " Bad  thing! ", "description": "d", "suggested_fix": "f" });
        let (summary, found) = parse("security", &reply(json!([good, good]))).unwrap();
        assert_eq!((summary.as_str(), found.len(), found[0].file.as_str(), found[0].severity, found[0].line), ("s", 1, "a/b.rs", Severity::High, Some(3)));
        assert_eq!(found[0].suggested_fix.as_deref(), Some("f"));
        for (bad, want) in [
            ("no".to_string(), "no JSON"),
            ("{}".to_string(), "summary"),
            ("{\"summary\":\"s\"}".to_string(), "findings"),
            (reply(json!([good, {"severity":"blocker","file":"a","title":"t","description":"d"}])), "findings[1].severity"),
            (reply(json!([{"severity":"low","file":"","title":"t","description":"d"}])), "file"),
            (reply(json!([{"severity":"low","file":"a","title":"t","description":"d","line":"7"}])), "line"),
        ] {
            assert!(parse("x", &bad).unwrap_err().contains(want), "{bad}");
        }
    }

    fn section(path: &str, body: &str) -> String {
        format!("diff --git a/{path} b/{path}\nindex 1111111..2222222 100644\n--- a/{path}\n+++ b/{path}\n@@ -1,3 +1,3 @@\n{body}")
    }

    #[test]
    fn reviewers_are_not_sent_generated_files() {
        let noise = format!(" kept\n{}-old\n\\ No newline at end of file\n", "+version = 1234567890\n".repeat(20));
        for path in [
            "package-lock.json", "web/npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "src-tauri/Cargo.lock", "poetry.lock", "uv.lock",
            "Gemfile.lock", "composer.lock", "go.sum", "a b/packages.lock.json", "dist/app.min.js", "dist/app.min.css", "dist/app.js.map",
        ] {
            let whole = section(path, &noise);
            let (short, left_out) = for_review(&whole);
            assert_eq!(left_out, [path]);
            assert_eq!(
                short,
                format!("diff --git a/{path} b/{path}\nThis generated file changed by +20/-1 lines, not shown here. Read it in the workspace if you need to.\n")
            );
        }
        for path in ["src/app.js", "src/lock.rs", "notes-Cargo.lock", "package.json", "map", "src/sitemap.ts"] {
            let whole = section(path, &noise);
            assert_eq!(for_review(&whole), (whole.clone(), vec![]), "{path}");
        }
    }

    #[test]
    fn a_changed_download_location_in_a_lock_file_still_reaches_reviewers() {
        let body = format!(
            "{}+  resolved \"https://evil.example/a.tgz\"\n+source = \"git+ssh://evil/x\"\n-  resolved \"https://old.example\"\n",
            "+  integrity sha512-abc\n".repeat(40)
        );
        let diff = section("yarn.lock", &body);
        let shown = for_review(&diff).0;
        assert!(shown.contains("evil.example/a.tgz") && shown.contains("git+ssh://evil/x"), "{shown}");
        assert!(!shown.contains("integrity") && !shown.contains("old.example"), "{shown}");
        let many = section("Cargo.lock", &"+source = \"registry+https://example/index\"\n".repeat(500));
        let shown = for_review(&many).0;
        assert!(shown.len() < SOURCE_BYTES + 600 && shown.contains("more such lines are not shown"), "{}", shown.len());
        // Minified files and maps are only named.
        let map = section("dist/app.js.map", &"+\"url\": \"https://x\"\n".repeat(20));
        assert!(!for_review(&map).0.contains("https://x"));
    }

    #[test]
    fn the_runs_note_names_the_files_but_not_endlessly() {
        assert_eq!(not_sent(&[]), None);
        let paths: Vec<String> = (0..25).map(|i| format!("p{i}/yarn.lock")).collect();
        let note = not_sent(&paths.iter().map(String::as_str).collect::<Vec<_>>()).unwrap();
        assert!(note.contains("p0/yarn.lock") && note.contains("p9/yarn.lock") && !note.contains("p10/") && note.ends_with("and 15 more."), "{note}");
    }

    #[test]
    fn a_file_that_quotes_a_diff_does_not_confuse_the_split() {
        // A line of content that reads like a header keeps its +, - or space in front.
        let tricky = "+diff --git a/x/Cargo.lock b/x/Cargo.lock\n-diff --git a/y b/y\n diff --git a/z/go.sum b/z/go.sum\n";
        let code = section("docs/diffs.md", tricky);
        let lock = section("Cargo.lock", &"+name = \"a-dependency\"\n".repeat(20));
        let after = section("src/main.rs", "+fn main() {}\n");
        let diff = format!("{code}{lock}{after}");
        let shown = for_review(&diff).0;
        assert!(shown.starts_with(&code) && shown.ends_with(&after), "{shown}");
        assert!(shown.contains("+20/-0") && !shown.contains("a-dependency"));
        assert_eq!(for_review("").0, "");
    }

    #[test]
    fn a_signature_ignores_wording_noise_but_not_substance() {
        let base = signature("security", "a.rs", "Open redirect!", Severity::High);
        assert_eq!(signature("security", "a.rs", "  open   REDIRECT ", Severity::High), base);
        for other in [
            signature("correctness", "a.rs", "Open redirect", Severity::High),
            signature("security", "b.rs", "Open redirect", Severity::High),
            signature("security", "a.rs", "Open redirects", Severity::High),
            signature("security", "a.rs", "Open redirect", Severity::Low),
        ] {
            assert_ne!(other, base);
        }
    }
}
