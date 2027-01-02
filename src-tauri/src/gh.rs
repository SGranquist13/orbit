//! GitHub via the `gh` CLI (uses the user's existing `gh auth`).

use serde::Serialize;
use serde_json::Value;
use std::path::Path;

fn gh(cwd: &Path, args: &[&str]) -> anyhow::Result<String> {
    crate::git::exec("gh", cwd, args)
}

/// What the UI shows when `gh` fails, from what it printed: a short reason, never the command line.
/// Callers match on gh's own wording ("no pull requests found", "already exists"), so an unknown
/// failure keeps its last line.
pub(crate) fn problem(printed: &str) -> String {
    let text = printed.trim();
    let lower = text.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    // ssh or docker could not reach the target, which says nothing about GitHub.
    if has(&["ssh: ", "permission denied (publickey", "docker daemon", "no such container"]) {
        return text.into();
    }
    let last = text.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or_default();
    let last = last.strip_prefix("gh: ").unwrap_or(last);
    if has(&["gh auth login", "not logged", "http 401", "bad credentials"]) {
        "GitHub CLI is not signed in. Run `gh auth login` in a terminal.".into()
    } else if has(&["no git remotes", "none of the git remotes", "not a github", "no github remote"]) {
        "No GitHub remote found for this repo".into()
    } else if has(&["error connecting to", "dial tcp", "no such host", "could not resolve host", "connection refused", "connection reset", "i/o timeout", "tls handshake", "network is unreachable"]) {
        "Couldn't reach GitHub. Check your network connection.".into()
    } else if has(&["command not found", "gh: not found"]) {
        crate::git::not_installed("gh")
    } else if has(&["rate limit"]) {
        last.into()
    } else if has(&["http 403", "http 404", "saml enforcement", "resource not accessible", "could not resolve to a repository", "could not resolve to a pullrequest"]) {
        "GitHub says you don't have access to this, or it doesn't exist.".into()
    } else if last.is_empty() {
        "GitHub CLI failed without saying why.".into()
    } else {
        last.into()
    }
}

/// The same for errors in a GraphQL reply.
pub(crate) fn graphql_problem(errors: &[Value]) -> String {
    problem(errors.first().and_then(|e| e["message"].as_str()).unwrap_or_default())
}

