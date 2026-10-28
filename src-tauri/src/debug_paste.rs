//! Paste a stack trace, get a Debugger workspace: decides whether clipboard text is a stack trace and which
//! of the user's repositories it most likely came from (file paths in the trace scored against each repo's
//! tracked files). The dialog itself is UI; this is the pure scoring plus one command.

use crate::{err, AppState, CmdResult};
use regex::Regex;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::State;

const MAX_TEXT: usize = 200_000;
const MAX_FILES: usize = 50_000;
const FILES_TTL: Duration = Duration::from_secs(300);

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid regex"))
}

// ---------------------------------------------------------------- looks_like_stack_trace

/// True for text that reads like a crash report: several stack frames, or a frame next to an error line,
/// or a Rust panic / Python traceback header with a location. Plain prose and one-line errors are not.
pub fn looks_like_stack_trace(text: &str) -> bool {
    static AT: OnceLock<Regex> = OnceLock::new();
    static PY: OnceLock<Regex> = OnceLock::new();
    static GO: OnceLock<Regex> = OnceLock::new();
    static ERR: OnceLock<Regex> = OnceLock::new();
    static PANIC: OnceLock<Regex> = OnceLock::new();
    let text = text.trim();
    if text.len() < 30 || text.len() > MAX_TEXT {
        return false;
    }
    let at = re(&AT, r"^\s*at\s+\S.*(?::\d|:line \d|Native Method|Unknown Source)");
    let py = re(&PY, r#"^\s*File "[^"]+", line \d+"#);
    let go = re(&GO, r"^\s+\S+\.go:\d+");
    let err = re(&ERR, r#"^\s*(?:Uncaught |Unhandled |Caused by: |Exception in thread "[^"]+" )?(?:[\w$]+\.)*\w*(?:Exception|Error)\b(?::|\s*$)"#);
    let panic = re(&PANIC, r"panicked at\s+\S+:\d+|panicked at '|^\s*stack backtrace:");
    let (mut frames, mut errors) = (0usize, 0usize);
    let (mut traceback, mut panicked) = (false, false);
    for line in text.lines().take(2000) {
        if at.is_match(line) || py.is_match(line) || go.is_match(line) {
            frames += 1;
        } else if err.is_match(line) {
            errors += 1;
        }
        traceback |= line.contains("Traceback (most recent call last)");
        panicked |= panic.is_match(line);
    }
    frames >= 2 || (frames >= 1 && (errors > 0 || traceback || panicked)) || panicked || (traceback && errors > 0)
}

// ---------------------------------------------------------------- guess_repo

/// A repository and the files git tracks in it.
pub struct RepoFiles {
    pub id: String,
    pub name: String,
    pub files: Arc<Vec<String>>,
}

const SOURCE_EXT: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "java", "kt", "scala", "go", "cs", "rb", "php", "swift", "c", "cc", "cpp", "h", "hpp", "vue", "svelte", "ex", "exs", "dart",
];
const GENERIC: &[&str] = &["index", "main", "mod", "lib", "app", "__init__", "__main__", "utils", "util", "test", "types", "server", "client"];
const LIBRARY_DIRS: &[&str] = &["node_modules/", "site-packages/", "dist-packages/", ".cargo/registry/", "/rustc/", "/usr/lib/", "/lib/python", "internal/process/", "node:internal"];

fn norm(p: &str) -> String {
    p.replace('\\', "/")
}

fn components(p: &str) -> Vec<&str> {
    p.split('/').filter(|c| !c.is_empty() && *c != "." && *c != "..").collect()
}

/// File paths named in a trace (library frames dropped), `/`-separated, without line numbers.
pub fn paths_in(text: &str) -> Vec<String> {
    static PATH: OnceLock<Regex> = OnceLock::new();
    static JAVA: OnceLock<Regex> = OnceLock::new();
    let path = re(&PATH, r"[\w@~.$:/\\-]+\.(?:[A-Za-z]{1,5})\b");
    let java = re(&JAVA, r"at\s+((?:[\w$]+\.)+)[\w$<>]+\(([\w$]+\.(?:java|kt|scala))[:)]");
    let mut out: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |p: String| {
        if seen.insert(p.clone()) {
            out.push(p);
        }
    };
    for m in path.find_iter(text) {
        let raw = norm(m.as_str().trim_start_matches("file://").trim_start_matches(':'));
        let ext = raw.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        if SOURCE_EXT.contains(&ext.as_str()) && !LIBRARY_DIRS.iter().any(|l| raw.contains(l)) {
            push(raw);
        }
    }
    for c in java.captures_iter(text) {
        // `com.acme.Invoice.total(Invoice.java:12)`: package and class give the source path.
        let qualified = c[1].trim_end_matches('.');
        let class = qualified.split('$').next().unwrap_or(qualified);
        let file = &c[2];
        let ext = file.rsplit('.').next().unwrap_or("java");
        push(format!("{}.{ext}", class.replace('.', "/")));
    }
    out
}

fn weight(matched: usize, file_stem: &str) -> f64 {
    let generic = GENERIC.contains(&file_stem.to_ascii_lowercase().as_str());
    match matched {
        0 => 0.0,
        1 if generic => 0.25,
        1 => 1.0,
        n => (n.min(6) * n.min(6)) as f64,
    }
}

/// How many trailing path components agree (the file name must).
fn suffix_match(a: &[&str], b: &[&str]) -> usize {
    a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count()
}

/// Id of the repo the trace most plausibly belongs to; None when nothing matches or two repos tie.
pub fn guess_repo(text: &str, repos: &[RepoFiles]) -> Option<String> {
    let paths = paths_in(text);
    let lower = norm(text).to_lowercase();
    let mut scores: Vec<(f64, &str)> = Vec::new();
    for repo in repos {
        let mut by_name: HashMap<&str, Vec<Vec<&str>>> = HashMap::new();
        for f in repo.files.iter() {
            let comps = components(f);
            if let Some(last) = comps.last() {
                by_name.entry(last).or_default().push(comps);
            }
        }
        let mut score = 0.0;
        let repo_name = repo.name.to_lowercase();
        for p in &paths {
            let comps = components(p);
            let Some(file) = comps.last() else { continue };
            let best = by_name.get(file).map(|cands| cands.iter().map(|c| suffix_match(&comps, c)).max().unwrap_or(0)).unwrap_or(0);
            let stem = file.rsplit_once('.').map(|(s, _)| s).unwrap_or(file);
            score += weight(best, stem);
            // Orbit worktrees and clones put the repo name in the absolute path.
            if repo_name.len() >= 3 && comps.iter().any(|c| c.eq_ignore_ascii_case(&repo.name)) {
                score += 5.0;
            }
        }
        // The name mentioned outside a path (a package name in the message, a crate in a Rust frame).
        if repo_name.len() >= 4 && lower.contains(&repo_name) {
            score += 2.0;
        }
        scores.push((score, repo.id.as_str()));
    }
    scores.sort_by(|a, b| b.0.total_cmp(&a.0));
    match scores.as_slice() {
        [(top, id), rest @ ..] if *top > 0.0 && rest.first().is_none_or(|(next, _)| next < top) => Some((*id).to_string()),
        _ => None,
    }
}

// ---------------------------------------------------------------- command

type FilesCache = Mutex<HashMap<String, (Instant, Arc<Vec<String>>)>>;

fn cache() -> &'static FilesCache {
    static C: OnceLock<FilesCache> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// `git ls-files` for a repo, capped and cached for a few minutes.
fn tracked_files(repo_path: &str) -> Arc<Vec<String>> {
    if let Some((at, files)) = crate::relock(cache()).get(repo_path) {
        if at.elapsed() < FILES_TTL {
            return files.clone();
        }
    }
    let out = crate::git::run(Path::new(repo_path), &["ls-files", "-z"]).unwrap_or_default();
    let files: Arc<Vec<String>> = Arc::new(out.split('\0').filter(|f| !f.is_empty()).take(MAX_FILES).map(String::from).collect());
    crate::relock(cache()).insert(repo_path.to_string(), (Instant::now(), files.clone()));
    files
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugGuess {
    pub is_trace: bool,
    pub repo_id: Option<String>,
}

/// Whether the clipboard text is a stack trace, and the repo it most likely came from.
#[tauri::command]
pub async fn debug_text_guess(state: State<'_, AppState>, text: String) -> CmdResult<DebugGuess> {
    if !looks_like_stack_trace(&text) {
        return Ok(DebugGuess { is_trace: false, repo_id: None });
    }
    let repos = state.db().repos().map_err(err)?;
    let repo_id = tauri::async_runtime::spawn_blocking(move || {
        let loaded: Vec<RepoFiles> = repos.iter().map(|r| RepoFiles { id: r.id.clone(), name: r.name.clone(), files: tracked_files(&r.path) }).collect();
        guess_repo(&text, &loaded)
    })
    .await
    .map_err(err)?;
    Ok(DebugGuess { is_trace: true, repo_id })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NODE: &str = "TypeError: Cannot read properties of undefined (reading 'id')\n    at getUser (/home/dev/shop/src/users/service.ts:42:17)\n    at async handler (/home/dev/shop/src/routes/user.ts:9:3)\n    at Layer.handle [as handle_request] (/home/dev/shop/node_modules/express/lib/router/layer.js:95:5)";
    const PYTHON: &str = "Traceback (most recent call last):\n  File \"/srv/app/billing/invoice.py\", line 88, in total\n    return sum(i.price for i in self.items)\n  File \"/srv/app/billing/models.py\", line 12, in price\nAttributeError: 'NoneType' object has no attribute 'cents'";
    const RUST: &str = "thread 'main' panicked at src/orbit/engine.rs:120:9:\ncalled `Option::unwrap()` on a `None` value\nstack backtrace:\n   0: rust_begin_unwind\n   1: core::panicking::panic_fmt\n   2: orbit::engine::run\n             at ./src/orbit/engine.rs:120:9";
    const JAVA: &str = "Exception in thread \"main\" java.lang.NullPointerException: Cannot invoke \"String.length()\" because \"s\" is null\n\tat com.acme.billing.Invoice.total(Invoice.java:57)\n\tat com.acme.billing.Main.main(Main.java:12)\nCaused by: java.io.IOException: disk full\n\tat java.base/java.io.FileOutputStream.write(Native Method)";
    const DOTNET: &str = "System.InvalidOperationException: Sequence contains no elements\n   at System.Linq.ThrowHelper.ThrowNoElementsException()\n   at Shop.Orders.OrderService.Total(Int32 id) in C:\\src\\shop\\Orders\\OrderService.cs:line 31\n   at Shop.Program.Main() in C:\\src\\shop\\Program.cs:line 8";
    const GO: &str = "panic: runtime error: index out of range [3] with length 3\n\ngoroutine 1 [running]:\nmain.process(...)\n\t/home/dev/tool/cmd/process.go:21 +0x1d\nmain.main()\n\t/home/dev/tool/main.go:9 +0x2a";

    #[test]
    fn traces_in_many_languages_are_recognised() {
        for (name, t) in [("node", NODE), ("python", PYTHON), ("rust", RUST), ("java", JAVA), ("dotnet", DOTNET), ("go", GO)] {
            assert!(looks_like_stack_trace(t), "{name} should be a stack trace");
        }
        assert!(looks_like_stack_trace("thread 'tokio-runtime-worker' panicked at src/lib.rs:10:5:\nboom"));
        assert!(looks_like_stack_trace(&format!("Here is the error from CI:\n\n{NODE}\n\nany idea?")));
    }

    #[test]
    fn prose_code_and_one_liners_are_not_traces() {
        assert!(!looks_like_stack_trace(""));
        assert!(!looks_like_stack_trace("TypeError: x is not a function"));
        assert!(!looks_like_stack_trace("Can you look at the login page when you have time? I was at home yesterday and it looked off."));
        assert!(!looks_like_stack_trace("at 9 we meet at the cafe\nat 10 we leave for the airport (gate 4)\nat noon lunch"));
        assert!(!looks_like_stack_trace("fn main() {\n    let x = 5;\n    println!(\"{x}\");\n}\n// padding to pass the length check"));
        assert!(!looks_like_stack_trace("Error handling in Rust is covered in chapter 9 of the book, worth a read."));
        assert!(!looks_like_stack_trace(&"x".repeat(MAX_TEXT + 1)));
    }

    fn repo(id: &str, name: &str, files: &[&str]) -> RepoFiles {
        RepoFiles { id: id.into(), name: name.into(), files: Arc::new(files.iter().map(|s| s.to_string()).collect()) }
    }

    #[test]
    fn paths_skip_libraries_and_keep_java_classes() {
        let p = paths_in(NODE);
        assert!(p.contains(&"/home/dev/shop/src/users/service.ts".to_string()));
        assert!(!p.iter().any(|x| x.contains("node_modules")));
        assert!(paths_in(DOTNET).contains(&"C:/src/shop/Orders/OrderService.cs".to_string()));
        assert!(paths_in(JAVA).contains(&"com/acme/billing/Invoice.java".to_string()));
        assert!(paths_in("nothing to see here.").is_empty());
    }

    #[test]
    fn the_repo_with_the_matching_files_wins() {
        let shop = repo("shop", "shop", &["package.json", "src/users/service.ts", "src/routes/user.ts", "src/index.ts"]);
        let other = repo("other", "other", &["src/index.ts", "src/routes/admin.ts", "README.md"]);
        assert_eq!(guess_repo(NODE, &[other, shop]).as_deref(), Some("shop"));

        let billing = repo("b", "billing-service", &["src/main/java/com/acme/billing/Invoice.java", "src/main/java/com/acme/billing/Main.java"]);
        let web = repo("w", "web", &["src/Main.java", "app/Main.java"]);
        assert_eq!(guess_repo(JAVA, &[web, billing]).as_deref(), Some("b"), "package path beats a bare Main.java");

        let tool = repo("t", "tool", &["cmd/process.go", "main.go"]);
        let site = repo("s", "site", &["main.go", "pkg/handler.go"]);
        assert_eq!(guess_repo(GO, &[site, tool]).as_deref(), Some("t"));
    }

    #[test]
    fn repo_name_in_the_path_counts_and_nothing_known_gives_none() {
        let a = repo("a", "orbit", &["README.md"]);
        let b = repo("b", "atlas", &["README.md"]);
        let trace = "Error: boom\n    at run (C:\\Users\\me\\.orbit\\worktrees\\orbit\\fix-1\\src\\engine.ts:5:1)\n    at go (C:\\Users\\me\\.orbit\\worktrees\\orbit\\fix-1\\src\\go.ts:9:1)";
        assert_eq!(guess_repo(trace, &[b, a]).as_deref(), Some("a"));
        let c = repo("c", "alpha", &["x.md"]);
        let d = repo("d", "beta", &["y.md"]);
        assert_eq!(guess_repo(NODE, &[c, d]), None);
        assert_eq!(guess_repo(NODE, &[]), None);
    }

    #[test]
    fn identical_repos_do_not_pick_a_winner_and_generic_names_are_weak() {
        let a = repo("a", "one", &["src/users/service.ts"]);
        let b = repo("b", "two", &["src/users/service.ts"]);
        assert_eq!(guess_repo(NODE, &[a, b]), None);
        let generic = "Error: x\n    at a (/p/index.js:1:1)\n    at b (/p/index.js:2:2)";
        let g = repo("g", "generic", &["index.js"]);
        let s = repo("s", "specific", &["lib/foo.js", "bar/index.js"]);
        // Both hold an index.js, the weak match scores the same for each: no winner is invented.
        assert_eq!(guess_repo(generic, &[g, s]), None);
    }
}
