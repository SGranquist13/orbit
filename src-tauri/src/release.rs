//! Release helper: cut a release of any repository Orbit manages. Detects the version files, proposes the
//! next version from conventional commits, drafts a changelog from the merged PRs (or the commit subjects),
//! and applies it: bump, `CHANGELOG.md`, a `chore(release)` commit and an annotated tag, then optionally
//! pushes and creates a GitHub release. Every outward step is a separate, explicit option.
//!
//! The local part runs in a throwaway detached worktree of the base branch under `trunk::lock()`, so the
//! user's checkout is never touched except for the final fast-forward of the base branch, and it refuses
//! to start when that checkout has uncommitted changes.
use crate::{git, AppState, CmdResult};
use anyhow::{bail, Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use crate::AppHandle;
use tauri::{Emitter, State};

/// Commits listed (and scanned for the bump) when the repo has no release tag yet.
const MAX_COMMITS: usize = 500;

// ---- versions ----

pub type Ver = (u64, u64, u64);

fn digits(s: &str) -> Option<u64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

/// `1.2.3` or `v1.2.3`; anything else (including prereleases) is not a release tag.
pub fn parse_ver(s: &str) -> Option<Ver> {
    let s = s.trim();
    let s = s.strip_prefix('v').unwrap_or(s);
    let mut it = s.split('.');
    let v = (digits(it.next()?)?, digits(it.next()?)?, digits(it.next()?)?);
    it.next().is_none().then_some(v)
}

pub fn fmt_ver(v: Ver) -> String {
    format!("{}.{}.{}", v.0, v.1, v.2)
}

/// A version the user may type: `1.2.3` with an optional `-prerelease` / `+build`, no `v`.
pub fn valid_version(s: &str) -> bool {
    if s.starts_with('v') {
        return false;
    }
    let (core, rest) = match s.find(['-', '+']) {
        Some(i) => (&s[..i], &s[i + 1..]),
        None => (s, "x"),
    };
    parse_ver(core).is_some() && !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Bump {
    Patch,
    Minor,
    Major,
}

pub fn bump(v: Ver, b: Bump) -> Ver {
    match b {
        Bump::Major => (v.0 + 1, 0, 0),
        Bump::Minor => (v.0, v.1 + 1, 0),
        Bump::Patch => (v.0, v.1, v.2 + 1),
    }
}

/// The highest semver tag (`v` prefix optional); prereleases and other tags are ignored.
pub fn latest_semver<'a>(tags: impl IntoIterator<Item = &'a str>) -> Option<(String, Ver)> {
    tags.into_iter().filter_map(|t| parse_ver(t).map(|v| (t.trim().to_string(), v))).max_by_key(|(_, v)| *v)
}

// ---- conventional commits ----

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Conv {
    /// `feat`, `fix`, ...; empty when the subject is not a conventional commit.
    pub kind: String,
    pub scope: Option<String>,
    pub breaking: bool,
    pub desc: String,
}

pub fn parse_conv(subject: &str) -> Conv {
    let plain = Conv { desc: subject.trim().to_string(), ..Default::default() };
    let Some(i) = subject.find(':') else { return plain };
    let mut head = &subject[..i];
    let breaking = head.ends_with('!');
    if breaking {
        head = &head[..head.len() - 1];
    }
    let (kind, scope) = match head.find('(') {
        Some(p) if head.ends_with(')') => (&head[..p], Some(head[p + 1..head.len() - 1].to_string())),
        Some(_) => return plain,
        None => (head, None),
    };
    if kind.is_empty() || !kind.bytes().all(|b| b.is_ascii_lowercase()) || scope.as_deref().is_some_and(|s| s.contains(' ')) {
        return plain;
    }
    Conv { kind: kind.to_string(), scope: scope.filter(|s| !s.is_empty()), breaking, desc: subject[i + 1..].trim().to_string() }
}

fn has_breaking_footer(body: &str) -> bool {
    body.lines().any(|l| l.starts_with("BREAKING CHANGE:") || l.starts_with("BREAKING-CHANGE:"))
}

/// The bump the commits ask for: breaking -> major (minor on 0.x), `feat` -> minor, anything else patch.
pub fn propose_bump(current: Ver, items: &[(String, String)]) -> Bump {
    let mut level = Bump::Patch;
    for (subject, body) in items {
        let c = parse_conv(subject);
        if c.breaking || has_breaking_footer(body) {
            return if current.0 == 0 { Bump::Minor } else { Bump::Major };
        }
        if c.kind == "feat" {
            level = Bump::Minor;
        }
    }
    level
}

// ---- version files ----

/// Files whose version is bumped, in priority order (the first one is the "current version").
const CANDIDATES: [(&str, &str); 6] = [
    ("package.json", "package.json"),
    ("Cargo.toml", "Cargo.toml"),
    ("src-tauri/Cargo.toml", "Cargo.toml"),
    ("src-tauri/tauri.conf.json", "tauri.conf.json"),
    ("pyproject.toml", "pyproject.toml"),
    ("VERSION", "VERSION"),
];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VersionFile {
    /// Repo-relative, forward slashes.
    pub path: String,
    pub kind: String,
    pub version: String,
}

/// Byte span of the string value of the top-level `"version"` key in a JSON document.
pub fn json_version_span(text: &str) -> Option<(usize, usize)> {
    let b = text.as_bytes();
    let (mut depth, mut i) = (0i32, 0usize);
    while i < b.len() {
        match b[i] {
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth -= 1,
            b'"' => {
                let start = i + 1;
                i += 1;
                while i < b.len() && b[i] != b'"' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                let end = i.min(b.len());
                if depth == 1 && &text[start..end] == "version" {
                    let mut j = end + 1;
                    while j < b.len() && b[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if b.get(j) == Some(&b':') {
                        j += 1;
                        while j < b.len() && b[j].is_ascii_whitespace() {
                            j += 1;
                        }
                        if b.get(j) == Some(&b'"') {
                            let vs = j + 1;
                            let mut k = vs;
                            while k < b.len() && b[k] != b'"' {
                                k += if b[k] == b'\\' { 2 } else { 1 };
                            }
                            return Some((vs, k.min(b.len())));
                        }
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// Byte span of the quoted value of `key = "..."` in the first of `sections` (in file order) that has it.
pub fn toml_span(text: &str, sections: &[&str], key: &str) -> Option<(usize, usize)> {
    let mut section = String::new();
    let mut off = 0usize;
    for line in text.split_inclusive('\n') {
        let t = line.trim();
        if t.starts_with('[') {
            section = if t.starts_with("[[") { t.to_string() } else { t.trim_start_matches('[').trim_end_matches(']').trim().to_string() };
        } else if sections.contains(&section.as_str()) {
            if let Some(rest) = t.strip_prefix(key) {
                let rest_off = off + (line.len() - line.trim_start().len()) + key.len();
                let after = rest.trim_start();
                if rest.starts_with(|c: char| c.is_whitespace() || c == '=') && after.starts_with('=') {
                    let v = after[1..].trim_start();
                    if let Some(q) = v.strip_prefix('"') {
                        let vstart = rest_off + (rest.len() - v.len()) + 1;
                        if let Some(len) = q.find('"') {
                            return Some((vstart, vstart + len));
                        }
                    }
                }
            }
        }
        off += line.len();
    }
    None
}

fn span_of(kind: &str, text: &str) -> Option<(usize, usize)> {
    match kind {
        "package.json" | "tauri.conf.json" => json_version_span(text),
        "Cargo.toml" => toml_span(text, &["package"], "version"),
        "pyproject.toml" => toml_span(text, &["project", "tool.poetry"], "version"),
        "VERSION" => {
            let start = text.len() - text.trim_start().len();
            let end = text.trim_end().len();
            (end > start).then_some((start, end))
        }
        _ => None,
    }
}

pub fn read_version(kind: &str, text: &str) -> Option<String> {
    let (s, e) = span_of(kind, text)?;
    let v = text[s..e].trim().trim_start_matches('v');
    (!v.is_empty()).then(|| v.to_string())
}

/// The file with only the version replaced, so formatting, comments and line endings survive.
pub fn write_version(kind: &str, text: &str, new: &str) -> Option<String> {
    let (s, e) = span_of(kind, text)?;
    Some(format!("{}{}{}", &text[..s], new, &text[e..]))
}

/// Sets the `version` of the `[[package]]` named `name` (still at `old`) in a Cargo.lock.
pub fn cargo_lock_set(lock: &str, name: &str, old: &str, new: &str) -> Option<String> {
    let mut in_pkg = false;
    let mut cur = String::new();
    let mut off = 0usize;
    for line in lock.split_inclusive('\n') {
        let t = line.trim();
        if t == "[[package]]" {
            in_pkg = true;
            cur.clear();
        } else if t.starts_with('[') {
            in_pkg = false;
        } else if in_pkg {
            if let Some(v) = t.strip_prefix("name = \"").and_then(|r| r.strip_suffix('"')) {
                cur = v.to_string();
            } else if cur == name && t == format!("version = \"{old}\"") {
                let s = off + line.find('"')? + 1;
                return Some(format!("{}{}{}", &lock[..s], new, &lock[s + old.len()..]));
            }
        }
        off += line.len();
    }
    None
}

pub fn detect_files(root: &Path) -> Vec<VersionFile> {
    CANDIDATES
        .iter()
        .filter_map(|(path, kind)| {
            let text = std::fs::read_to_string(root.join(path)).ok()?;
            Some(VersionFile { path: path.to_string(), kind: kind.to_string(), version: read_version(kind, &text)? })
        })
        .collect()
}

/// Writes `new` into every detected file (and the matching Cargo.lock entry); returns the paths changed.
fn write_files(root: &Path, files: &[VersionFile], new: &str) -> Result<Vec<String>> {
    let mut changed = Vec::new();
    for f in files {
        let p = root.join(&f.path);
        let text = std::fs::read_to_string(&p).with_context(|| format!("read {}", f.path))?;
        let out = write_version(&f.kind, &text, new).with_context(|| format!("{} has no version to update", f.path))?;
        if out != text {
            std::fs::write(&p, out).with_context(|| format!("write {}", f.path))?;
            changed.push(f.path.clone());
        }
        if f.kind == "Cargo.toml" {
            let name = toml_span(&text, &["package"], "name").map(|(s, e)| text[s..e].to_string());
            let dir = Path::new(&f.path).parent().filter(|d| !d.as_os_str().is_empty()).map(Path::to_path_buf).unwrap_or_default();
            for lock in [dir.join("Cargo.lock"), PathBuf::from("Cargo.lock")] {
                let Ok(lt) = std::fs::read_to_string(root.join(&lock)) else { continue };
                let Some(name) = &name else { break };
                if let Some(out) = cargo_lock_set(&lt, name, &f.version, new) {
                    std::fs::write(root.join(&lock), out).context("write Cargo.lock")?;
                    changed.push(lock.to_string_lossy().replace('\\', "/"));
                    break;
                }
            }
        }
    }
    Ok(changed)
}

// ---- changelog ----

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Change {
    pub title: String,
    pub number: Option<u64>,
    pub author: Option<String>,
    pub url: Option<String>,
    pub labels: Vec<String>,
    pub sha: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Section {
    Features,
    Fixes,
    Other,
}

pub fn section_of(c: &Change) -> Section {
    match parse_conv(&c.title).kind.as_str() {
        "feat" => return Section::Features,
        "fix" => return Section::Fixes,
        _ => {}
    }
    let has = |names: &[&str]| c.labels.iter().any(|l| names.contains(&l.to_lowercase().as_str()));
    if has(&["feature", "enhancement", "feat"]) {
        Section::Features
    } else if has(&["bug", "fix", "bugfix"]) {
        Section::Fixes
    } else {
        Section::Other
    }
}

fn line_for(c: &Change) -> String {
    let conv = parse_conv(&c.title);
    let mut text = match (&conv.kind.is_empty(), &conv.scope) {
        (true, _) => c.title.trim().to_string(),
        (false, Some(s)) => format!("{s}: {}", conv.desc),
        (false, None) => conv.desc.clone(),
    };
    if let Some(n) = c.number {
        text.push_str(&format!(" (#{n})"));
    } else if let Some(sha) = &c.sha {
        text.push_str(&format!(" ({})", &sha[..sha.len().min(7)]));
    }
    if let Some(a) = c.author.as_deref().filter(|a| !a.is_empty()) {
        text.push_str(&format!(" by @{a}"));
    }
    format!("- {text}")
}

/// Markdown grouped into Features, Fixes and Other changes (empty groups are left out).
pub fn render_notes(changes: &[Change]) -> String {
    let mut blocks = Vec::new();
    for (section, title) in [(Section::Features, "Features"), (Section::Fixes, "Fixes"), (Section::Other, "Other changes")] {
        let lines: Vec<String> = changes.iter().filter(|c| section_of(c) == section).map(line_for).collect();
        if !lines.is_empty() {
            blocks.push(format!("### {title}\n\n{}", lines.join("\n")));
        }
    }
    blocks.join("\n\n")
}

fn is_unreleased(line: &str) -> bool {
    let t = line.trim().to_lowercase();
    t.starts_with("##") && !t.starts_with("###") && t.trim_start_matches('#').trim().trim_matches(['[', ']']).trim() == "unreleased"
}

/// Hand-written notes under an `## Unreleased` heading, if any.
pub fn unreleased_body(changelog: &str) -> Option<String> {
    let lines: Vec<&str> = changelog.lines().collect();
    let i = lines.iter().position(|l| is_unreleased(l))?;
    let end = lines[i + 1..].iter().position(|l| l.starts_with("## ")).map_or(lines.len(), |p| i + 1 + p);
    let body = lines[i + 1..end].join("\n").trim().to_string();
    (!body.is_empty()).then_some(body)
}

/// Puts a `## <version> - <date>` section with `notes` into a changelog: below an empty `## Unreleased`
/// heading when there is one (its body is what the notes replace), else above the newest release, and a
/// new `# Changelog` when there is no file.
pub fn insert_notes(existing: Option<&str>, version: &str, date: &str, notes: &str) -> String {
    let heading = format!("## {version} - {date}");
    let section = format!("{heading}\n\n{}", notes.trim());
    let Some(text) = existing.filter(|t| !t.trim().is_empty()) else {
        return format!("# Changelog\n\n{section}\n");
    };
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = text.lines().collect();
    let (mut out, rest): (Vec<String>, Vec<&str>) = if let Some(i) = lines.iter().position(|l| is_unreleased(l)) {
        let end = lines[i + 1..].iter().position(|l| l.starts_with("## ")).map_or(lines.len(), |p| i + 1 + p);
        let mut head: Vec<String> = lines[..=i].iter().map(|s| s.to_string()).collect();
        head.push(String::new());
        (head, lines[end..].to_vec())
    } else if let Some(k) = lines.iter().position(|l| l.starts_with("## ")) {
        (lines[..k].iter().map(|s| s.to_string()).collect(), lines[k..].to_vec())
    } else {
        let mut head: Vec<String> = lines.iter().map(|s| s.to_string()).collect();
        while head.last().is_some_and(|l| l.trim().is_empty()) {
            head.pop();
        }
        head.push(String::new());
        (head, vec![])
    };
    out.extend(section.lines().map(String::from));
    if !rest.is_empty() {
        out.push(String::new());
        out.extend(rest.iter().map(|s| s.to_string()));
    }
    out.join(eol) + eol
}

// ---- gathering ----

#[derive(Debug, Clone, PartialEq)]
pub struct Commit {
    pub sha: String,
    pub subject: String,
    pub body: String,
}

pub fn parse_log(out: &str) -> Vec<Commit> {
    out.split('\x1e')
        .filter_map(|rec| {
            let rec = rec.trim_start_matches(['\n', '\r']);
            let mut p = rec.splitn(3, '\x1f');
            let (sha, subject, body) = (p.next()?.trim(), p.next()?.trim(), p.next().unwrap_or("").trim());
            (!sha.is_empty()).then(|| Commit { sha: sha.into(), subject: subject.into(), body: body.into() })
        })
        .collect()
}

/// Merged PRs from `gh pr list --json ...`, oldest first, only those merged after `after`.
pub fn parse_prs(v: &Value, after: Option<DateTime<Utc>>) -> Vec<Change> {
    let mut rows: Vec<(String, Change)> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let merged = p["mergedAt"].as_str().unwrap_or("").to_string();
            if let (Some(after), Ok(at)) = (after, DateTime::parse_from_rfc3339(&merged)) {
                if at.with_timezone(&Utc) <= after {
                    return None;
                }
            }
            Some((
                merged,
                Change {
                    title: p["title"].as_str()?.to_string(),
                    number: p["number"].as_u64(),
                    author: p["author"]["login"].as_str().map(String::from),
                    url: p["url"].as_str().map(String::from),
                    labels: p["labels"].as_array().into_iter().flatten().filter_map(|l| l["name"].as_str().map(String::from)).collect(),
                    sha: None,
                },
            ))
        })
        .collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows.into_iter().map(|(_, c)| c).collect()
}

fn is_release_commit(subject: &str) -> bool {
    let c = parse_conv(subject);
    c.kind == "chore" && c.scope.as_deref() == Some("release")
}

fn tags(repo: &Path) -> Vec<String> {
    git::run(repo, &["tag", "--list", "--sort=-v:refname"]).map(|o| o.lines().map(|l| l.trim().to_string()).collect()).unwrap_or_default()
}

fn commits_since(repo: &Path, base: &str, tag: Option<&str>) -> Vec<Commit> {
    let range = tag.map(|t| format!("refs/tags/{t}..{base}"));
    let max = MAX_COMMITS.to_string();
    let mut args = vec!["log", "--no-merges", "-n", &max, "--format=%H%x1f%s%x1f%b%x1e"];
    args.push(range.as_deref().unwrap_or(base));
    git::run_raw(repo, &args).map(|o| parse_log(&o)).unwrap_or_default()
}

fn tag_time(repo: &Path, tag: &str) -> Option<DateTime<Utc>> {
    let out = git::run(repo, &["log", "-1", "--format=%cI", &format!("refs/tags/{tag}^{{commit}}")]).ok()?;
    DateTime::parse_from_rfc3339(out.trim()).ok().map(|d| d.with_timezone(&Utc))
}

fn has_remote(repo: &Path) -> bool {
    git::run(repo, &["remote"]).map(|o| !o.trim().is_empty()).unwrap_or(false)
}

fn list_prs(repo: &Path, base: &str, since: Option<DateTime<Utc>>) -> Result<Vec<Change>> {
    let mut args = vec!["pr", "list", "--state", "merged", "--base", base, "--limit", "200", "--json", "number,title,author,labels,mergedAt,url"];
    let search = since.map(|d| format!("merged:>={}", d.format("%Y-%m-%d")));
    if let Some(s) = &search {
        args.push("--search");
        args.push(s);
    }
    let out = git::exec("gh", repo, &args)?;
    Ok(parse_prs(&serde_json::from_str(&out)?, since))
}

// ---- plan ----

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub repo_id: String,
    pub repo_name: String,
    pub base: String,
    pub last_tag: Option<String>,
    pub current_version: Option<String>,
    pub files: Vec<VersionFile>,
    pub commits: u32,
    pub prs: u32,
    /// Where `notes` came from: prs | commits | unreleased | none
    pub source: String,
    pub notes: String,
    pub bump: Bump,
    pub version: String,
    /// The base checkout has no uncommitted changes (a release refuses otherwise).
    pub clean: bool,
    pub has_remote: bool,
}

/// Everything the panel shows for `repo`. `use_gh` is off in tests (no network).
pub fn plan_for(repo: &Path, base: &str, use_gh: bool) -> Result<ReleaseInfo> {
    let all_tags = tags(repo);
    let last = latest_semver(all_tags.iter().map(String::as_str));
    let files = detect_files(repo);
    let current_version = files.first().map(|f| f.version.clone());
    let commits: Vec<Commit> = commits_since(repo, base, last.as_ref().map(|(t, _)| t.as_str())).into_iter().filter(|c| !is_release_commit(&c.subject)).collect();
    let remote = has_remote(repo);

    let since = last.as_ref().and_then(|(t, _)| tag_time(repo, t));
    let prs = if use_gh && remote {
        list_prs(repo, base, since).map_err(|e| eprintln!("release: gh pr list failed, using commit subjects: {e:#}")).unwrap_or_default()
    } else {
        vec![]
    };

    let from_commits: Vec<Change> = commits.iter().map(|c| Change { title: c.subject.clone(), sha: Some(c.sha.clone()), ..Default::default() }).collect();
    let (changes, mut source) = if prs.is_empty() { (from_commits, "commits") } else { (prs.clone(), "prs") };
    let mut notes = render_notes(&changes);
    if let Some(body) = std::fs::read_to_string(repo.join("CHANGELOG.md")).ok().and_then(|t| unreleased_body(&t)) {
        notes = body;
        source = "unreleased";
    } else if notes.is_empty() {
        source = "none";
    }

    let baseline = last.as_ref().map(|(_, v)| *v).or_else(|| current_version.as_deref().and_then(parse_ver)).unwrap_or((0, 0, 0));
    let mut items: Vec<(String, String)> = commits.iter().map(|c| (c.subject.clone(), c.body.clone())).collect();
    items.extend(prs.iter().map(|p| (p.title.clone(), String::new())));
    let level = propose_bump(baseline, &items);
    Ok(ReleaseInfo {
        repo_id: String::new(),
        repo_name: String::new(),
        base: base.to_string(),
        last_tag: last.map(|(t, _)| t),
        current_version,
        files,
        commits: commits.len() as u32,
        prs: prs.len() as u32,
        source: source.into(),
        notes,
        bump: level,
        version: fmt_ver(bump(baseline, level)),
        clean: git::is_clean(repo),
        has_remote: remote,
    })
}

// ---- apply ----

pub struct ApplyArgs<'a> {
    pub base: &'a str,
    pub version: &'a str,
    pub notes: &'a str,
    /// `YYYY-MM-DD`, written into the changelog heading.
    pub date: &'a str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub tag: String,
    pub commit: String,
    pub changed: Vec<String>,
}

/// The local half of a release: bump, changelog, commit, annotated tag, then the base branch moves to the
/// new commit. Callers hold `trunk::lock()`. Nothing is left behind on failure (tag and worktree are removed).
pub fn apply_local(repo: &Path, worktree_parent: &Path, a: &ApplyArgs) -> Result<Applied> {
    if !valid_version(a.version) {
        bail!("{} is not a valid version (expected like 1.2.3)", a.version);
    }
    if !git::is_clean(repo) {
        bail!("dirty: the base checkout has uncommitted changes; commit or stash them before releasing");
    }
    let tag = format!("v{}", a.version);
    if git::run(repo, &["rev-parse", "-q", "--verify", &format!("refs/tags/{tag}")]).is_ok() {
        bail!("The tag {tag} already exists");
    }
    let base_ref = format!("refs/heads/{}", a.base);
    let old_base = git::run(repo, &["rev-parse", "--verify", &base_ref]).with_context(|| format!("The base branch {} does not exist", a.base))?;

    std::fs::create_dir_all(worktree_parent)?;
    let wt = worktree_parent.join(format!("orbit-release-{}", uuid::Uuid::new_v4().simple()));
    git::run(repo, &["worktree", "add", "--detach", &wt.to_string_lossy(), &old_base])?;
    let result = (|| -> Result<Applied> {
        let files = detect_files(&wt);
        let mut changed = write_files(&wt, &files, a.version)?;
        let log = wt.join("CHANGELOG.md");
        let existing = std::fs::read_to_string(&log).ok();
        std::fs::write(&log, insert_notes(existing.as_deref(), a.version, a.date, a.notes)).context("write CHANGELOG.md")?;
        changed.push("CHANGELOG.md".into());
        git::run(&wt, &["add", "-A"])?;
        git::run(&wt, &["commit", "-q", "-m", &format!("chore(release): {tag}")])?;
        let commit = git::run(&wt, &["rev-parse", "HEAD"])?;
        git::run(&wt, &["tag", "-a", &tag, "-m", &tag, &commit])?;
        let moved = (|| -> Result<()> {
            // A checked-out base branch can only move by merging (the tree is clean, so this is a fast-forward).
            let on_base = git::run(repo, &["symbolic-ref", "-q", "--short", "HEAD"]).map(|b| b == a.base).unwrap_or(false);
            if on_base {
                git::run(repo, &["merge", "--ff-only", "-q", &commit])?;
            } else {
                git::run(repo, &["update-ref", &base_ref, &commit, &old_base])?;
            }
            Ok(())
        })();
        if let Err(e) = moved {
            let _ = git::run(repo, &["tag", "-d", &tag]);
            return Err(e.context("Could not move the base branch to the release commit"));
        }
        Ok(Applied { tag, commit, changed })
    })();
    if let Err(e) = git::remove_worktree(repo, &wt) {
        eprintln!("release: could not remove {}: {e:#}", wt.display());
    }
    result
}

fn push(repo: &Path, base: &str, tag: &str) -> Result<()> {
    git::run(repo, &["push", "--atomic", "origin", &format!("refs/heads/{base}"), &format!("refs/tags/{tag}")])?;
    Ok(())
}

fn github_release(repo: &Path, tag: &str, notes: &str, draft: bool) -> Result<String> {
    let file = std::env::temp_dir().join(format!("orbit-release-notes-{}.md", uuid::Uuid::new_v4().simple()));
    std::fs::write(&file, notes)?;
    let path = file.to_string_lossy().to_string();
    let mut args = vec!["release", "create", tag, "--title", tag, "--notes-file", &path, "--verify-tag"];
    if draft {
        args.push("--draft");
    }
    let out = git::exec("gh", repo, &args);
    let _ = std::fs::remove_file(&file);
    Ok(out?.lines().last().unwrap_or("").trim().to_string())
}

// ---- model polish ----

pub const POLISH_SYSTEM: &str = "You tidy release notes for a software release. Keep every item and every PR number and author; \
group related items, fix wording, remove noise. Never invent changes. Reply with Markdown only in the `notes` field.";

pub fn polish_schema() -> Value {
    json!({ "type": "object", "properties": { "notes": { "type": "string" } }, "required": ["notes"] })
}

pub fn polish_prompt(version: &str, notes: &str) -> String {
    format!("Release v{version}. Current draft notes:\n\n{}", notes.chars().take(12_000).collect::<String>())
}

// ---- commands ----

static IN_PROGRESS: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

struct Guard(String);
impl Guard {
    fn take(id: &str) -> Option<Guard> {
        IN_PROGRESS.lock().unwrap_or_else(|p| p.into_inner()).insert(id.to_string()).then(|| Guard(id.to_string()))
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        IN_PROGRESS.lock().unwrap_or_else(|p| p.into_inner()).remove(&self.0);
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReleaseOptions {
    pub push: bool,
    pub github_release: bool,
    pub draft: bool,
}

impl Default for ReleaseOptions {
    fn default() -> Self {
        ReleaseOptions { push: false, github_release: false, draft: true }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseResult {
    pub version: String,
    pub tag: String,
    pub commit: String,
    pub pushed: bool,
    pub release_url: Option<String>,
    pub draft: bool,
    /// The outward step that failed after the local release succeeded.
    pub error: Option<String>,
}

fn progress(app: &AppHandle, repo_id: &str, step: &str) {
    let _ = app.emit("release-progress", json!({ "repoId": repo_id, "step": step }));
}

/// The panel's data: last tag, commits/PRs since, version files, a proposed version and draft notes.
#[tauri::command]
pub async fn release_plan(state: State<'_, AppState>, repo_id: String) -> CmdResult<ReleaseInfo> {
    let repo = state.db().repo(&repo_id).map_err(crate::err)?;
    let path = PathBuf::from(&repo.path);
    let base = repo.base_branch.clone();
    let mut info = tauri::async_runtime::spawn_blocking(move || plan_for(&path, &base, true))
        .await
        .map_err(crate::err)?
        .map_err(crate::err)?;
    info.repo_id = repo.id;
    info.repo_name = repo.name;
    Ok(info)
}

/// Tidies the notes with the `ReleaseNotes` model task (Settings > Models; off by default).
#[tauri::command]
pub async fn release_polish(state: State<'_, AppState>, version: String, notes: String) -> CmdResult<String> {
    let state = state.inner().clone();
    let reply = crate::llm::complete_json(&state, crate::llm::Task::ReleaseNotes, POLISH_SYSTEM, &polish_prompt(&version, &notes), &polish_schema())
        .await
        .map_err(crate::err)?;
    let text = reply.as_ref().and_then(|r| r["notes"].as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    text.ok_or_else(|| "Release notes polishing is off or returned nothing (Settings > Models)".to_string())
}

/// Cuts the release. The local steps always run; pushing and the GitHub release only when asked for.
#[tauri::command]
pub async fn release_apply(app: AppHandle, state: State<'_, AppState>, repo_id: String, version: String, notes: String, options: ReleaseOptions) -> CmdResult<ReleaseResult> {
    if options.github_release && !options.push {
        return Err("A GitHub release needs the tag pushed first".into());
    }
    let repo = state.db().repo(&repo_id).map_err(crate::err)?;
    let _guard = Guard::take(&repo_id).ok_or("A release of this repository is already in progress")?;
    let path = PathBuf::from(&repo.path);
    let parent = std::env::temp_dir().join("orbit-release");
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();

    progress(&app, &repo_id, "Bumping versions, writing the changelog, committing and tagging");
    let applied = {
        let (path, base, version, notes) = (path.clone(), repo.base_branch.clone(), version.clone(), notes.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let _lock = crate::trunk::lock();
            apply_local(&path, &parent, &ApplyArgs { base: &base, version: &version, notes: &notes, date: &date })
        })
        .await
        .map_err(crate::err)?
        .map_err(crate::err)?
    };
    let mut result = ReleaseResult { version, tag: applied.tag.clone(), commit: applied.commit.clone(), pushed: false, release_url: None, draft: options.draft, error: None };

    if options.push {
        progress(&app, &repo_id, "Pushing the commit and tag");
        let (p, base, tag) = (path.clone(), repo.base_branch.clone(), applied.tag.clone());
        match tauri::async_runtime::spawn_blocking(move || push(&p, &base, &tag)).await.map_err(crate::err)? {
            Ok(()) => result.pushed = true,
            Err(e) => {
                result.error = Some(format!("Released locally as {}, but the push failed: {e:#}", applied.tag));
                return Ok(result);
            }
        }
    }
    if options.github_release {
        progress(&app, &repo_id, "Creating the GitHub release");
        let (p, tag, notes, draft) = (path, applied.tag.clone(), notes, options.draft);
        match tauri::async_runtime::spawn_blocking(move || github_release(&p, &tag, &notes, draft)).await.map_err(crate::err)? {
            Ok(url) => result.release_url = Some(url),
            Err(e) => result.error = Some(format!("Tagged and pushed {}, but creating the GitHub release failed: {e:#}", applied.tag)),
        }
    }
    progress(&app, &repo_id, "Done");
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn versions_parse_and_bump() {
        assert_eq!(parse_ver("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_ver("1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_ver("1.2"), None);
        assert_eq!(parse_ver("v1.2.3-rc1"), None);
        assert_eq!(parse_ver("1.2.3.4"), None);
        assert!(valid_version("1.2.3") && valid_version("1.2.3-rc.1") && valid_version("0.0.1+build5"));
        assert!(!valid_version("v1.2.3") && !valid_version("1.2") && !valid_version("1.2.3-") && !valid_version("1.2.3 x"));
        assert_eq!(bump((1, 2, 3), Bump::Major), (2, 0, 0));
        assert_eq!(bump((1, 2, 3), Bump::Minor), (1, 3, 0));
        assert_eq!(bump((1, 2, 3), Bump::Patch), (1, 2, 4));
        assert_eq!(latest_semver(["foo", "v1.9.0", "v1.10.0", "v2.0.0-rc1", "1.2.0"]), Some(("v1.10.0".to_string(), (1, 10, 0))));
        assert_eq!(latest_semver(["foo"]), None);
    }

    #[test]
    fn conventional_subjects() {
        let c = parse_conv("feat(ui)!: add panel");
        assert_eq!((c.kind.as_str(), c.scope.as_deref(), c.breaking, c.desc.as_str()), ("feat", Some("ui"), true, "add panel"));
        assert_eq!(parse_conv("fix: a bug").kind, "fix");
        assert_eq!(parse_conv("Update the readme: now").kind, "");
        assert_eq!(parse_conv("Merge pull request #3 from a/b").kind, "");
        assert_eq!(parse_conv("feat(a b): x").kind, "");
    }

    #[test]
    fn bump_rules() {
        let post = (1, 2, 0);
        let pre = (0, 4, 0);
        assert_eq!(propose_bump(post, &s(&[("fix: a", ""), ("docs: b", "")])), Bump::Patch);
        assert_eq!(propose_bump(post, &s(&[("fix: a", ""), ("feat: b", "")])), Bump::Minor);
        assert_eq!(propose_bump(post, &s(&[("feat!: b", "")])), Bump::Major);
        assert_eq!(propose_bump(post, &s(&[("fix: a", "text\n\nBREAKING CHANGE: gone")])), Bump::Major);
        assert_eq!(propose_bump(pre, &s(&[("feat!: b", "")])), Bump::Minor);
        assert_eq!(propose_bump(pre, &s(&[("fix: a", "BREAKING CHANGE: x")])), Bump::Minor);
        assert_eq!(propose_bump(pre, &s(&[("feat: b", "")])), Bump::Minor);
        assert_eq!(propose_bump(pre, &s(&[("chore: b", "")])), Bump::Patch);
        assert_eq!(propose_bump(pre, &[]), Bump::Patch);
    }

    const PKG: &str = "{\n    \"name\": \"x\",\n  \"scripts\": { \"version\": \"nope\" },\n\t\"version\":   \"1.2.0\" ,\n  \"deps\": {\"version\": \"9\"}\n}\n";

    #[test]
    fn json_version_round_trip_keeps_formatting() {
        assert_eq!(read_version("package.json", PKG).as_deref(), Some("1.2.0"));
        let out = write_version("package.json", PKG, "1.3.0").unwrap();
        assert_eq!(out, PKG.replace("\"1.2.0\"", "\"1.3.0\""));
        assert_eq!(read_version("package.json", "{\"a\": 1}"), None);
        assert_eq!(read_version("package.json", "{\"version\": 3}"), None);
    }

    const CARGO: &str = "# top\r\n[package]\r\nname = \"orbit\"\r\nversion   =  \"0.4.0\"  # keep\r\nedition = \"2021\"\r\n\r\n[dependencies]\r\nversion = \"9.9.9\"\r\n";

    #[test]
    fn toml_versions_per_section() {
        assert_eq!(read_version("Cargo.toml", CARGO).as_deref(), Some("0.4.0"));
        let out = write_version("Cargo.toml", CARGO, "0.5.0").unwrap();
        assert_eq!(out, CARGO.replace("\"0.4.0\"", "\"0.5.0\""));
        assert_eq!(read_version("Cargo.toml", "[package]\nname = \"a\"\nversion.workspace = true\n"), None);
        assert_eq!(read_version("Cargo.toml", "[dependencies]\nversion = \"1.0.0\"\n"), None);

        let py = "[build-system]\nrequires = []\n\n[project]\nname = \"a\"\nversion = \"2.0.1\"\n";
        assert_eq!(read_version("pyproject.toml", py).as_deref(), Some("2.0.1"));
        assert_eq!(write_version("pyproject.toml", py, "2.1.0").unwrap(), py.replace("2.0.1", "2.1.0"));
        let poetry = "[tool.poetry]\nname = \"a\"\nversion = '1.0.0'\n";
        assert_eq!(read_version("pyproject.toml", poetry), None);
        let poetry = "[tool.poetry]\nname = \"a\"\nversion = \"1.0.0\"\n";
        assert_eq!(read_version("pyproject.toml", poetry).as_deref(), Some("1.0.0"));
    }

    #[test]
    fn version_file_round_trip() {
        assert_eq!(read_version("VERSION", "1.4.2\n").as_deref(), Some("1.4.2"));
        assert_eq!(write_version("VERSION", "1.4.2\n", "1.5.0").unwrap(), "1.5.0\n");
        assert_eq!(write_version("VERSION", "v1.4.2\r\n", "1.5.0").unwrap(), "1.5.0\r\n".replace("1.5.0", "1.5.0"));
        assert_eq!(read_version("VERSION", "\n"), None);
    }

    #[test]
    fn cargo_lock_entry_is_updated() {
        let lock = "version = 4\n\n[[package]]\nname = \"orbit\"\nversion = \"0.4.0\"\ndependencies = [\"serde\"]\n\n[[package]]\nname = \"serde\"\nversion = \"0.4.0\"\n";
        let out = cargo_lock_set(lock, "orbit", "0.4.0", "0.5.0").unwrap();
        assert_eq!(out, "version = 4\n\n[[package]]\nname = \"orbit\"\nversion = \"0.5.0\"\ndependencies = [\"serde\"]\n\n[[package]]\nname = \"serde\"\nversion = \"0.4.0\"\n");
        assert!(cargo_lock_set(lock, "nope", "0.4.0", "0.5.0").is_none());
    }

    fn change(title: &str, number: Option<u64>, labels: &[&str]) -> Change {
        Change { title: title.into(), number, author: Some("sam".into()), labels: labels.iter().map(|l| l.to_string()).collect(), ..Default::default() }
    }

    #[test]
    fn notes_group_by_type_and_label() {
        let changes = vec![
            change("feat(ui): add panel", Some(3), &[]),
            change("fix: crash on start", Some(4), &[]),
            change("chore: bump deps", Some(5), &[]),
            change("Add dark mode", Some(6), &["enhancement"]),
            change("Stop the leak", Some(7), &["Bug"]),
            Change { title: "docs: readme".into(), sha: Some("abcdef0123".into()), ..Default::default() },
        ];
        assert_eq!(
            render_notes(&changes),
            "### Features\n\n- ui: add panel (#3) by @sam\n- Add dark mode (#6) by @sam\n\n### Fixes\n\n- crash on start (#4) by @sam\n- Stop the leak (#7) by @sam\n\n### Other changes\n\n- bump deps (#5) by @sam\n- readme (abcdef0)"
        );
        assert_eq!(render_notes(&[]), "");
    }

    #[test]
    fn prs_parse_filter_and_sort() {
        let v = json!([
            { "number": 2, "title": "fix: b", "author": { "login": "ann" }, "labels": [{ "name": "bug" }], "mergedAt": "2026-03-02T10:00:00Z", "url": "u2" },
            { "number": 1, "title": "feat: a", "author": { "login": "bob" }, "labels": [], "mergedAt": "2026-03-01T10:00:00Z", "url": "u1" },
            { "number": 0, "title": "feat: old", "author": null, "labels": [], "mergedAt": "2026-02-01T10:00:00Z", "url": "u0" }
        ]);
        let after = DateTime::parse_from_rfc3339("2026-02-15T00:00:00Z").unwrap().with_timezone(&Utc);
        let prs = parse_prs(&v, Some(after));
        assert_eq!(prs.iter().map(|p| p.number.unwrap()).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(prs[1].labels, vec!["bug"]);
        assert_eq!(parse_prs(&v, None).len(), 3);
    }

    #[test]
    fn notes_insert_into_changelogs() {
        let with_unreleased = "# Changelog\n\nIntro.\n\n## Unreleased\n\nHand written line.\n\n## 1.2.0 - 2026-01-01\n\n- old\n";
        assert_eq!(unreleased_body(with_unreleased).as_deref(), Some("Hand written line."));
        assert_eq!(
            insert_notes(Some(with_unreleased), "1.3.0", "2026-02-02", "### Features\n\n- new"),
            "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 1.3.0 - 2026-02-02\n\n### Features\n\n- new\n\n## 1.2.0 - 2026-01-01\n\n- old\n"
        );

        let without = "# Changelog\n\nIntro.\n\n## 1.2.0 - 2026-01-01\n\n- old\n";
        assert_eq!(unreleased_body(without), None);
        assert_eq!(
            insert_notes(Some(without), "1.3.0", "2026-02-02", "- new"),
            "# Changelog\n\nIntro.\n\n## 1.3.0 - 2026-02-02\n\n- new\n\n## 1.2.0 - 2026-01-01\n\n- old\n"
        );

        // Unreleased is the only section.
        assert_eq!(
            insert_notes(Some("# Changelog\n\n## [Unreleased]\n"), "0.1.0", "2026-02-02", "- first"),
            "# Changelog\n\n## [Unreleased]\n\n## 0.1.0 - 2026-02-02\n\n- first\n"
        );
        // No release sections yet.
        assert_eq!(insert_notes(Some("# Changelog\n"), "0.1.0", "d", "- first"), "# Changelog\n\n## 0.1.0 - d\n\n- first\n");
        // Missing or empty file.
        assert_eq!(insert_notes(None, "0.1.0", "d", "- first"), "# Changelog\n\n## 0.1.0 - d\n\n- first\n");
        assert_eq!(insert_notes(Some("  \n"), "0.1.0", "d", "- first"), "# Changelog\n\n## 0.1.0 - d\n\n- first\n");
        // Line endings are kept.
        assert_eq!(insert_notes(Some("# C\r\n\r\n## 1.0.0 - d\r\n"), "1.1.0", "d", "- n"), "# C\r\n\r\n## 1.1.0 - d\r\n\r\n- n\r\n\r\n## 1.0.0 - d\r\n");
    }

    #[test]
    fn git_log_records_parse() {
        let out = "aaa\x1ffeat: one\x1fbody line\n\x1e\nbbb\x1ffix: two\x1f\x1e";
        let c = parse_log(out);
        assert_eq!(c.len(), 2);
        assert_eq!((c[0].sha.as_str(), c[0].subject.as_str(), c[0].body.as_str()), ("aaa", "feat: one", "body line"));
        assert_eq!(c[1].subject, "fix: two");
    }

    // ---- git integration on a temp repo (no network) ----

    fn g(d: &Path, args: &[&str]) -> String {
        git::run(d, args).unwrap()
    }

    fn write(d: &Path, rel: &str, body: &str) {
        let p = d.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    const LOCK: &str = "version = 4\n\n[[package]]\nname = \"demo\"\nversion = \"1.2.0\"\n";

    /// `main` at v1.2.0 with package.json, Cargo.toml and Cargo.lock, plus a `feat` and a `fix` commit after the tag.
    fn released_repo(root: &Path) -> PathBuf {
        let d = root.join("repo");
        std::fs::create_dir_all(&d).unwrap();
        g(&d, &["init", "-q", "-b", "main"]);
        g(&d, &["config", "user.email", "t@t"]);
        g(&d, &["config", "user.name", "t"]);
        g(&d, &["config", "commit.gpgsign", "false"]);
        g(&d, &["config", "tag.gpgsign", "false"]);
        g(&d, &["config", "core.autocrlf", "false"]);
        write(&d, "package.json", "{\n  \"name\": \"demo\",\n  \"version\": \"1.2.0\"\n}\n");
        write(&d, "Cargo.toml", "[package]\nname = \"demo\"\nversion = \"1.2.0\"\n");
        write(&d, "Cargo.lock", LOCK);
        write(&d, "CHANGELOG.md", "# Changelog\n\n## 1.2.0 - 2026-01-01\n\n- first\n");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "chore: init"]);
        g(&d, &["tag", "-a", "v1.2.0", "-m", "v1.2.0"]);
        write(&d, "a.txt", "a");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "feat(ui): add a"]);
        write(&d, "b.txt", "b");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "fix: repair b"]);
        d
    }

    #[test]
    fn plan_reads_tag_files_and_commits() {
        let tmp = tempfile::tempdir().unwrap();
        let d = released_repo(tmp.path());
        let info = plan_for(&d, "main", false).unwrap();
        assert_eq!(info.last_tag.as_deref(), Some("v1.2.0"));
        assert_eq!(info.current_version.as_deref(), Some("1.2.0"));
        assert_eq!(info.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["package.json", "Cargo.toml"]);
        assert_eq!((info.commits, info.prs), (2, 0));
        assert_eq!((info.bump, info.version.as_str(), info.source.as_str()), (Bump::Minor, "1.3.0", "commits"));
        assert!(info.notes.contains("### Features\n\n- ui: add a") && info.notes.contains("### Fixes\n\n- repair b"));
        assert!(info.clean && !info.has_remote);
    }

    #[test]
    fn apply_commits_tags_and_bumps_files() {
        let tmp = tempfile::tempdir().unwrap();
        let d = released_repo(tmp.path());
        let old_head = g(&d, &["rev-parse", "HEAD"]);
        let a = apply_local(&d, &tmp.path().join("wt"), &ApplyArgs { base: "main", version: "1.3.0", notes: "### Features\n\n- add a", date: "2026-02-02" }).unwrap();
        assert_eq!(a.tag, "v1.3.0");
        // Annotated tag on the new commit, which is now the tip of main (checked out, so the checkout moved too).
        assert_eq!(g(&d, &["cat-file", "-t", "refs/tags/v1.3.0"]), "tag");
        assert_eq!(g(&d, &["rev-parse", "refs/tags/v1.3.0^{commit}"]), a.commit);
        assert_eq!(g(&d, &["rev-parse", "main"]), a.commit);
        assert_eq!(g(&d, &["rev-parse", "HEAD"]), a.commit);
        assert_eq!(g(&d, &["rev-parse", "HEAD~1"]), old_head);
        assert_eq!(g(&d, &["log", "-1", "--format=%s"]), "chore(release): v1.3.0");
        assert_eq!(std::fs::read_to_string(d.join("package.json")).unwrap(), "{\n  \"name\": \"demo\",\n  \"version\": \"1.3.0\"\n}\n");
        assert_eq!(std::fs::read_to_string(d.join("Cargo.toml")).unwrap(), "[package]\nname = \"demo\"\nversion = \"1.3.0\"\n");
        assert_eq!(std::fs::read_to_string(d.join("Cargo.lock")).unwrap(), LOCK.replace("1.2.0", "1.3.0"));
        assert_eq!(
            std::fs::read_to_string(d.join("CHANGELOG.md")).unwrap(),
            "# Changelog\n\n## 1.3.0 - 2026-02-02\n\n### Features\n\n- add a\n\n## 1.2.0 - 2026-01-01\n\n- first\n"
        );
        assert!(git::is_clean(&d));
        assert!(!tmp.path().join("wt").read_dir().unwrap().any(|e| e.unwrap().path().exists()), "the throwaway worktree is removed");
        assert!(g(&d, &["worktree", "list"]).lines().count() == 1);
    }

    #[test]
    fn apply_moves_base_when_another_branch_is_checked_out() {
        let tmp = tempfile::tempdir().unwrap();
        let d = released_repo(tmp.path());
        g(&d, &["checkout", "-q", "-b", "other"]);
        let a = apply_local(&d, &tmp.path().join("wt"), &ApplyArgs { base: "main", version: "1.2.1", notes: "- x", date: "d" }).unwrap();
        assert_eq!(g(&d, &["rev-parse", "main"]), a.commit);
        assert_eq!(g(&d, &["rev-parse", "--abbrev-ref", "HEAD"]), "other");
        assert_ne!(g(&d, &["rev-parse", "HEAD"]), a.commit);
    }

    #[test]
    fn tag_only_release_without_version_files() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path().join("bare");
        std::fs::create_dir_all(&d).unwrap();
        g(&d, &["init", "-q", "-b", "main"]);
        g(&d, &["config", "user.email", "t@t"]);
        g(&d, &["config", "user.name", "t"]);
        g(&d, &["config", "commit.gpgsign", "false"]);
        g(&d, &["config", "tag.gpgsign", "false"]);
        g(&d, &["config", "core.autocrlf", "false"]);
        write(&d, "x.txt", "x");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "feat: x"]);
        let info = plan_for(&d, "main", false).unwrap();
        assert!(info.files.is_empty() && info.last_tag.is_none());
        assert_eq!(info.version, "0.1.0");
        let a = apply_local(&d, &tmp.path().join("wt"), &ApplyArgs { base: "main", version: &info.version, notes: &info.notes, date: "d" }).unwrap();
        assert_eq!(a.changed, vec!["CHANGELOG.md"]);
        assert!(std::fs::read_to_string(d.join("CHANGELOG.md")).unwrap().starts_with("# Changelog\n\n## 0.1.0 - d"));
        assert_eq!(g(&d, &["cat-file", "-t", "refs/tags/v0.1.0"]), "tag");
    }

    #[test]
    fn apply_refuses_dirty_tree_existing_tag_and_bad_version() {
        let tmp = tempfile::tempdir().unwrap();
        let d = released_repo(tmp.path());
        let args = |version: &'static str| ApplyArgs { base: "main", version, notes: "- x", date: "d" };
        write(&d, "dirty.txt", "x");
        let e = apply_local(&d, &tmp.path().join("wt"), &args("1.3.0")).unwrap_err().to_string();
        assert!(e.starts_with("dirty:"), "{e}");
        assert!(!g(&d, &["tag", "--list", "v1.3.0"]).contains("v1.3.0"));
        std::fs::remove_file(d.join("dirty.txt")).unwrap();
        let e = apply_local(&d, &tmp.path().join("wt"), &args("1.2.0")).unwrap_err().to_string();
        assert!(e.contains("already exists"), "{e}");
        assert!(apply_local(&d, &tmp.path().join("wt"), &args("v1.3.0")).is_err());
        assert!(apply_local(&d, &tmp.path().join("wt"), &ApplyArgs { base: "nope", ..args("1.3.0") }).is_err());
        assert_eq!(g(&d, &["rev-parse", "main"]), g(&d, &["rev-parse", "HEAD"]));
    }
}