/// Starts a `gh` command that needs its own pipes, saying plainly when gh is missing.
pub(crate) fn spawn(cmd: &mut std::process::Command) -> anyhow::Result<std::process::Child> {
    crate::agent::process::spawn_std(cmd).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => anyhow::anyhow!(crate::git::not_installed("gh")),
        _ => anyhow::anyhow!("Couldn't start GitHub CLI: {e}"),
    })
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Checks {
    pub passed: u32,
    pub failed: u32,
    pub pending: u32,
    pub failing: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrStatus {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// OPEN | CLOSED | MERGED
    pub state: String,
    pub merged_at: Option<i64>,
    pub created_at: Option<i64>,
    pub is_draft: bool,
    /// MERGEABLE | CONFLICTING | UNKNOWN
    pub mergeable: String,
    /// APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | ""
    pub review_decision: String,
    pub checks: Checks,
    /// The branch the PR targets.
    pub base_ref: String,
    /// Everyone asked for a review, and everyone who gave one.
    pub reviewers: Vec<Reviewer>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    /// A username, or a team's slug.
    pub login: String,
    /// waiting | approved | changes | commented
    pub state: &'static str,
    /// The commit their standing review was given on.
    #[serde(skip)]
    pub commit: Option<String>,
}

const PR_FIELDS: &str = "number,title,url,state,mergedAt,createdAt,isDraft,mergeable,reviewDecision,statusCheckRollup,baseRefName,author,reviews";
/// Separate from PR_FIELDS: GitHub refuses it to sign-ins that may not read an organisation's teams.
const REQUESTS_FIELD: &str = "reviewRequests";

/// The PR for `branch`, or None if there isn't one.
pub fn pr_status(worktree: &Path, branch: &str) -> anyhow::Result<Option<PrStatus>> {
    let missing = |e: &anyhow::Error| e.to_string().contains("no pull requests found");
    let full = gh(worktree, &["pr", "view", branch, "--json", &format!("{PR_FIELDS},{REQUESTS_FIELD}")]);
    let out = match full {
        Err(e) if !missing(&e) && requests_refused(&e.to_string()) => gh(worktree, &["pr", "view", branch, "--json", PR_FIELDS]),
        other => other,
    };
    match out {
        Ok(out) => Ok(Some(parse_pr(&serde_json::from_str(&out)?))),
        Err(e) if missing(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

/// Whether GitHub refused only for want of access, so the PR may still load without its review requests.
fn requests_refused(problem: &str) -> bool {
    ["scope", "don't have access", "not accessible"].iter().any(|s| problem.contains(s))
}

/// Exact GitHub head, used to ensure local review anchors match the published commit.
pub fn review_target(worktree: &Path, branch: &str) -> anyhow::Result<(u64, String)> {
    let out = gh(worktree, &["pr", "view", branch, "--json", "number,headRefOid,state"])?;
    let v: Value = serde_json::from_str(&out)?;
    anyhow::ensure!(v["state"] == "OPEN", "Review requires an open pull request");
    let number = v["number"].as_u64().ok_or_else(|| anyhow::anyhow!("PR has no number"))?;
    let head = v["headRefOid"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| anyhow::anyhow!("PR has no head SHA"))?;
    Ok((number, head.to_string()))
}

pub fn review_payload(review: &crate::review::Review) -> Value {
    serde_json::json!({
        "commit_id": review.head_sha,
        "event": "COMMENT",
        "body": review.summary,
        "comments": review.findings.iter().map(|f| serde_json::json!({
            "path": f.path, "line": f.line, "side": "RIGHT",
            "body": format!("**{}: {}**\n\n{}", f.severity, f.title, f.body)
        })).collect::<Vec<_>>()
    })
}

pub fn post_review(worktree: &Path, review: &crate::review::Review) -> anyhow::Result<()> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let (number, head) = review_target(worktree, &review.pr_number.to_string())?;
    anyhow::ensure!(number == review.pr_number && head == review.head_sha, "The PR head changed; run a new review before posting");
    let endpoint = format!("repos/{{owner}}/{{repo}}/pulls/{number}/reviews");
    let mut cmd = Command::new("gh");
    cmd.args(["api", "--method", "POST", &endpoint, "--input", "-"]).current_dir(worktree)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
    let mut child = spawn(&mut cmd)?;
    let payload = serde_json::to_vec(&review_payload(review))?;
    let written = child.stdin.take().ok_or_else(|| anyhow::anyhow!("gh stdin unavailable"))?.write_all(&payload);
    let out = child.wait_with_output()?;
    written?;
    anyhow::ensure!(out.status.success(), "GitHub review failed: {}", problem(&String::from_utf8_lossy(&out.stderr)));
    Ok(())
}

/// Arguments for `gh pr merge`. The local branch is held by a worktree, so `--delete-branch` is
/// never used; the remote ref is deleted separately (see `merge`).
pub(crate) fn merge_args(number: u64, method: &str) -> anyhow::Result<Vec<String>> {
    let flag = match method {
        "squash" | "merge" | "rebase" => format!("--{method}"),
        other => anyhow::bail!("unknown merge method {other}"),
    };
    Ok(vec!["pr".into(), "merge".into(), number.to_string(), flag])
}

/// Merges the PR with `method`; optionally deletes the remote branch afterwards (best effort:
/// the repo may already auto-delete head branches).
pub fn merge(worktree: &Path, number: u64, method: &str, delete_remote_branch: Option<&str>) -> anyhow::Result<()> {
    let args = merge_args(number, method)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    gh(worktree, &args)?;
    if let Some(branch) = delete_remote_branch {
        let endpoint = format!("repos/{{owner}}/{{repo}}/git/refs/heads/{branch}");
        let _ = gh(worktree, &["api", "-X", "DELETE", &endpoint]);
    }
    Ok(())
}

pub fn mark_ready(worktree: &Path, number: u64) -> anyhow::Result<()> {
    gh(worktree, &["pr", "ready", &number.to_string()])?;
    Ok(())
}

fn parse_pr(v: &Value) -> PrStatus {
    let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
    let time = |k: &str| v[k].as_str().and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok()).map(|at| at.timestamp_millis());
    PrStatus {
        number: v["number"].as_u64().unwrap_or_default(),
        title: s("title"),
        url: s("url"),
        state: s("state"),
        merged_at: time("mergedAt"),
        created_at: time("createdAt"),
        is_draft: v["isDraft"].as_bool().unwrap_or(false),
        mergeable: s("mergeable"),
        review_decision: s("reviewDecision"),
        checks: summarize_checks(&v["statusCheckRollup"]),
        base_ref: s("baseRefName"),
        reviewers: reviewers(v),
    }
}

/// Each person's standing review. A later plain comment does not undo an approval or a request for changes,
/// a dismissal does, and asking someone again makes them waiting.
fn reviewers(pr: &Value) -> Vec<Reviewer> {
    let mut out: Vec<Reviewer> = vec![];
    let mut set = |login: &str, state: &'static str, commit: Option<String>| {
        if login.is_empty() || pr["author"]["login"] == login { return; }
        match out.iter_mut().find(|r| r.login == login) {
            Some(r) => (r.state, r.commit) = (state, commit),
            None => out.push(Reviewer { login: login.into(), state, commit }),
        }
    };
    let mut opinion = std::collections::HashSet::new();
    for r in pr["reviews"].as_array().into_iter().flatten() {
        let login = r["author"]["login"].as_str().unwrap_or_default();
        let state = match r["state"].as_str().unwrap_or_default() {
            "APPROVED" => "approved",
            "CHANGES_REQUESTED" => "changes",
            "DISMISSED" => "commented",
            // A comment leaves an earlier approval where it was, on the commit it was given on.
            "COMMENTED" if opinion.contains(login) => continue,
            "COMMENTED" => "commented",
            _ => continue, // your own unsent review
        };
        opinion.insert(login);
        set(login, state, r["commit"]["oid"].as_str().map(str::to_string));
    }
    for r in pr["reviewRequests"].as_array().into_iter().flatten() {
        set(r["login"].as_str().or(r["slug"].as_str()).or(r["name"].as_str()).unwrap_or_default(), "waiting", None);
    }
    out
}

/// Opens a PR for `head` against `base`; returns its number and URL.
pub fn pr_create(worktree: &Path, base: &str, head: &str, title: &str, body: &str) -> anyhow::Result<(u64, String)> {
    let url = gh(worktree, &["pr", "create", "--base", base, "--head", head, "--title", title, "--body", body])?;
    let url = url.lines().rev().find(|l| l.contains("/pull/")).unwrap_or_default().trim().to_string();
    let number = url.rsplit('/').next().and_then(|n| n.parse().ok()).ok_or_else(|| anyhow::anyhow!("gh pr create returned no PR URL: {url}"))?;
    Ok((number, url))
}

/// Retargets an open PR.
pub fn pr_set_base(worktree: &Path, number: u64, base: &str) -> anyhow::Result<()> {
    gh(worktree, &["pr", "edit", &number.to_string(), "--base", base])?;
    Ok(())
}

pub fn pr_set_body(worktree: &Path, number: u64, body: &str) -> anyhow::Result<()> {
    gh(worktree, &["pr", "edit", &number.to_string(), "--body", body])?;
    Ok(())
}

pub fn pr_close(worktree: &Path, number: u64) -> anyhow::Result<()> {
    gh(worktree, &["pr", "close", &number.to_string()])?;
    Ok(())
}

/// Rollup items are either CheckRuns (`status`/`conclusion`) or StatusContexts (`state`).
pub(crate) fn summarize_checks(rollup: &Value) -> Checks {
    let mut c = Checks::default();
    for item in rollup.as_array().into_iter().flatten() {
        let name = item["name"].as_str().or(item["context"].as_str()).unwrap_or("check").to_string();
        let verdict = match item["__typename"].as_str() {
            Some("StatusContext") => item["state"].as_str().unwrap_or_default(),
            _ if item["status"] != "COMPLETED" => "PENDING",
            _ => item["conclusion"].as_str().unwrap_or_default(),
        };
        match verdict {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => c.passed += 1,
            "PENDING" | "EXPECTED" | "QUEUED" | "IN_PROGRESS" | "" => c.pending += 1,
            _ => {
                c.failed += 1;
                c.failing.push(name);
            }
        }
    }
    c
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub labels: Vec<String>,
    pub author: String,
    pub updated_at: String,
    pub comments: u32,
}

const ISSUE_FIELDS: &str = "number,title,url,state,labels,author,updatedAt,comments";

/// Open issues of the repo at `repo_path`. Errors starting with "No GitHub remote" mean
/// the repo isn't on GitHub (or `gh` can't tell which repo it is).
pub fn list_issues(repo_path: &Path) -> anyhow::Result<Vec<Issue>> {
    parse_issues(&gh(repo_path, &["issue", "list", "--state", "open", "--limit", "100", "--json", ISSUE_FIELDS])?)
}

/// The URL of issue `number` in the repo at `cwd`.
pub fn issue_url(cwd: &Path, number: i64) -> anyhow::Result<String> {
    let out = gh(cwd, &["issue", "view", &number.to_string(), "--json", "url"])?;
    let v: Value = serde_json::from_str(&out)?;
    v["url"].as_str().map(str::to_string).ok_or_else(|| anyhow::anyhow!("gh returned no url for issue #{number}"))
}

fn parse_issues(json: &str) -> anyhow::Result<Vec<Issue>> {
    let v: Value = serde_json::from_str(json)?;
    Ok(v.as_array().into_iter().flatten().map(parse_issue).collect())
}

fn parse_issue(v: &Value) -> Issue {
    let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
    Issue {
        number: v["number"].as_u64().unwrap_or_default(),
        title: s("title"),
        url: s("url"),
        state: s("state"),
        labels: v["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|l| l["name"].as_str().or(l.as_str()))
            .map(str::to_string)
            .collect(),
        // Deleted accounts come back as null or with an empty login.
        author: v["author"]["login"].as_str().filter(|a| !a.is_empty()).unwrap_or("ghost").to_string(),
        updated_at: s("updatedAt"),
        // `comments` is an array of comment objects (or a bare count in other output).
        comments: v["comments"].as_array().map(|a| a.len() as u32).or(v["comments"].as_u64().map(|n| n as u32)).unwrap_or(0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn failures_read_as_a_short_reason() {
        let cases = [
            ("To get started with GitHub CLI, please run:  gh auth login", "not signed in"),
            ("gh: Bad credentials (HTTP 401)", "not signed in"),
            ("error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com", "Couldn't reach GitHub"),
            ("gh: Resource not accessible by personal access token (HTTP 403)", "don't have access"),
            ("GraphQL: Could not resolve to a Repository with the name 'a/b'. (repository)", "don't have access"),
            ("no git remotes found", "No GitHub remote"),
            ("bash: gh: command not found", "not installed"),
            ("gh: API rate limit exceeded for user ID 1. (HTTP 403)", "rate limit"),
        ];
        for (printed, shown) in cases {
            assert!(problem(printed).contains(shown), "{printed} -> {}", problem(printed));
        }
        assert_eq!(problem("some detail\ngh: Something odd happened\n"), "Something odd happened");
        assert_eq!(problem("no pull requests found for branch \"x\""), "no pull requests found for branch \"x\"");
        assert_eq!(problem("ssh: Could not resolve hostname box\nCheck the host"), "ssh: Could not resolve hostname box\nCheck the host");
        assert_eq!(problem(""), "GitHub CLI failed without saying why.");
    }

    #[test]
    fn review_payload_anchors_comments_to_commit() {
        let review = crate::review::Review {
            workspace_id: "w".into(), pr_number: 7, head_sha: "abc123".into(), created_at: 0,
            summary: "One issue".into(), findings: vec![crate::review::Finding {
                path: "src/a.rs".into(), line: 12, severity: "bug".into(), title: "Missing guard".into(), body: "Fails on empty input".into(),
            }],
        };
        assert_eq!(review_payload(&review), json!({"commit_id":"abc123","event":"COMMENT","body":"One issue",
            "comments":[{"path":"src/a.rs","line":12,"side":"RIGHT","body":"**bug: Missing guard**\n\nFails on empty input"}]}));
        let mut empty = review;
        empty.findings.clear();
        assert_eq!(review_payload(&empty)["comments"], json!([]));
    }

    #[test]
    fn rollup_mixed() {
        let c = summarize_checks(&json!([
            { "__typename": "CheckRun", "name": "build", "status": "COMPLETED", "conclusion": "SUCCESS" },
            { "__typename": "CheckRun", "name": "test", "status": "COMPLETED", "conclusion": "FAILURE" },
            { "__typename": "CheckRun", "name": "e2e", "status": "IN_PROGRESS", "conclusion": "" },
            { "__typename": "StatusContext", "context": "vercel", "state": "ERROR" },
            { "__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "SKIPPED" }
        ]));
        assert_eq!((c.passed, c.failed, c.pending), (2, 2, 1));
        assert_eq!(c.failing, ["test", "vercel"]);
    }

    #[test]
    fn merge_args_per_method() {
        assert_eq!(merge_args(7, "squash").unwrap(), ["pr", "merge", "7", "--squash"]);
        assert_eq!(merge_args(7, "merge").unwrap()[3], "--merge");
        assert_eq!(merge_args(7, "rebase").unwrap()[3], "--rebase");
        assert!(merge_args(7, "ff").is_err());
    }

    #[test]
    fn pr_fields() {
        let pr = parse_pr(&json!({
            "number": 42, "title": "feat: x", "url": "https://github.com/o/r/pull/42", "state": "OPEN",
            "isDraft": true, "mergeable": "MERGEABLE", "reviewDecision": "", "statusCheckRollup": []
        }));
        assert_eq!(pr.number, 42);
        assert_eq!(pr.merged_at, None);
        assert!(PR_FIELDS.split(',').any(|field| field == "mergedAt"));
        let merged = parse_pr(&json!({"state":"MERGED","mergedAt":"2025-01-01T00:00:00Z"}));
        assert_eq!(merged.merged_at, Some(1_735_689_600_000));
        assert!(pr.is_draft);
        assert_eq!(pr.checks, Checks::default());
    }

    #[test]
    fn reviewers_show_where_each_person_stands() {
        let review = |login: &str, state: &str| json!({ "author": { "login": login }, "state": state });
        let pr = parse_pr(&json!({
            "author": { "login": "me" },
            "reviews": [
                review("maya", "APPROVED"), review("maya", "COMMENTED"),
                review("sam", "CHANGES_REQUESTED"), review("sam", "APPROVED"),
                review("ana", "APPROVED"), review("ana", "DISMISSED"), review("ana", "COMMENTED"),
                review("lee", "CHANGES_REQUESTED"),
                review("me", "COMMENTED"), review("new", "PENDING"), { "author": null, "state": "APPROVED" }
            ],
            "reviewRequests": [{ "__typename": "User", "login": "lee" }, { "__typename": "Team", "name": "Core", "slug": "acme/core" }]
        }));
        let found: Vec<_> = pr.reviewers.iter().map(|r| (r.login.as_str(), r.state)).collect();
        assert_eq!(found, [("maya", "approved"), ("sam", "approved"), ("ana", "commented"), ("lee", "waiting"), ("acme/core", "waiting")]);
        assert!(parse_pr(&json!({})).reviewers.is_empty());
        let commented_later = parse_pr(&json!({ "reviews": [
            { "author": { "login": "maya" }, "state": "APPROVED", "commit": { "oid": "aaa" } },
            { "author": { "login": "maya" }, "state": "COMMENTED", "commit": { "oid": "bbb" } }
        ] }));
        assert_eq!(commented_later.reviewers[0].commit.as_deref(), Some("aaa"));
    }

    #[test]
    fn review_requests_are_dropped_only_when_access_is_refused() {
        assert!(requests_refused(&problem("GraphQL: Your token has not been granted the required scopes to execute this query.")));
        assert!(requests_refused(&problem("GraphQL: Resource not accessible by personal access token")));
        assert!(!requests_refused(&problem("error connecting to api.github.com")));
        assert!(!requests_refused(&problem("gh auth login")));
    }

    #[test]
    fn issues_parse() {
        let issues = parse_issues(
            r#"[
              {"number": 12, "title": "Crash on save", "url": "https://github.com/o/r/issues/12", "state": "OPEN",
               "labels": [{"name": "bug", "color": "d73a4a"}, {"name": "p1"}],
               "author": {"login": "ada"}, "updatedAt": "2026-05-01T10:00:00Z",
               "comments": [{"body": "a"}, {"body": "b"}]},
              {"number": 7, "title": "Odd one", "url": "u", "state": "OPEN", "labels": [], "author": null,
               "updatedAt": "2026-04-01T00:00:00Z", "comments": []},
              {"number": 3}
            ]"#,
        )
        .unwrap();
        assert_eq!(issues.len(), 3);
        assert_eq!(issues[0].labels, ["bug", "p1"]);
        assert_eq!((issues[0].author.as_str(), issues[0].comments, issues[0].updated_at.as_str()), ("ada", 2, "2026-05-01T10:00:00Z"));
        assert_eq!((issues[1].author.as_str(), issues[1].comments), ("ghost", 0));
        assert_eq!((issues[2].number, issues[2].title.as_str(), issues[2].labels.len()), (3, "", 0));
        assert!(parse_issues("[]").unwrap().is_empty());
        assert!(parse_issues("not json").is_err());
    }
}
