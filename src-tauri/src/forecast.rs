//! Conflict forecast (Wave 4.3B): which live workspaces of a repo will actually conflict when both
//! are merged, found with `git merge-tree --write-tree` on their heads. The changed-file intersection
//! (`trunk::overlaps`) is the cheap pre-filter; git older than 2.38 has no `--write-tree`, so there
//! the forecast falls back to that intersection and says it is not exact.

use crate::db::Workspace;
use crate::{AppState, CmdResult};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use crate::AppHandle;
use tauri::{Emitter, State};

/// One pair of live workspaces that touch at least one common file.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PairForecast {
    pub a: String,
    pub b: String,
    /// Files both changed (the pre-filter).
    pub files: Vec<String>,
    /// Merging both would conflict.
    pub conflict: bool,
    /// The files that conflict (the overlap itself when the forecast is not exact).
    pub conflict_files: Vec<String>,
    /// False when `merge-tree` was unavailable and `conflict` is only "same files touched".
    pub exact: bool,
}

// ---- pure logic ----

/// (major, minor) from `git version 2.43.0.windows.1`.
pub fn parse_version(s: &str) -> Option<(u32, u32)> {
    let v = s.split_whitespace().find(|t| t.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let mut parts = v.split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

/// `git merge-tree --write-tree` arrived in 2.38.
pub fn supports_write_tree(version: (u32, u32)) -> bool {
    version >= (2, 38)
}

/// File names after the tree id up to the first blank line of `merge-tree --write-tree --name-only`.
pub fn parse_conflicted(stdout: &str) -> Vec<String> {
    let mut files: Vec<String> = stdout.lines().skip(1).take_while(|l| !l.trim().is_empty()).map(|l| l.trim().to_string()).collect();
    files.sort();
    files.dedup();
    files
}

fn supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        crate::git::run(Path::new("."), &["--version"]).ok().and_then(|v| parse_version(&v)).is_some_and(supports_write_tree)
    })
}

/// Runs `git merge-tree --write-tree --name-only a b` in `dir`: Some(conflicted files) on exit 0/1,
/// None when git cannot answer (old git, unknown commit).
fn merge_tree(dir: &Path, a: &str, b: &str) -> Option<Vec<String>> {
    let mut cmd = std::process::Command::new("git");
    cmd.args(["merge-tree", "--write-tree", "--name-only", a, b]).current_dir(dir);
    crate::git::harden_if_untrusted(&mut cmd, dir).ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let out = crate::agent::process::spawn_std(&mut cmd).and_then(|c| c.wait_with_output()).ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    match out.status.code() {
        Some(0) => Some(vec![]),
        // Exit 1 is also how git reports an unusable argument ("not something we can merge", empty stdout);
        // a real conflict report starts with the merged tree id.
        Some(1) if text.lines().next().is_some_and(|l| l.len() >= 40 && l.chars().all(|c| c.is_ascii_hexdigit())) => Some(parse_conflicted(&text)),
        _ => None,
    }
}

/// Forecast for one pair as (conflict, conflicting files, exact). `use_merge_tree = false` simulates
/// old git (and is the fallback when the command fails): any shared file counts as a possible conflict.
pub fn check_pair(dir: &Path, head_a: &str, head_b: &str, files: &[String], use_merge_tree: bool) -> (bool, Vec<String>, bool) {
    if use_merge_tree {
        if let Some(conflicted) = merge_tree(dir, head_a, head_b) {
            return (!conflicted.is_empty(), conflicted, true);
        }
    }
    (!files.is_empty(), files.to_vec(), false)
}

type Key = (String, String);

/// Results keyed by workspace pair, valid while both heads (and the overlap) are unchanged.
#[derive(Default)]
struct Cache(HashMap<Key, (String, String, PairForecast)>);

