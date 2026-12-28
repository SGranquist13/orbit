use super::{error, relative, resolve_inside, Result};
use crate::{trust::allowed_root, AppState};
use crate::AppHandle;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
use serde::Serialize;
use std::{fs, path::Path, time::UNIX_EPOCH};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub rel: String,
    pub dir: bool,
    pub ignored: bool,
    pub size: u64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub text: Option<String>,
    pub mtime: i64,
    pub size: u64,
    pub binary: bool,
    pub too_large: bool,
}
fn mtime(meta: &fs::Metadata) -> Result<i64> {
    Ok(meta.modified().map_err(error)?.duration_since(UNIX_EPOCH).map_err(error)?.as_millis() as i64)
}

pub(crate) fn list_dir(root: String, rel: String) -> Result<Vec<DirEntry>> {
    let base = resolve_inside(Path::new(&root), "")?;
    let path = resolve_inside(&base, &rel)?;
    // WalkBuilder handles nested .gitignore rules and parent exclusions identically to quick open.
    let mut visible = std::collections::HashSet::new();
    for entry in walker(&base).max_depth(Some(Path::new(&rel).components().count() + 1)).build().flatten() {
        visible.insert(entry.into_path());
    }
    let mut out = vec![];
    for entry in fs::read_dir(path).map_err(error)? {
        let entry = entry.map_err(error)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            continue;
        }
        let meta = entry.metadata().map_err(error)?;
        out.push(DirEntry {
            name,
            rel: relative(&base, &entry.path()),
            dir: meta.is_dir(),
            ignored: !visible.contains(&entry.path()),
            size: meta.len(),
        });
    }
    out.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(out)
}

pub(super) fn walker(root: &Path) -> ignore::WalkBuilder {
    let mut w = ignore::WalkBuilder::new(root);
    w.hidden(false).require_git(false).filter_entry(|e| e.file_name() != ".git");
    w
}
pub(crate) fn list_files(root: String) -> Result<Vec<String>> {
    let base = resolve_inside(Path::new(&root), "")?;
    Ok(walker(&base)
        .build()
        .flatten()
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .filter(|e| resolve_inside(&base, &relative(&base, e.path())).is_ok())
        .take(20_000)
        .map(|e| relative(&base, e.path()))
        .collect())
}
pub(crate) fn read_file(root: String, rel: String) -> Result<FileContent> {
    let path = resolve_inside(Path::new(&root), &rel)?;
    // Review can show a deletion only for a missing path. Permission and I/O
    // errors must not look like the user deleted every line.
    let meta = fs::metadata(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("missing: {e}"),
        _ => error(e),
    })?;
    let too_large = meta.len() > 5 * 1024 * 1024;
    let mut binary = false;
    let text = if too_large {
        None
    } else {
        let bytes = fs::read(path).map_err(error)?;
        binary = bytes.iter().take(8192).any(|b| *b == 0);
        match String::from_utf8(bytes) {
            Ok(s) if !binary => Some(s),
            _ => {
                binary = true;
                None
            }
        }
    };
    Ok(FileContent {
        text,
        mtime: mtime(&meta)?,
        size: meta.len(),
        binary,
        too_large,
    })
}
pub(crate) fn write_file(root: String, rel: String, text: String, expected_mtime: Option<i64>) -> Result<i64> {
    let path = resolve_inside(Path::new(&root), &rel)?;
    if let Some(expected) = expected_mtime {
        match fs::metadata(&path) {
            Ok(meta) if mtime(&meta)?.abs_diff(expected) > 1 => return Err("conflict: file changed on disk".into()),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(error(e)),
        }
    }
    fs::create_dir_all(path.parent().ok_or("missing parent")?).map_err(error)?;
    replace_file(&path, text.as_bytes()).map_err(error)?;
    mtime(&fs::metadata(&path).map_err(error)?)
}
/// Writes a whole file or leaves what was there: a full disk must not truncate it, or leave half a
/// new one behind for a later "already saved" check to pick up. A link stays a link, and what it
/// points to is written: callers confined to a folder resolve the path before they get here. Where
/// the new file may not be put in the old one's place but the old one may be written, it is.
pub(crate) fn replace_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    replace_with(path, bytes, |from, to| fs::rename(from, to))
}

