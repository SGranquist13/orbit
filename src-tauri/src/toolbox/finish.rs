//! What the user chooses on the completion card: commit, or open a draft PR through Ship.
use super::engine::{self, Message};
use super::prompts;
use super::runs::{Cancel, Claim, FindingStatus, Record, RunState};
use crate::{git, trunk, AppHandle, AppState};
use std::path::Path;

/// `feat: ...` or `fix: ...` from the task, or the task's first line as it is.
pub fn commit_message(task: &str, conventional: bool) -> String {
    let line = task.trim().lines().next().unwrap_or("toolbox changes").trim_end_matches('.').trim();
    let line: String = line.chars().take(66).collect();
    let lower = line.to_lowercase();
    let already = ["feat", "fix", "chore", "docs", "refactor", "test", "perf", "build", "ci", "style"]
        .iter()
        .any(|kind| lower.strip_prefix(kind).is_some_and(|rest| rest.starts_with(':') || rest.starts_with('(') || rest.starts_with("!:")));
    if !conventional || already {
        return line;
    }
    let kind = if ["fix", "bug", "repair"].iter().any(|w| lower.split(|c: char| !c.is_alphabetic()).next() == Some(w)) { "fix" } else { "feat" };
    // "Add x" becomes "add x", while "OAuth" and "API" keep their capitals.
    let mut chars = line.chars();
    let subject = match (chars.next(), chars.clone().next()) {
        (Some(first), Some(second)) if second.is_lowercase() || second == ' ' => first.to_lowercase().chain(chars).collect(),
        _ => line.clone(),
    };
    format!("{kind}: {subject}")
}

/// Folds the run's save points into one commit on its branch.
fn commit(path: &Path, base: &str, message: &str) -> anyhow::Result<String> {
    let _git = trunk::lock();
    trunk::squash_wip(path, base)?;
    git::run(path, &["add", "-A"])?;
    let staged = git::run(path, &["diff", "--cached", "--name-only"])?;
    if staged.is_empty() {
        anyhow::bail!("There is nothing left to commit: the work is already committed.");
    }
    // A real commit, so the repository's hooks and signing apply.
    git::run(path, &["commit", "-m", message])?;
    git::run(path, &["log", "-1", "--format=%h %s"])
}

pub async fn commit_local(state: &AppState, rec: &Record, text: Option<String>) -> Result<String, String> {
    let (ws, path) = engine::worktree(state, rec)?;
    let base = state.db().repo(&ws.repo_id).map_err(crate::err)?.base_branch;
    let message = text.unwrap_or_else(|| commit_message(&rec.run.task, rec.internal.toolbox.handoff.conventional_commits));
    let made = tauri::async_runtime::spawn_blocking(move || commit(&path, &base, &message))
        .await
        .map_err(crate::err)?
        .map_err(|e| format!("Could not commit: {e:#}. The changes are still in the run's workspace."))?;
    Ok(format!("Committed locally: {made}. Nothing was pushed; open a PR when you are ready."))
}

/// The plan and the review scorecard, for the PR description. `now` is the hash of the change as it
/// stands, so results for an earlier version are not passed off as current.
fn notes(rec: &Record, now: Option<&str>) -> String {
    let mut out = String::from("Open it as a draft. In the description, include the plan's summary and this review scorecard, without calling the change secure or verified.\n");
    if let Some(plan) = &rec.run.plan {
        out.push_str(&prompts::data("Plan summary", prompts::clip(&plan.summary, 2000)));
    }
    let current = |hash: &Option<String>| now.is_some() && hash.as_deref() == now;
    let tests = match &rec.run.tests {
        Some(t) if t.ok && !current(&rec.internal.tested) => "passed on an EARLIER version of the change, not on this one".to_string(),
        Some(t) if t.ok => "passed".to_string(),
        Some(t) => format!("FAILED: {}", t.command),
        None => "not run".to_string(),
    };
    out.push_str(&format!("Tests in the last run: {tests}.\n"));
    let mut earlier: Vec<&str> = rec.internal.lanes.iter().filter(|(_, m)| m.reviewed_diff.is_some() && !current(&m.reviewed_diff)).map(|(id, _)| id.as_str()).collect();
    earlier.sort_unstable();
    if !earlier.is_empty() {
        out.push_str(&format!("These reviews were of an EARLIER version of the change, so say so in the description: {}.\n", earlier.join(", ")));
    }
    for lane in &rec.run.lanes {
        let c = &lane.counts;
        out.push_str(&format!("{}: {:?}, {} critical, {} high, {} medium, {} low, {} nit\n", lane.id, lane.status, c.critical, c.high, c.medium, c.low, c.nit));
    }
    let open: Vec<String> = rec.run.findings.iter().filter(|f| f.status == FindingStatus::Open).take(30).map(|f| format!("{:?} {}: {}", f.severity, f.file, f.title)).collect();
    if !open.is_empty() {
        out.push_str(&prompts::data("Open findings", &open.join("\n")));
    }
    out
}

