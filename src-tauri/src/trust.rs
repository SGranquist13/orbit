//! Project trust and the folders Code and terminals may open.
//!
//! A repository is untrusted until the user says otherwise: nothing from it may run (agents,
//! one-shot analysis, checks and installs, setup and run scripts, terminals). Reading stays allowed.
//! Code and terminals only accept folders Orbit already knows: repositories, workspace worktrees,
//! attached folders and folders picked in a native dialog that Rust opened.
use crate::{db::Db, AppState};
use std::path::{Path, PathBuf};

/// Settings key holding the folders picked through `code_pick_folder`. Not writable by the webview.
const FOLDERS: &str = "code_folders";
const MAX_FOLDERS: usize = 100;

/// A folder Orbit knows, and the repository whose trust governs it (none for a plain folder).
pub struct Place {
    path: String,
    repo: Option<String>,
}

/// The deepest registered project containing `path`: a folder inside one is governed by it.
pub(crate) fn owner<'a>(repos: &'a [crate::db::Repo], path: &Path) -> Option<&'a crate::db::Repo> {
    let canonical = |p: &Path| dunce::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let path = canonical(path);
    let roots = repos.iter().map(|r| (canonical(Path::new(&r.path)), r));
    roots.filter(|(root, _)| path.starts_with(root)).max_by_key(|(root, _)| root.components().count()).map(|(_, r)| r)
}

impl Db {
    pub fn set_repo_trusted(&self, repo_id: &str, trusted: bool) -> anyhow::Result<crate::db::Repo> {
        self.conn.execute("UPDATE repos SET trusted = ?2 WHERE id = ?1", rusqlite::params![repo_id, trusted])?;
        self.repo(repo_id)
    }

    /// `what` names the blocked action, e.g. "starting an agent".
    pub fn require_trusted_repo(&self, repo_id: &str, what: &str) -> anyhow::Result<()> {
        let repo = self.repo(repo_id)?;
        anyhow::ensure!(
            repo.trusted,
            "Blocked {what}: the project \"{}\" is not trusted. You can trust it from New chat or Settings.",
            repo.name
        );
        Ok(())
    }

    /// For callers that only hold a worktree path (check runs). Unknown paths are refused.
    pub fn require_trusted_worktree(&self, path: &Path, what: &str) -> anyhow::Result<()> {
        let workspace = self.all_workspaces()?.into_iter().find(|w| Path::new(&w.path) == path);
        let workspace = workspace.ok_or_else(|| anyhow::anyhow!("Blocked {what}: this folder is not a workspace"))?;
        self.require_trusted_repo(&workspace.repo_id, what)
    }