fn replace_with(path: &Path, bytes: &[u8], rename: impl Fn(&Path, &Path) -> std::io::Result<()>) -> std::io::Result<()> {
    use std::io::Write;
    let path = link_target(path)?;
    let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    ignore_leftovers(parent);
    let temp = parent.join(format!("{LEFTOVER}{}", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        // A script stays runnable.
        #[cfg(unix)]
        if let Ok(meta) = fs::metadata(&path) {
            f.set_permissions(meta.permissions())?;
        }
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        // Windows refuses for as long as a scanner or an indexer has the file open.
        retry(|| rename(&temp, &path), transient)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    match result {
        Err(e) if refused(&e) => fs::write(&path, bytes).map_err(|_| e),
        other => other,
    }
}

/// The start of the name of a file being written, which a crash can leave behind.
const LEFTOVER: &str = ".orbit-write-";

/// Keeps a leftover out of save points and diffs, through the repository's own exclude file, which
/// is never committed. Best effort: a folder outside a repository needs nothing.
fn ignore_leftovers(folder: &Path) {
    let Some(dot_git) = folder.ancestors().map(|dir| dir.join(".git")).find(|p| p.exists()) else { return };
    // A worktree has a file that points to its own git folder, which points to the shared one.
    let git_dir = match fs::read_to_string(&dot_git) {
        Ok(text) => match (text.trim().strip_prefix("gitdir: "), dot_git.parent()) {
            (Some(to), Some(dir)) => dir.join(to),
            _ => return,
        },
        Err(_) => dot_git,
    };
    let common = fs::read_to_string(git_dir.join("commondir")).map_or_else(|_| git_dir.clone(), |to| git_dir.join(to.trim()));
    let exclude = common.join("info").join("exclude");
    let have = match fs::read_to_string(&exclude) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && common.is_dir() => String::new(),
        Err(_) => return,
    };
    let pattern = format!("{LEFTOVER}*");
    if have.lines().any(|line| line == pattern) {
        return;
    }
    let gap = if have.is_empty() || have.ends_with('\n') { "" } else { "\n" };
    let _ = fs::create_dir_all(common.join("info")).and_then(|_| fs::write(&exclude, format!("{have}{gap}{pattern}\n")));
}

fn link_target(path: &Path) -> std::io::Result<std::path::PathBuf> {
    let mut path = path.to_path_buf();
    for _ in 0..40 {
        let Ok(to) = fs::read_link(&path) else { return Ok(path) };
        path = path.parent().unwrap_or(Path::new("")).join(to);
    }
    Err(std::io::Error::other("too many links in a row"))
}

/// Access denied, a sharing violation or a lock, as Windows numbers them.
fn transient(e: &std::io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

fn refused(e: &std::io::Error) -> bool {
    transient(e) || matches!(e.kind(), std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ResourceBusy)
}

fn retry(mut attempt: impl FnMut() -> std::io::Result<()>, again: impl Fn(&std::io::Error) -> bool) -> std::io::Result<()> {
    for wait in [10, 30, 60, 100, 200] {
        match attempt() {
            Err(e) if again(&e) => std::thread::sleep(std::time::Duration::from_millis(wait)),
            done => return done,
        }
    }
    attempt()
}

pub(crate) fn create(root: String, rel: String, dir: bool) -> Result<()> {
    let p = resolve_inside(Path::new(&root), &rel)?;
    if p.exists() {
        return Err("target exists".into());
    }
    if dir {
        fs::create_dir_all(p).map_err(error)
    } else {
        fs::create_dir_all(p.parent().ok_or("missing parent")?).map_err(error)?;
        fs::OpenOptions::new().write(true).create_new(true).open(p).map(|_| ()).map_err(error)
    }
}
fn mutation_path(root: &str, rel: &str) -> Result<std::path::PathBuf> {
    let base = resolve_inside(Path::new(root), "")?;
    let path = resolve_inside(&base, rel)?;
    if path == base {
        return Err("cannot remove or rename root".into());
    }
    Ok(path)
}
pub(crate) fn rename(root: String, from: String, to: String) -> Result<()> {
    let from = mutation_path(&root, &from)?;
    let to = mutation_path(&root, &to)?;
    if to.symlink_metadata().is_ok() {
        return Err("target exists".into());
    }
    fs::rename(from, to).map_err(error)
}
pub(crate) fn delete(root: String, rel: String) -> Result<()> {
    trash::delete(mutation_path(&root, &rel)?).map_err(error)
}
pub(crate) fn file_at(root: String, rel: String, rev: String) -> Result<Option<String>> {
    let base = resolve_inside(Path::new(&root), "")?;
    let file = resolve_inside(&base, &rel)?;
    let Ok(top) = crate::git::run(&base, &["rev-parse", "--show-toplevel"]) else {
        return Ok(None);
    };
    let top = dunce::canonicalize(top.trim()).map_err(error)?;
    let rel = file.strip_prefix(&top).map_err(error)?.to_string_lossy().replace('\\', "/");
    let revision = match rev.as_str() {
        "HEAD" => "HEAD".to_owned(),
        "base" => {
            let branch = crate::git::default_branch(&top);
            let mb = crate::git::run(&top, &["merge-base", "HEAD", &format!("origin/{branch}")])
                .or_else(|_| crate::git::run(&top, &["merge-base", "HEAD", &branch]));
            let Ok(mb) = mb else { return Ok(None) };
            mb.trim().to_owned()
        }
        _ => return Err("invalid revision".into()),
    };
    Ok(crate::git::run_raw(&top, &["show", &format!("{revision}:{rel}")]).ok())
}
// Accept only object IDs, never arbitrary git revisions or options.
fn commit_sha(sha: &str) -> Result<()> {
    if !(7..=64).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("invalid commit SHA".into()); }
    Ok(())
}
pub(crate) fn file_at_commit(root: String, rel: String, sha: String) -> Result<Option<String>> {
    commit_sha(&sha)?;
    let base = resolve_inside(Path::new(&root), "")?;
    let file = resolve_inside(&base, &rel)?;
    let top = crate::git::run(&base, &["rev-parse", "--show-toplevel"]).map_err(error)?;
    let top = dunce::canonicalize(top.trim()).map_err(error)?;
    let rel = file.strip_prefix(&top).map_err(error)?.to_string_lossy().replace('\\', "/");
    // A missing file is distinct from an unavailable/pruned checkpoint.
    crate::git::run(&top, &["cat-file", "-e", &format!("{sha}^{{commit}}")]).map_err(error)?;
    Ok(crate::git::run_raw(&top, &["show", &format!("{sha}:{rel}")]).ok())
}
#[derive(Serialize)]
pub struct TurnChanges { pub files: Vec<String>, pub diff: String }
pub(crate) fn turn_changes(root: String, sha: String, previous: Option<String>, rel: Option<String>) -> Result<TurnChanges> {
    commit_sha(&sha)?;
    let base = resolve_inside(Path::new(&root), "")?;
    let previous = match previous { Some(s) => { commit_sha(&s)?; s }, None => format!("{sha}^") };
    let files = crate::git::run(&base, &["diff", "--name-only", &previous, &sha, "--"]).map_err(error)?;
    let mut args = vec!["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", &previous, &sha, "--"];
    if let Some(r) = rel.as_deref() { resolve_inside(&base, r)?; args.push(r); }
    let diff = crate::git::run_raw(&base, &args).map_err(error)?;
    Ok(TurnChanges { files: files.lines().map(str::to_owned).collect(), diff })
}
// The commands: each checks the root once, then calls the function above.
#[tauri::command]
pub fn code_list_dir(state: State<AppState>, root: String, rel: String) -> Result<Vec<DirEntry>> {
    allowed_root(&state, &root)?;
    list_dir(root, rel)
}
#[tauri::command]
pub fn code_list_files(state: State<AppState>, root: String) -> Result<Vec<String>> {
    allowed_root(&state, &root)?;
    list_files(root)
}
#[tauri::command]
pub fn code_read_file(state: State<AppState>, root: String, rel: String) -> Result<FileContent> {
    allowed_root(&state, &root)?;
    read_file(root, rel)
}
#[tauri::command]
pub fn code_write_file(state: State<AppState>, root: String, rel: String, text: String, expected_mtime: Option<i64>) -> Result<i64> {
    allowed_root(&state, &root)?;
    write_file(root, rel, text, expected_mtime)
}
#[tauri::command]
pub fn code_create(state: State<AppState>, root: String, rel: String, dir: bool) -> Result<()> {
    allowed_root(&state, &root)?;
    create(root, rel, dir)
}
#[tauri::command]
pub fn code_rename(state: State<AppState>, root: String, from: String, to: String) -> Result<()> {
    allowed_root(&state, &root)?;
    rename(root, from, to)
}
#[tauri::command]
pub fn code_delete(state: State<AppState>, root: String, rel: String) -> Result<()> {
    allowed_root(&state, &root)?;
    delete(root, rel)
}
#[tauri::command]
pub fn code_file_at(state: State<AppState>, root: String, rel: String, rev: String) -> Result<Option<String>> {
    allowed_root(&state, &root)?;
    file_at(root, rel, rev)
}
#[tauri::command]
pub fn code_file_at_commit(state: State<AppState>, root: String, rel: String, sha: String) -> Result<Option<String>> {
    allowed_root(&state, &root)?;
    file_at_commit(root, rel, sha)
}
#[tauri::command]
pub fn code_turn_changes(state: State<AppState>, root: String, sha: String, previous: Option<String>, rel: Option<String>) -> Result<TurnChanges> {
    allowed_root(&state, &root)?;
    turn_changes(root, sha, previous, rel)
}
/// Opens the native folder dialog from Rust, so the approval never comes from a webview path.
#[tauri::command]
pub async fn code_pick_folder(app: AppHandle) -> Result<Option<String>> {
    let Some(picked) = app.dialog().file().set_title("Open folder in Code").blocking_pick_folder() else {
        return Ok(None);
    };
    let path = dunce::canonicalize(picked.into_path().map_err(error)?).map_err(error)?;
    let path = path.to_string_lossy().into_owned();
    app.state::<AppState>().db().add_picked_folder(&path).map_err(error)?;
    Ok(Some(path))
}
#[cfg(test)]
mod tests {
    use super::*;
    /// Run by hand against a small full tmpfs: `ORBIT_FULL_DIR=/mnt/full cargo test disk_full -- --ignored`.
    #[test]
    #[ignore]
    fn disk_full_keeps_the_old_file() {
        let dir = std::path::PathBuf::from(std::env::var("ORBIT_FULL_DIR").unwrap());
        let target = dir.join("notes.md");
        fs::write(&target, "old").unwrap();
        let error = replace_file(&target, &vec![b'x'; 1 << 20]).unwrap_err();
        println!("{error}");
        assert_eq!(fs::read_to_string(&target).unwrap(), "old");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }
    fn root(t: &tempfile::TempDir) -> String {
        t.path().to_string_lossy().into_owned()
    }
    #[test]
    fn only_missing_files_report_missing_to_review() {
        let t = tempfile::tempdir().unwrap();
        let r = root(&t);
        assert!(read_file(r.clone(), "gone.txt".into()).unwrap_err().starts_with("missing:"));
        assert!(!read_file(r, "../outside".into()).unwrap_err().starts_with("missing:"));
    }
    #[test]
    fn a_failed_replace_leaves_no_partial_file() {
        let t = tempfile::tempdir().unwrap();
        let target = t.path().join("taken");
        fs::create_dir(&target).unwrap();
        assert!(replace_file(&target, b"new").is_err());
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 1);
    }
    #[cfg(unix)]
    #[test]
    fn a_link_stays_a_link_and_its_target_keeps_its_mode() {
        use std::os::unix::fs::PermissionsExt;
        let t = tempfile::tempdir().unwrap();
        let (real, link) = (t.path().join("run.sh"), t.path().join("link"));
        fs::write(&real, "old").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("run.sh", &link).unwrap();
        replace_file(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "new");
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o755);
    }
    #[test]
    fn a_refused_rename_writes_in_place_and_a_full_disk_does_not() {
        let t = tempfile::tempdir().unwrap();
        let target = t.path().join("notes.md");
        fs::write(&target, "old").unwrap();
        replace_with(&target, b"new", |_, _| Err(std::io::ErrorKind::PermissionDenied.into())).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert!(replace_with(&target, b"half", |_, _| Err(std::io::ErrorKind::StorageFull.into())).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 1);
    }
    #[test]
    fn a_passing_refusal_is_tried_again() {
        let mut tries = 0;
        let done = retry(
            || {
                tries += 1;
                if tries < 3 { Err(std::io::ErrorKind::PermissionDenied.into()) } else { Ok(()) }
            },
            |e| e.kind() == std::io::ErrorKind::PermissionDenied,
        );
        assert!(done.is_ok() && tries == 3);
    }
    #[test]
    fn a_leftover_is_in_no_save_point_or_diff_of_a_worktree() {
        let t = tempfile::tempdir().unwrap();
        let (repo, tree) = (t.path().join("repo"), t.path().join("tree"));
        fs::create_dir(&repo).unwrap();
        let git = |dir: &Path, args: &[&str]| crate::git::run(dir, args).unwrap();
        for args in [&["init", "-q", "-b", "main"][..], &["config", "user.name", "t"], &["config", "user.email", "t@t"], &["commit", "-q", "--allow-empty", "-m", "start"]] {
            git(&repo, args);
        }
        git(&repo, &["worktree", "add", "-q", "-b", "work", tree.to_str().unwrap()]);
        replace_file(&tree.join("a.txt"), b"a").unwrap();
        fs::write(tree.join(format!("{LEFTOVER}crashed")), "half").unwrap();
        assert!(crate::trunk::commit_save_point(&tree, "wip: x").unwrap());
        assert_eq!(git(&tree, &["show", "--name-only", "--format=", "HEAD"]).trim(), "a.txt");
        assert_eq!(git(&tree, &["status", "--porcelain"]), "");
    }
    #[test]
    fn write_read_conflict() {
        let t = tempfile::tempdir().unwrap();
        let r = root(&t);
        let m = write_file(r.clone(), "new/a.txt".into(), "hello\n".into(), None).unwrap();
        let f = read_file(r.clone(), "new/a.txt".into()).unwrap();
        assert_eq!(f.text.as_deref(), Some("hello\n"));
        assert_eq!(f.mtime, m);
        assert_eq!(f.size, 6);
        let e = write_file(r.clone(), "new/a.txt".into(), "bad".into(), Some(m - 100)).unwrap_err();
        assert!(e.starts_with("conflict:"));
        assert_eq!(fs::read_to_string(t.path().join("new/a.txt")).unwrap(), "hello\n");
        write_file(r.clone(), "new/a.txt".into(), "next".into(), Some(m + 1)).unwrap();
        assert_eq!(read_file(r, "new/a.txt".into()).unwrap().text.as_deref(), Some("next"));
    }
    #[test]
    fn binary_and_large() {
        let t = tempfile::tempdir().unwrap();
        let r = root(&t);
        for (name, bytes) in [("nul-byte", vec![b'a', 0]), ("invalid", vec![0xff])] {
            fs::write(t.path().join(name), bytes).unwrap();
            let f = read_file(r.clone(), name.into()).unwrap();
            assert!(f.binary && f.text.is_none());
        }
        let f = fs::File::create(t.path().join("large")).unwrap();
        f.set_len(5 * 1024 * 1024 + 1).unwrap();
        drop(f);
        let f = read_file(r, "large".into()).unwrap();
        assert!(f.too_large && f.text.is_none());
    }
    #[test]
    fn directory_order_ignore_and_quick_open() {
        let t = tempfile::tempdir().unwrap();
        let r = root(&t);
        for d in ["Zdir", "adir", ".git", "nested"] {
            fs::create_dir(t.path().join(d)).unwrap();
        }
        for f in ["Z.txt", "a.txt", "skip.txt", ".hidden", "nested/no.txt", "nested/yes.rs"] {
            fs::write(t.path().join(f), "x").unwrap();
        }
        fs::write(t.path().join(".gitignore"), "skip.txt\n*.txt\n!a.txt\n!Z.txt\n").unwrap();
        fs::write(t.path().join("nested/.gitignore"), "!yes.rs\n").unwrap();
        let list = list_dir(r.clone(), "".into()).unwrap();
        let dirs: Vec<_> = list.iter().filter(|e| e.dir).map(|e| e.name.as_str()).collect();
        assert_eq!(dirs, ["adir", "nested", "Zdir"]);
        assert!(list.iter().find(|e| e.name == "skip.txt").unwrap().ignored);
        assert!(!list.iter().find(|e| e.name == "a.txt").unwrap().ignored);
        assert!(!list.iter().any(|e| e.name == ".git"));
        let nested = list_dir(r.clone(), "nested".into()).unwrap();
        assert!(nested.iter().find(|e| e.name == "no.txt").unwrap().ignored);
        let files = list_files(r).unwrap();
        assert!(files.contains(&".hidden".into()));
        assert!(!files.contains(&"skip.txt".into()));
        assert!(files.contains(&"nested/yes.rs".into()));
    }
    #[test]
    fn create_rename_guards() {
        let t = tempfile::tempdir().unwrap();
        let r = root(&t);
        create(r.clone(), "dir".into(), true).unwrap();
        create(r.clone(), "dir/a".into(), false).unwrap();
        create(r.clone(), "dir/b".into(), false).unwrap();
        assert!(rename(r.clone(), "dir/a".into(), "dir/b".into()).is_err());
        rename(r.clone(), "dir/a".into(), "dir/c".into()).unwrap();
        assert!(delete(r.clone(), "../outside".into()).is_err());
        assert!(delete(r.clone(), "".into()).is_err());
        assert!(rename(r, "".into(), "other".into()).is_err());
    }
    #[test]
    fn revisions_from_subfolder() {
        let t = tempfile::tempdir().unwrap();
        let r = root(&t);
        assert!(file_at(r.clone(), "missing".into(), "HEAD".into()).unwrap().is_none());
        let git = |args: &[&str]| crate::git::run(t.path(), args).unwrap();
        git(&["init", "-q", "-b", "main"]);
        fs::create_dir(t.path().join("sub")).unwrap();
        fs::write(t.path().join("sub/a"), "base\n\n").unwrap();
        git(&["add", "."]);
        git(&["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qm", "base"]);
        git(&["checkout", "-qb", "feature"]);
        fs::write(t.path().join("sub/a"), "head\n").unwrap();
        git(&["add", "."]);
        git(&["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qm", "head"]);
        let sub = t.path().join("sub").to_string_lossy().into_owned();
        assert_eq!(file_at(sub.clone(), "a".into(), "HEAD".into()).unwrap().as_deref(), Some("head\n"));
        assert_eq!(file_at(sub.clone(), "a".into(), "base".into()).unwrap().as_deref(), Some("base\n\n"));
        assert!(file_at(sub, "missing".into(), "HEAD".into()).unwrap().is_none());
    }
    #[test]
    fn historical_files_are_guarded_and_do_not_change_worktree() {
        let t=tempfile::tempdir().unwrap(); let r=root(&t);
        let git=|args:&[&str]|crate::git::run(t.path(),args).unwrap();
        git(&["init","-q","-b","main"]);
        fs::write(t.path().join("a.txt"),"before\n").unwrap(); git(&["add","."]);
        git(&["-c","user.name=t","-c","user.email=t@e.x","commit","-qm","first"]);
        let first=git(&["rev-parse","HEAD"]);
        fs::write(t.path().join("a.txt"),"after\n").unwrap(); git(&["add","."]);
        git(&["-c","user.name=t","-c","user.email=t@e.x","commit","-qm","second"]);
        let second=git(&["rev-parse","HEAD"]);
        fs::write(t.path().join("a.txt"),"unsaved on disk\n").unwrap();
        assert_eq!(file_at_commit(r.clone(),"a.txt".into(),first.clone()).unwrap().as_deref(),Some("before\n"));
        assert!(file_at_commit(r.clone(),"missing.txt".into(),first.clone()).unwrap().is_none());
        assert!(file_at_commit(r.clone(),"../escape".into(),first.clone()).is_err());
        for sha in ["HEAD", "--help", "abc:foo", "123456g"] { assert!(file_at_commit(r.clone(),"a.txt".into(),sha.into()).is_err()); }
        let changes=turn_changes(r.clone(),second.clone(),Some(first),Some("a.txt".into())).unwrap();
        assert_eq!(changes.files,vec!["a.txt"]); assert!(changes.diff.contains("+after")); assert!(changes.diff.contains("-before"));
        assert!(turn_changes(r.clone(),second.clone(),Some(second.clone()),None).unwrap().files.is_empty());
        assert!(turn_changes(r,second,None,Some("../escape".into())).is_err());
        assert_eq!(fs::read_to_string(t.path().join("a.txt")).unwrap(),"unsaved on disk\n");
    }

}