/// The first pull request link in the agent's answer.
pub fn pr_url(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || "()[]<>\"'`".contains(c))
        .map(|word| word.trim_end_matches(['.', ',', ':', ';', '*']))
        .find(|word| {
            let parts: Vec<&str> = word.strip_prefix("https://").map(|w| w.split('/').collect()).unwrap_or_default();
            parts.len() >= 5 && parts[parts.len() - 2] == "pull" && parts[parts.len() - 1].parse::<u64>().is_ok()
        })
        .map(String::from)
}

/// Orbit's Ship path: the check gate and save-point squash, then the `shipkit:ship` skill.
/// Ahead of the run's own summary when opening its PR did not work, so the summary stays.
const BEFORE: &str = "\n\nBefore that: ";

pub const OPENING: &str = "Opening a draft PR...";

/// What happened to the PR, followed by what the run said before the first attempt at one, which
/// `reason` either is or carries.
pub fn shipping_reason(what: &str, reason: Option<&str>) -> String {
    let summary = reason.map(|r| r.split_once(BEFORE).map_or(r, |(_, summary)| summary)).filter(|s| *s != OPENING);
    match summary {
        Some(summary) => format!("{what}{BEFORE}{summary}"),
        None => what.to_string(),
    }
}

/// Unlike a stopped pass there is nothing to resume, and the push may already have happened.
fn shipping_cancelled(why: Cancel) -> String {
    let what = match why {
        Cancel::TookOver => "You took the chat over while the draft PR was being opened.",
        Cancel::Untrusted => "The project is no longer trusted, so opening the draft PR was stopped.",
        Cancel::Stopped | Cancel::OutOfTime | Cancel::OverBudget => "You stopped opening the draft PR.",
    };
    format!("{what} The branch or the PR may already exist: check GitHub before trying again.")
}

pub async fn draft_pr(app: AppHandle, state: AppState, claim: Claim, mut rec: Record, before: RunState) {
    let outcome = ship(&app, &state, &claim, &mut rec).await;
    rec.run.shipping = false;
    match outcome {
        Ok(url) => {
            rec.run.state = RunState::Complete;
            rec.run.reason = Some(format!("Draft PR opened: {url}"));
            rec.run.pr_url = Some(url);
        }
        Err(why) => {
            crate::diagnostics::note(&state.home, "ship failed");
            rec.run.state = before;
            rec.run.reason = Some(shipping_reason(&why, rec.run.reason.as_deref()));
        }
    }
    engine::settle(&app, &state, claim, rec);
}

async fn ship(app: &AppHandle, state: &AppState, claim: &Claim, rec: &mut Record) -> Result<String, String> {
    let mut cx = engine::context(app, state, claim.control.clone(), rec)?;
    let control = claim.control.clone();
    let prepared = tokio::select! {
        done = crate::trunk::prepare_ship_inner(app, state, &cx.workspace_id, false, true) => done?,
        why = control.stop_requested() => return Err(shipping_cancelled(why)),
    };
    if !prepared.ok {
        let command = prepared.checks.map(|c| c.command).unwrap_or_default();
        return Err(format!("No PR was opened: the check \"{}\" failed. Fix it in the run's workspace, then try again.", cx.masker.mask(&command)));
    }
    let now = engine::current_diff(&cx, rec).await.ok().map(|d| d.hash);
    let args = [prepared.notes.unwrap_or_default(), notes(rec, now.as_deref())].join("\n");
    let message = Message::Skill { id: "shipkit:ship", display: "Open a draft PR".into(), args };
    let turn = engine::turn(&mut cx, rec, message).await.map_err(|end| match end {
        engine::End::Cancelled(why) => shipping_cancelled(why),
        engine::End::Failed(why) | engine::End::Escape(why) => format!("No PR link: {why}"),
        engine::End::Handoff => String::new(),
    })?;
    pr_url(&turn.message).ok_or_else(|| "Ship finished without a PR link. Read its answer in the run's chat, then try again.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commit_messages_are_conventional_unless_turned_off() {
        for (task, want) in [
            ("Add token refresh.\nMore detail", "feat: add token refresh"),
            ("Fix the login loop", "fix: fix the login loop"),
            ("OAuth support", "feat: OAuth support"),
            ("docs: explain it", "docs: explain it"),
            ("feat(api)!: x", "feat(api)!: x"),
        ] {
            assert_eq!(commit_message(task, true), want);
        }
        assert_eq!(commit_message("Add x.", false), "Add x");
    }

    #[test]
    fn a_pr_link_is_found_in_prose() {
        assert_eq!(pr_url("Opened [the PR](https://github.com/o/r/pull/12).").as_deref(), Some("https://github.com/o/r/pull/12"));
        for text in ["https://github.com/o/r/pull/new/branch", "http://x/pull/1", "no link", "https://github.com/o/r/pulls"] {
            assert_eq!(pr_url(text), None, "{text}");
        }
    }
}