    pub(crate) fn picked_folders(&self) -> anyhow::Result<Vec<String>> {
        Ok(self.setting(FOLDERS)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    pub fn add_picked_folder(&self, path: &str) -> anyhow::Result<()> {
        let mut folders = self.picked_folders()?;
        folders.retain(|f| f != path);
        folders.insert(0, path.to_string());
        folders.truncate(MAX_FOLDERS);
        self.set_setting(FOLDERS, &serde_json::to_string(&folders)?)
    }

    /// Each folder that belongs to a project, with that project's trust.
    pub fn project_folders(&self) -> anyhow::Result<Vec<(PathBuf, bool)>> {
        let repos = self.repos()?;
        let trusted = |id: &str| repos.iter().any(|r| r.id == id && r.trusted);
        Ok(self.places()?.into_iter().filter_map(|p| p.repo.map(|id| (PathBuf::from(p.path), trusted(&id)))).collect())
    }

    /// Every folder Code and terminals may open. Remote workspaces are not on this PC.
    pub fn places(&self) -> anyhow::Result<Vec<Place>> {
        let repos = self.repos()?;
        let owner = |path: &str| owner(&repos, Path::new(path)).map(|r| r.id.clone());
        let mut places: Vec<Place> = repos.iter().map(|r| Place { path: r.path.clone(), repo: Some(r.id.clone()) }).collect();
        for ws in self.all_workspaces()? {
            if ws.target_id.is_some() {
                continue;
            }
            for a in self.attachments(&ws.id)? {
                // An editable copy of a registered project follows that project's trust.
                if let Some(worktree) = a.worktree_path {
                    places.push(Place { path: worktree, repo: owner(&a.path).or_else(|| Some(ws.repo_id.clone())) });
                }
                places.push(Place { repo: owner(&a.path), path: a.path });
            }
            places.push(Place { path: ws.path, repo: Some(ws.repo_id) });
        }
        places.extend(self.picked_folders()?.into_iter().map(|path| Place { path, repo: None }));
        Ok(places)
    }
}

/// Tells the git runner which folders belong to untrusted projects. Call after anything changes that.
pub fn sync_git(state: &AppState) {
    // Bound first: the db lock is released before touching the disk.
    let projects = state.db().project_folders();
    if let Ok(projects) = projects {
        crate::git::set_projects(projects);
    }
}

/// `root` canonicalised, when it is or is inside a known place, with the repositories that govern it:
/// those of the deepest repository-owned place containing it. Components are compared, never
/// prefixes; canonicalising settles links, separators and (on Windows) letter case.
fn locate(places: &[Place], root: &Path) -> Result<(PathBuf, Vec<String>), String> {
    let root = dunce::canonicalize(root).map_err(|e| format!("Cannot open {}: {e}", root.display()))?;
    let mut known = false;
    let mut depth = 0;
    let mut owners = vec![];
    for place in places {
        // A place that no longer exists, or cannot be resolved, grants nothing.
        let Ok(path) = dunce::canonicalize(&place.path) else { continue };
        if !root.starts_with(&path) {
            continue;
        }
        known = true;
        let Some(repo) = &place.repo else { continue };
        let n = path.components().count();
        if n > depth {
            depth = n;
            owners.clear();
        }
        if n == depth {
            owners.push(repo.clone());
        }
    }
    if !known {
        return Err(format!("{} is not a folder Orbit knows. Use Open folder to choose it.", root.display()));
    }
    Ok((root, owners))
}

/// The check behind every Code command. Returns the canonical root.
pub fn allowed_root(state: &AppState, root: &str) -> Result<PathBuf, String> {
    let root = Path::new(root);
    crate::agent::transport::refuse_remote(root, crate::agent::transport::Feature::CodeView)?;
    // Bound first: the db lock is released before touching the disk.
    let places = state.db().places().map_err(crate::err)?;
    locate(&places, root).map(|(root, _)| root)
}

/// The check behind `pty_open`: a known folder whose project, if it has one, is trusted.
pub fn allowed_terminal(state: &AppState, cwd: &str) -> Result<PathBuf, String> {
    let cwd = Path::new(cwd);
    crate::agent::transport::refuse_remote(cwd, crate::agent::transport::Feature::Terminal)?;
    let places = state.db().places().map_err(crate::err)?;
    let (cwd, owners) = locate(&places, cwd)?;
    for repo in owners {
        state.db().require_trusted_repo(&repo, "opening a terminal").map_err(crate::err)?;
    }
    Ok(cwd)
}

/// Takes a project out of Orbit: its archived chats, backlog, routines, notes and settings go, the repository,
/// its branches and any worktree folder still on disk stay. Refused while it has open chats, so nothing
/// running or unsaved can be lost.
#[tauri::command]
pub async fn remove_repo(app: crate::AppHandle, state: tauri::State<'_, crate::AppState>, repo_id: String) -> crate::CmdResult<()> {
    let (repo, chats) = {
        // One lock for the check and the removal: no chat can open in between.
        let db = state.db();
        let repo = db.repo(&repo_id).map_err(crate::err)?;
        let open = db.workspaces().map_err(crate::err)?.iter().filter(|w| w.repo_id == repo_id).count();
        if open > 0 {
            let chats = if open == 1 { "1 open chat".to_string() } else { format!("{open} open chats") };
            return Err(format!("{} has {chats}. Archive {} first, then remove the project.", repo.name, if open == 1 { "it" } else { "them" }));
        }
        (repo, db.delete_repo_cascade(&repo_id).map_err(crate::err)?)
    };
    // No longer a project, so nothing it configures may run until it is added and trusted again.
    crate::git::distrust(Path::new(&repo.path));
    sync_git(&state);
    crate::code::pty::close_untrusted(&state);
    let _ = std::fs::remove_file(crate::memory::path(&state.home, &crate::memory::Scope::Repo(repo_id)));
    for id in &chats {
        for dir in [crate::images::images_dir(&state.home), crate::images::files_dir(&state.home)] {
            let _ = std::fs::remove_dir_all(dir.join(id));
        }
    }
    let _ = tauri::Emitter::emit(&app, "routines-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Repo, Workspace};
    use std::sync::{Arc, Mutex};

    fn state(home: &Path, db: Db) -> AppState {
        Arc::new(crate::Inner { db: Mutex::new(db), rate_limits: Mutex::default(), sessions: Mutex::default(), role_notices: Mutex::default(), home: home.into() })
    }

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn fixture(trusted: bool) -> (tempfile::TempDir, AppState) {
        let tmp = tempfile::tempdir().unwrap();
        for dir in ["repo/src", "repo-evil", "work/w", "extra", "picked", "outside"] {
            std::fs::create_dir_all(tmp.path().join(dir)).unwrap();
        }
        let db = Db::memory();
        db.insert_repo(&Repo { id: "r".into(), name: "demo".into(), path: text(&tmp.path().join("repo")), base_branch: "main".into(), trusted }).unwrap();
        db.insert_workspace(&Workspace { id: "w".into(), repo_id: "r".into(), path: text(&tmp.path().join("work/w")), ..Default::default() }).unwrap();
        db.add_attachment("w", &text(&tmp.path().join("extra"))).unwrap();
        let state = state(tmp.path(), db);
        (tmp, state)
    }

    #[test]
    fn roots_are_limited_to_known_places() {
        let (tmp, state) = fixture(true);
        let at = |p: &str| text(&tmp.path().join(p));
        for ok in ["repo", "repo/src", "work/w", "extra", "repo/src/.."] {
            assert!(allowed_root(&state, &at(ok)).is_ok(), "{ok}");
        }
        for refused in ["repo-evil", "outside", "work", "repo/..", "repo/missing", "missing"] {
            assert!(allowed_root(&state, &at(refused)).is_err(), "{refused}");
        }
        assert!(allowed_root(&state, &at("picked")).is_err());
        let picked = dunce::canonicalize(tmp.path().join("picked")).unwrap();
        state.db().add_picked_folder(&text(&picked)).unwrap();
        assert!(allowed_root(&state, &at("picked")).is_ok());
        assert!(allowed_terminal(&state, &at("picked")).is_ok());
    }

    #[test]
    fn a_folder_inside_an_untrusted_project_stays_untrusted_when_attached() {
        let (tmp, state) = fixture(true);
        let at = |p: &str| tmp.path().join(p);
        for dir in ["other/packages/x", "copy/packages/x"] {
            std::fs::create_dir_all(at(dir)).unwrap();
        }
        state.db().insert_repo(&Repo { id: "b".into(), name: "other".into(), path: text(&at("other")), base_branch: "main".into(), trusted: false }).unwrap();
        let a = state.db().add_attachment("w", &text(&at("other/packages/x"))).unwrap();
        state.db().set_attachment_editable(&a.id, true, Some((text(&at("copy/packages/x")).as_str(), "b1"))).unwrap();
        let folders = state.db().project_folders().unwrap();
        for dir in ["other/packages/x", "copy/packages/x"] {
            assert!(folders.contains(&(at(dir), false)), "{dir}: {folders:?}");
            assert!(allowed_terminal(&state, &text(&at(dir))).is_err(), "{dir}");
        }
    }

    #[test]
    fn git_is_told_which_folders_are_untrusted() {
        let (tmp, state) = fixture(false);
        let folders = state.db().project_folders().unwrap();
        for dir in ["repo", "work/w"] {
            assert!(folders.contains(&(tmp.path().join(dir), false)), "{dir}");
        }
        // An attached folder that is no project has no trust decision.
        assert!(!folders.iter().any(|(p, _)| p == &tmp.path().join("extra")));
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_a_known_place_are_refused() {
        let (tmp, state) = fixture(true);
        std::os::unix::fs::symlink(tmp.path().join("outside"), tmp.path().join("repo/link")).unwrap();
        assert!(allowed_root(&state, &text(&tmp.path().join("repo/link"))).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn case_and_separators_do_not_matter_on_windows() {
        let (tmp, state) = fixture(true);
        let spelled = text(&tmp.path().join("repo/src")).to_uppercase().replace('\\', "/");
        assert!(allowed_root(&state, &spelled).is_ok());
    }

    #[test]
    fn untrusted_projects_can_be_read_but_run_nothing() {
        let (tmp, state) = fixture(false);
        let repo = text(&tmp.path().join("repo"));
        let worktree = tmp.path().join("work/w");
        assert!(allowed_root(&state, &repo).is_ok());
        for cwd in [&repo, &text(&worktree), &text(&tmp.path().join("repo/src"))] {
            let error = allowed_terminal(&state, cwd).unwrap_err();
            assert!(error.contains("opening a terminal") && error.contains("not trusted"), "{error}");
        }
        // Picking a subfolder of an untrusted project does not make it trusted.
        let sub = dunce::canonicalize(tmp.path().join("repo/src")).unwrap();
        state.db().add_picked_folder(&text(&sub)).unwrap();
        assert!(allowed_terminal(&state, &text(&sub)).is_err());
        // An extra folder that is not a project has no trust decision.
        assert!(allowed_terminal(&state, &text(&tmp.path().join("extra"))).is_ok());
        let check = crate::turn_checks::run_check(&state, &worktree, "echo ran > ran.txt");
        assert!(!check.ok && check.output_tail.contains("not trusted"), "{}", check.output_tail);
        assert!(!worktree.join("ran.txt").exists());
        state.db().set_repo_trusted("r", true).unwrap();
        assert!(allowed_terminal(&state, &repo).is_ok());
    }

    #[test]
    fn upgrading_trusts_existing_projects_only() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("state.db");
        let old = rusqlite::Connection::open(&path)?;
        old.execute_batch("CREATE TABLE repos(id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, base_branch TEXT NOT NULL, created_at INTEGER NOT NULL);
            INSERT INTO repos VALUES ('old','old','/old','main',0); PRAGMA user_version=3;")?;
        drop(old);
        let db = Db::open(&path)?;
        assert!(db.repo("old")?.trusted);
        db.insert_repo(&Repo { id: "new".into(), name: "new".into(), path: "/new".into(), base_branch: "main".into(), trusted: false })?;
        assert!(db.require_trusted_repo("new", "starting an agent").is_err());
        db.set_repo_trusted("old", false)?;
        drop(db);
        // Reopening must not trust anything again.
        let db = Db::open(&path)?;
        assert!(!db.repo("old")?.trusted && !db.repo("new")?.trusted);
        Ok(())
    }

    #[test]
    fn removing_a_project_keeps_its_folder_and_refuses_with_open_chats() {
        let rig = crate::agent_tests::Rig::new(true);
        let remove = || tauri::async_runtime::block_on(remove_repo(rig.handle(), rig.state_of(), "r".into()));
        let error = remove().unwrap_err();
        assert!(error.contains("1 open chat"), "{error}");
        assert_eq!(rig.state.db().repos().unwrap().len(), 1, "nothing was removed");
        let path = rig.state.db().repo("r").unwrap().path;
        let files = crate::images::files_dir(&rig.state.home).join(&rig.ws);
        std::fs::create_dir_all(&files).unwrap();
        rig.state.db().archive_workspace(&rig.ws).unwrap();
        remove().unwrap();
        let db = rig.state.db();
        assert!(db.repos().unwrap().is_empty() && db.all_workspaces().unwrap().is_empty());
        assert!(Path::new(&path).is_dir() && !files.exists());
    }
}