impl Cache {
    fn get(&self, key: &Key, ha: &str, hb: &str, files: &[String]) -> Option<PairForecast> {
        self.0.get(key).filter(|(a, b, p)| a == ha && b == hb && p.files == files).map(|(_, _, p)| p.clone())
    }
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
static LATEST: Mutex<Vec<PairForecast>> = Mutex::new(Vec::new());

fn head(ws: &Workspace) -> Option<String> {
    crate::git::run(Path::new(&ws.path), &["rev-parse", "HEAD"]).ok()
}

/// Blocking: recomputes the forecast for every live workspace pair that shares files. No db lock is
/// held while git runs and no trunk lock is taken (merge-tree does not touch the index or worktree).
pub fn compute(workspaces: Vec<Workspace>, repos: &[crate::db::Repo]) -> Vec<PairForecast> {
    let overlaps = crate::trunk::compute_overlaps(workspaces.clone(), repos);
    let use_tree = supported();
    let mut out = vec![];
    let mut next = Cache::default();
    let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let old = cache.take().unwrap_or_default();
    for o in overlaps {
        let (Some(wa), Some(wb)) = (workspaces.iter().find(|w| w.id == o.a), workspaces.iter().find(|w| w.id == o.b)) else { continue };
        let (Some(ha), Some(hb)) = (head(wa), head(wb)) else { continue };
        let key = (o.a.clone(), o.b.clone());
        let pair = old.get(&key, &ha, &hb, &o.files).unwrap_or_else(|| {
            let (conflict, conflict_files, exact) = check_pair(Path::new(&wa.path), &ha, &hb, &o.files, use_tree);
            PairForecast { a: o.a.clone(), b: o.b.clone(), files: o.files.clone(), conflict, conflict_files, exact }
        });
        next.0.insert(key, (ha, hb, pair.clone()));
        out.push(pair);
    }
    *cache = Some(next);
    out
}

/// Recomputes and tells the UI when the answer changed.
pub async fn refresh(app: &AppHandle, state: &AppState) -> Vec<PairForecast> {
    let workspaces = state.db().workspaces().unwrap_or_default();
    let repos = state.db().repos().unwrap_or_default();
    let pairs = tauri::async_runtime::spawn_blocking(move || compute(workspaces, &repos)).await.unwrap_or_default();
    let changed = {
        let mut latest = LATEST.lock().unwrap_or_else(|p| p.into_inner());
        let changed = *latest != pairs;
        latest.clone_from(&pairs);
        changed
    };
    if changed {
        let _ = app.emit("forecast", &pairs);
    }
    pairs
}

#[tauri::command]
pub async fn conflict_forecast(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Vec<PairForecast>> {
    let state: AppState = state.inner().clone();
    Ok(refresh(&app, &state).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git;
    use std::path::PathBuf;

    fn g(d: &Path, args: &[&str]) -> String {
        git::run(d, args).unwrap()
    }

    /// A repo on `main` with a three-line file and an untouched one.
    fn repo() -> PathBuf {
        let d = std::env::temp_dir().join(format!("orbit-forecast-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        g(&d, &["init", "-q", "-b", "main"]);
        g(&d, &["config", "user.email", "t@example.com"]);
        g(&d, &["config", "user.name", "Test"]);
        g(&d, &["config", "commit.gpgsign", "false"]);
        std::fs::write(d.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        std::fs::write(d.join("b.txt"), "b\n").unwrap();
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "init"]);
        d
    }

    /// Commits `body` to `file` on a new branch off main; returns its head. Leaves HEAD on main.
    fn branch_edit(d: &Path, branch: &str, file: &str, body: &str) -> String {
        g(d, &["checkout", "-q", "-b", branch, "main"]);
        std::fs::write(d.join(file), body).unwrap();
        g(d, &["add", "-A"]);
        g(d, &["commit", "-q", "-m", branch]);
        let h = g(d, &["rev-parse", "HEAD"]);
        g(d, &["checkout", "-q", "main"]);
        h
    }

    #[test]
    fn version_parsing() {
        assert_eq!(parse_version("git version 2.43.0.windows.1"), Some((2, 43)));
        assert_eq!(parse_version("git version 2.37.1"), Some((2, 37)));
        assert_eq!(parse_version("nonsense"), None);
        assert!(supports_write_tree((2, 38)));
        assert!(supports_write_tree((3, 0)));
        assert!(!supports_write_tree((2, 37)));
    }

    #[test]
    fn conflicted_names_stop_at_the_blank_line() {
        let out = "abc123\na.txt\nz.txt\n\nAuto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\n";
        assert_eq!(parse_conflicted(out), vec!["a.txt", "z.txt"]);
        assert!(parse_conflicted("abc123\n").is_empty());
    }

    #[test]
    fn same_line_conflicts_and_other_files_do_not() {
        if !supported() {
            return;
        }
        let d = repo();
        let x = branch_edit(&d, "x", "a.txt", "one\nX\nthree\n");
        let y = branch_edit(&d, "y", "a.txt", "one\nY\nthree\n");
        let z = branch_edit(&d, "z", "b.txt", "bb\n");
        let files = vec!["a.txt".to_string()];
        assert_eq!(check_pair(&d, &x, &y, &files, true), (true, vec!["a.txt".to_string()], true));
        // Different files never conflict, and merge-tree agrees.
        assert_eq!(check_pair(&d, &x, &z, &[], true), (false, vec![], true));
        // The same file with distant hunks merges cleanly, which the intersection alone would flag.
        let top = branch_edit(&d, "top", "a.txt", "ONE\ntwo\nthree\n");
        let bottom = branch_edit(&d, "bottom", "a.txt", "one\ntwo\nTHREE\n");
        assert_eq!(check_pair(&d, &top, &bottom, &files, true), (false, vec![], true));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn falls_back_to_the_file_intersection() {
        let d = repo();
        let x = branch_edit(&d, "x", "a.txt", "one\nX\nthree\n");
        let y = branch_edit(&d, "y", "a.txt", "one\nY\nthree\n");
        let files = vec!["a.txt".to_string()];
        assert_eq!(check_pair(&d, &x, &y, &files, false), (true, files.clone(), false));
        assert_eq!(check_pair(&d, &x, &y, &[], false), (false, vec![], false));
        // An unknown commit also falls back instead of failing.
        assert!(!check_pair(&d, "deadbeef", &y, &files, true).2);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn cache_is_keyed_by_heads() {
        let pair = PairForecast { a: "a".into(), b: "b".into(), files: vec!["f".into()], conflict: true, conflict_files: vec!["f".into()], exact: true };
        let mut cache = Cache::default();
        let key = ("a".to_string(), "b".to_string());
        cache.0.insert(key.clone(), ("h1".into(), "h2".into(), pair.clone()));
        assert_eq!(cache.get(&key, "h1", "h2", &["f".to_string()]), Some(pair));
        assert_eq!(cache.get(&key, "h1", "h3", &["f".to_string()]), None);
        assert_eq!(cache.get(&key, "h1", "h2", &["g".to_string()]), None);
    }
}
