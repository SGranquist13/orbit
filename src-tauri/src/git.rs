use anyhow::anyhow;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{OnceLock, RwLock};

pub fn run(cwd: &Path, args: &[&str]) -> anyhow::Result<String> {
    exec("git", cwd, args)
}

/// Like `run`, preserving trailing whitespace for editor revision buffers.
pub fn run_raw(cwd: &Path, args: &[&str]) -> anyhow::Result<String> {
    exec_raw("git", cwd, args, None)
}

/// Like `run_raw`, on another index file, so a read leaves the real one alone. Local folders only.
pub fn run_raw_on(cwd: &Path, args: &[&str], index: Option<&Path>) -> anyhow::Result<String> {
    exec_raw("git", cwd, args, index)
}

/// Runs a CLI without a console window; errors carry its stderr.
pub fn exec(program: &str, cwd: &Path, args: &[&str]) -> anyhow::Result<String> {
    Ok(exec_raw(program, cwd, args, None)?.trim_end().to_string())
}

fn exec_raw(program: &str, cwd: &Path, args: &[&str], index: Option<&Path>) -> anyhow::Result<String> {
    // A workspace on an ssh host / sandbox: the same git or gh call, run on the target.
    if let Some(t) = crate::agent::transport::lookup(cwd) {
        let owned: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        let (wrapper, wrapped) = t.exec_argv(Some(&cwd.to_string_lossy()), program, &owned).expect("registered paths are remote");
        return crate::agent::transport::run_argv(&wrapper, &wrapped).map_err(|e| match program {
            "gh" => anyhow!(crate::gh::problem(&format!("{e:#}"))),
            _ => anyhow!("{program} {} failed: {e:#}", args.join(" ")),
        });
    }
    // Test hook (ORBIT_TEST_GH_SHIM): `gh` runs a local fake; unchanged for everything else.
    let (shimmed, mut shimmed_args) = crate::agent::transport::test_shim(program, args.iter().map(|a| a.to_string()).collect());
    let mut cmd = Command::new(shimmed);
    if (program == "git" || program == "gh") && is_untrusted(cwd) {
        let command = if program == "git" { &shimmed_args[subcommand(&shimmed_args)..] } else { &[][..] };
        let word = |i: usize| command.get(i).map(String::as_str);
        // A push to a folder on this PC runs that repository's own hooks, which are not listed here.
        if word(0) == Some("push") {
            return Err(anyhow!("Blocked git push: this project is not trusted. Trust it to push."));
        }
        // These only read refs and paths, so they still work when the configuration is refused:
        // adding a project needs them.
        let reads_only = word(0) == Some("rev-parse") || (word(0) == Some("symbolic-ref") && word(1) == Some("--short"));
        let hardened = harden(&mut cmd, cwd);
        if !reads_only {
            hardened?;
        }
        if program == "git" {
            shimmed_args = safe_args(shimmed_args);
        }
    }
    cmd.args(shimmed_args).current_dir(cwd);
    if let Some(index) = index {
        cmd.env("GIT_INDEX_FILE", index);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let out = match crate::agent::process::spawn_std(&mut cmd).and_then(|child| child.wait_with_output()) {
        Ok(o) => o,
        // Starting in a folder that is gone also reports NotFound.
        Err(_) if !cwd.is_dir() => return Err(anyhow!(missing_folder(cwd))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(anyhow!(not_installed(program))),
        Err(e) if program == "gh" => return Err(anyhow!("Couldn't start GitHub CLI: {e}")),
        Err(e) => return Err(anyhow::Error::new(e).context(format!("{program} {}", args.join(" ")))),
    };
    if !out.status.success() {
        if program == "gh" {
            return Err(anyhow!(crate::gh::problem(&String::from_utf8_lossy(&out.stderr))));
        }
        return Err(anyhow!(
            "{program} {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Known folders and whether their project is trusted. Git in an untrusted one must not run programs
/// named by that repository's own configuration.
static PROJECTS: RwLock<Vec<(PathBuf, bool)>> = RwLock::new(Vec::new());

fn canonical(path: &Path) -> PathBuf {
    dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Replaces the list (see `trust::sync_git`). The folder of a removed project stays untrusted until it is
/// listed again.
pub fn set_projects(projects: Vec<(PathBuf, bool)>) {
    let mut projects: Vec<(PathBuf, bool)> = projects.into_iter().map(|(p, trusted)| (canonical(&p), trusted)).collect();
    let mut current = PROJECTS.write().unwrap_or_else(|p| p.into_inner());
    let removed: Vec<_> = current.iter().filter(|(p, trusted)| !*trusted && !projects.iter().any(|(q, _)| q == p) && p.exists()).cloned().collect();
    projects.extend(removed);
    *current = projects;
}

/// Folders being added. Kept apart from the list, so a change to that meanwhile cannot lift them.
static LOOKING: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// Holds a folder untrusted while it is being looked at.
pub struct Looking(PathBuf);

impl Drop for Looking {
    fn drop(&mut self) {
        let mut all = crate::relock(&LOOKING);
        if let Some(at) = all.iter().position(|p| *p == self.0) {
            all.swap_remove(at);
        }
    }
}

pub fn look_at(path: &Path) -> Looking {
    let path = canonical(path);
    crate::relock(&LOOKING).push(path.clone());
    Looking(path)
}

/// Treats `path` as untrusted until it is listed.
pub fn distrust(path: &Path) {
    let path = canonical(path);
    PROJECTS.write().unwrap_or_else(|p| p.into_inner()).push((path, false));
}

/// The deepest listed folder containing `cwd` decides. Folders Orbit does not list are left alone.
fn is_untrusted(cwd: &Path) -> bool {
    let mut projects = PROJECTS.read().unwrap_or_else(|p| p.into_inner()).clone();
    projects.extend(crate::relock(&LOOKING).iter().map(|p| (p.clone(), false)));
    if projects.iter().all(|(_, trusted)| *trusted) {
        return false;
    }
    let cwd = canonical(cwd);
    let inside = projects.iter().filter(|(p, _)| cwd.starts_with(p));
    // At equal depth an untrusted entry wins.
    inside.max_by_key(|(p, trusted)| (p.components().count(), !*trusted)).is_some_and(|(_, trusted)| !*trusted)
}

/// For the few git calls that do not go through `exec`.
pub fn harden_if_untrusted(cmd: &mut Command, cwd: &Path) -> anyhow::Result<()> {
    if is_untrusted(cwd) {
        harden(cmd, cwd)?;
    }
    Ok(())
}

/// Overrides, at command scope, every setting through which the repository's configuration can name
/// a program. The user's own global and system values are kept. Fails when that can't be done, so
/// that git never runs unprotected.
fn harden(cmd: &mut Command, cwd: &Path) -> anyhow::Result<()> {
    static NO_HOOKS: OnceLock<String> = OnceLock::new();
    let no_hooks = NO_HOOKS.get_or_init(|| std::env::temp_dir().join(format!("orbit-no-hooks-{}", uuid::Uuid::new_v4())).to_string_lossy().into_owned());
    let listed = list_config("git", cwd)?;
    let overrides = overrides(&listed, no_hooks).map_err(|key| {
        anyhow!("Blocked git in this untrusted project: its .git/config sets `{key}`, which Orbit can't switch off safely. Trust the project, or remove that setting.")
    })?;
    let first = config_count();
    for (i, (key, value)) in overrides.iter().enumerate() {
        cmd.env(format!("GIT_CONFIG_KEY_{}", first + i), key).env(format!("GIT_CONFIG_VALUE_{}", first + i), value);
    }
    cmd.env("GIT_CONFIG_COUNT", (first + overrides.len()).to_string());
    Ok(())
}

fn config_count() -> usize {
    std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.parse().ok()).unwrap_or(0)
}

/// `git config --show-scope --null --list`, with a probe that proves this git also reads overrides
/// from the environment (2.31 or newer). Older ones would silently ignore all of them.
fn list_config(git: &str, cwd: &Path) -> anyhow::Result<String> {
    let first = config_count();
    let mut list = Command::new(git);
    list.args(["config", "--show-scope", "--null", "--list"]).current_dir(cwd).stdin(std::process::Stdio::null());
    list.env(format!("GIT_CONFIG_KEY_{first}"), "orbit.probe").env(format!("GIT_CONFIG_VALUE_{first}"), "1").env("GIT_CONFIG_COUNT", (first + 1).to_string());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        list.creation_flags(0x0800_0000);
    }
    let out = match list.output() {
        Ok(out) => out,
        Err(_) if !cwd.is_dir() => return Err(anyhow!(missing_folder(cwd))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(anyhow!(not_installed("git"))),
        Err(e) => return Err(anyhow::Error::new(e).context("git config --list")),
    };
    let listed = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.status.success() || !listed.contains("command\0orbit.probe\n1\0") {
        return Err(anyhow!(
            "Blocked git in this untrusted project: Orbit couldn't check its configuration. Update Git to 2.31 or newer, or trust the project. {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(listed)
}

/// `listed` is `git config --show-scope --null --list`. `Err` holds a key of the repository that
/// names, or may name, a program and can't be overridden.
fn overrides(listed: &str, no_hooks: &str) -> Result<Vec<(String, String)>, String> {
    let mut out: Vec<(String, String)> = [
        ("core.fsmonitor", "false"),
        ("core.hooksPath", no_hooks),
        ("core.alternateRefsCommand", "true"),
        ("log.showSignature", "false"),
        // Signing runs gpg.program or gpg.ssh.defaultKeyCommand.
        ("commit.gpgSign", "false"),
        ("tag.gpgSign", "false"),
        ("tag.forceSignAnnotated", "false"),
        ("push.gpgSign", "false"),
        ("protocol.ext.allow", "never"),
        ("protocol.git.allow", "never"),
        ("fetch.recurseSubmodules", "false"),
        ("submodule.recurse", "false"),
        ("status.submoduleSummary", "false"),
        ("diff.submodule", "short"),
        ("maintenance.auto", "false"),
        ("gc.auto", "0"),
    ]
    .iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();

    let mut fields = listed.split('\0');
    let (mut theirs, mut local) = (vec![], vec![]);
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        let entry = entry.split_once('\n').unwrap_or((entry, "true"));
        if matches!(scope, "local" | "worktree") { local.push(entry) } else { theirs.push(entry) }
    }
    let user = |key: &str| theirs.iter().rev().find(|(k, _)| *k == key).map(|(_, v)| v.to_string());
    let mut push = |key: &str, value: String| out.push((key.to_string(), value));
    let is_helper = |k: &str| k.starts_with("credential.") && k.ends_with(".helper");
    if local.iter().any(|(k, _)| is_helper(k)) {
        // An empty value clears every helper collected so far; then the user's own are added back.
        push("credential.helper", String::new());
        for (k, v) in theirs.iter().filter(|(k, _)| is_helper(k)) {
            push(k, v.to_string());
        }
    }
    for (key, _) in &local {
        // `section.name` or `section.subsection.name`; a subsection may hold dots and spaces.
        let Some((section, rest)) = key.split_once('.') else { continue };
        let (subsection, name) = match rest.rsplit_once('.') {
            Some((subsection, name)) => (Some(subsection), name),
            None => (None, rest),
        };
        let mut keep = |fallback: &str| push(key, user(key).unwrap_or_else(|| fallback.into()));
        match (section, name) {
            ("core", "sshcommand") => keep("ssh"),
            ("core", "askpass") => keep(""),
            ("core", "editor") | ("sequence", "editor") => keep("true"),
            ("core", "alternaterefscommand") => {}
            ("filter", "clean" | "smudge" | "process") => keep(""),
            ("filter", "required") => keep("false"),
            ("merge", "driver") => keep("false"),
            ("remote", "uploadpack") => push(key, "git-upload-pack".into()),
            ("remote", "receivepack") => push(key, "git-receive-pack".into()),
            ("submodule", "fetchrecursesubmodules") => push(key, "false".into()),
            ("gpg", "program") => keep(match subsection {
                Some("ssh") => "ssh-keygen",
                Some("x509") => "gpgsm",
                _ => "gpg",
            }),
            ("gpg", "defaultkeycommand") => keep("true"),
            // Git 2.54 runs these whatever core.hooksPath says.
            ("hook", _) => {
                if let Some(hook) = subsection {
                    push(&format!("hook.{hook}.enabled"), "false".into());
                }
            }
            // An included file can apply to some branches or worktrees only, or appear later.
            ("include" | "includeif", "path") => return Err(key.to_string()),
            // Picks a `git-remote-<value>` program.
            ("remote", "vcs") => return Err(key.to_string()),
            // git-lfs reads these when the user's own filters run it.
            ("lfs", "path" | "clean" | "smudge") if subsection.is_some() => return Err(key.to_string()),
            // Ignored by git in a repository's own configuration.
            ("uploadpack", "packobjectshook") => {}
            // Only for commands Orbit never runs, or switched off by `safe_args` (diff).
            ("alias" | "pager" | "diff" | "difftool" | "mergetool" | "trailer" | "browser" | "man" | "guitool" | "instaweb" | "sendemail" | "imap" | "tar", _) => {}
            // Anything else that sounds like a program is refused rather than guessed at.
            _ if ["command", "cmd", "program", "hook"].iter().any(|end| name.ends_with(end)) => return Err(key.to_string()),
            _ => {}
        }
    }
    Ok(out)
}

/// Where the git subcommand is, after global options.
fn subcommand(args: &[String]) -> usize {
    let mut i = 0;
    while i < args.len() && args[i].starts_with('-') {
        i += if args[i] == "-c" { 2 } else { 1 };
    }
    i.min(args.len())
}

/// External diff and text conversion programs cannot be switched off by configuration alone.
fn safe_args(mut args: Vec<String>) -> Vec<String> {
    let i = subcommand(&args);
    let flags: &[&str] = match args.get(i).map(String::as_str) {
        Some("diff" | "show" | "log") => &["--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"],
        Some("status") => &["--ignore-submodules=dirty"],
        Some("blame") => &["--no-textconv"],
        _ => return args,
    };
    args.splice(i + 1..i + 1, flags.iter().map(|f| f.to_string()));
    args
}

/// What users see when a worktree or project folder was moved or deleted outside Orbit.
pub fn missing_folder(path: &Path) -> String {
    format!("The folder {} is missing. Put it back, or for a chat, archive it and restore it to recreate the folder from its branch.", path.display())
}

/// "`gh` is not installed or not on PATH (…)": what users see when a tool can't be spawned.
pub fn not_installed(program: &str) -> String {
    let hint = match program {
        "git" => "install it from git-scm.com",
        "gh" => "install it from cli.github.com and run `gh auth login`",
        "claude" => "install Claude Code from claude.com/claude-code",
        "codex" => "install the Codex CLI (npm i -g @openai/codex)",
        _ => "install it and make sure it is on your PATH",
    };
    format!("`{program}` is not installed or not on PATH ({hint})")
}

/// True when `git` can be spawned at all.
pub fn git_available() -> bool {
    !matches!(run(Path::new("."), &["--version"]), Err(e) if e.to_string().contains("is not installed"))
}

pub fn toplevel(path: &Path) -> anyhow::Result<PathBuf> {
    Ok(PathBuf::from(run(path, &["rev-parse", "--show-toplevel"])?))
}

/// Where an attached folder sits in its repository, for making it editable: `(repo toplevel, path of
/// the folder relative to it)` (empty for the root). A folder merely *inside* some parent repo is
/// only accepted when that repo actually tracks it (it has tracked files and is not git-ignored):
/// otherwise a worktree of the parent would contain none of it (e.g. a scratch dir under a repo's
/// ignored `.e2e/`). A tracked subfolder (monorepo package) is fine; its worktree is the whole repo.
pub fn editable_location(folder: &Path) -> Result<(PathBuf, PathBuf), String> {
    let top = toplevel(folder).map_err(|_| "Only git repositories can be made editable".to_string())?;
    let (cf, ct) = (crate::related::canonical(folder), crate::related::canonical(&top));
    let rel = match cf.strip_prefix(&ct) {
        Ok(r) => r.to_path_buf(),
        Err(_) => {
            // Windows drive-letter case or 8.3 differences: compare case-insensitively as strings.
            let (a, b) = (cf.to_string_lossy().to_lowercase(), ct.to_string_lossy().to_lowercase());
            match a.strip_prefix(&b) {
                Some(r) => PathBuf::from(r.trim_start_matches(['/', '\\'])),
                None => return Err("Only git repositories can be made editable".into()),
            }
        }
    };
    if rel.as_os_str().is_empty() {
        return Ok((top, rel));
    }
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    let not_repo = || {
        format!(
            "Only git repositories can be made editable: this folder is inside {} but is not tracked by it (ignored or untracked); attach the repository itself",
            top.display()
        )
    };
    // `check-ignore -q` exits 0 when ignored, 1 when not; any other failure leaves us to ls-files.
    if run(&top, &["check-ignore", "-q", "--", &rel_str]).is_ok() {
        return Err(not_repo());
    }
    match run(&top, &["ls-files", "--", &rel_str]) {
        Ok(s) if !s.is_empty() => Ok((top, rel)),
        _ => Err(not_repo()),
    }
}

/// `origin/HEAD` if known, else `main`/`master` if present, else the current branch.
pub fn default_branch(repo: &Path) -> String {
    if let Ok(r) = run(repo, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) {
        return r.trim_start_matches("origin/").to_string();
    }
    for b in ["main", "master"] {
        if run(repo, &["rev-parse", "--verify", "--quiet", b]).is_ok() {
            return b.to_string();
        }
    }
    run(repo, &["branch", "--show-current"]).unwrap_or_else(|_| "main".into())
}

/// First line of a task as a chat title: at most `max` characters, cut after a whole word.
pub fn short_title(task: &str, max: usize) -> String {
    let line = task.trim().lines().next().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let kept: String = line.chars().take(max).collect();
    // One very long word has nowhere better to be cut.
    let cut = match kept.rfind(' ') {
        Some(at) if at > max / 2 => kept[..at].to_string(),
        _ => kept.chars().take(max - 1).collect(),
    };
    format!("{}…", cut.trim_end_matches(|c: char| c.is_whitespace() || ".,:;–-".contains(c)))
}

/// Lowercase, dash-separated, max 40 chars: "Fix Onboarding Crash!" -> "fix-onboarding-crash".
pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out: String = out.trim_end_matches('-').chars().take(40).collect();
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "task".into() } else { out }
}

pub fn create_worktree(repo: &Path, path: &Path, branch: &str, base: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // Prefer the freshest base; fall back to the local branch when offline / no remote.
    let _ = run(repo, &["fetch", "origin", base, "--quiet"]);
    let origin_base = format!("origin/{base}");
    let start = if run(repo, &["rev-parse", "--verify", "--quiet", &origin_base]).is_ok() {
        origin_base
    } else {
        base.to_string()
    };
    if run(repo, &["rev-parse", "--verify", "--quiet", &format!("{start}^{{commit}}")]).is_err() && repo.is_dir() {
        if run(repo, &["rev-list", "-n1", "--all"]).is_ok_and(|commits| commits.is_empty()) {
            return Err(anyhow!("This project has no commits yet. Make a first commit, then try again."));
        }
        return Err(anyhow!("The base branch `{base}` no longer exists in this project. Create or fetch a branch with that name, then try again."));
    }
    add_with_new_branch(repo, path, branch, &start)
}

fn add_with_new_branch(repo: &Path, path: &Path, branch: &str, start: &str) -> anyhow::Result<()> {
    // Not `branch_exists`: it reads a failed lookup as "no", and the branch is deleted below on that answer.
    let existed = !run(repo, &["for-each-ref", &format!("refs/heads/{branch}")]).is_ok_and(|refs| refs.is_empty());
    if let Err(error) = run(repo, &["worktree", "add", "-b", branch, &path.to_string_lossy(), start]) {
        // Git can create the branch and then fail on the folder. Don't leave it behind.
        if !existed {
            let _ = run(repo, &["branch", "-D", branch]);
        }
        return Err(error);
    }
    Ok(())
}

/// A new branch at `start` (an existing branch or ref), e.g. a branch checked out for review.
pub fn create_worktree_from(repo: &Path, path: &Path, branch: &str, start: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    add_with_new_branch(repo, path, branch, start)
}

/// Attach a worktree to an existing local branch without resetting it.
pub fn create_worktree_existing(repo: &Path, path: &Path, branch: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
    run(repo, &["worktree", "add", &path.to_string_lossy(), branch])?;
    Ok(())
}

/// Undoes a worktree and branch created moments ago, before anything could be written in it.
pub fn discard_new_worktree(repo: &Path, path: &Path, branch: &str) {
    if remove_worktree(repo, path).is_ok() {
        let _ = run(repo, &["branch", "-D", branch]);
    }
}

/// Removes the worktree folder. A folder that is already gone is fine: stale records are pruned.
pub fn remove_worktree(repo: &Path, path: &Path) -> anyhow::Result<()> {
    if !path.exists() {
        let _ = run(repo, &["worktree", "prune"]);
        return Ok(());
    }
    for attempt in 0..5 {
        let error = match run(repo, &["worktree", "remove", "--force", &path.to_string_lossy()]) {
            Ok(_) => return Ok(()),
            Err(error) => error,
        };
        if !path.exists() {
            let _ = run(repo, &["worktree", "prune"]);
            return Ok(());
        }
        // Git can remove the metadata and files before Windows releases the agent's cwd handle,
        // leaving an empty, unregistered folder behind.
        if error.to_string().contains("not a working tree") || !path.join(".git").exists() {
            let _ = run(repo, &["worktree", "prune"]);
            for cleanup_attempt in 0..5 {
                // Only an already-emptied folder: never recursively delete something git didn't clear.
                let result = std::fs::remove_dir(path);
                if !path.exists() {
                    return Ok(());
                }
                if let Err(error) = result {
                    if cleanup_attempt == 4 {
                        return Err(error.into());
                    }
                }
                if cleanup_attempt < 4 {
                    std::thread::sleep(std::time::Duration::from_millis(150 << cleanup_attempt));
                }
            }
        }
        if attempt == 4 {
            return Err(error);
        }
        std::thread::sleep(std::time::Duration::from_millis(150 << attempt));
    }
    unreachable!()
}

/// `git status` for deciding whether work would be lost. Untracked files always count, even when the
/// user's `status.showUntrackedFiles` hides them.
const STATUS: [&str; 3] = ["status", "--porcelain", "--untracked-files=normal"];

/// Up to `limit` paths with uncommitted or untracked changes. An error means "could not tell", never clean.
pub fn dirty_paths(worktree: &Path, limit: usize) -> anyhow::Result<Vec<String>> {
    Ok(run(worktree, &STATUS)?.lines().filter(|l| l.len() > 3).map(|l| l[3..].trim().to_string()).take(limit).collect())
}

/// Re-attaches an existing branch as a worktree at `path` (used when restoring an archived workspace).
pub fn add_existing_worktree(repo: &Path, path: &Path, branch: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // Drop records of worktrees whose folders were deleted by hand, or git refuses the branch as "in use".
    let _ = run(repo, &["worktree", "prune"]);
    run(repo, &["worktree", "add", &path.to_string_lossy(), branch])?;
    Ok(())
}

pub fn branch_exists(repo: &Path, branch: &str) -> bool {
    run(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok()
}

/// Local branches fully merged into `origin/<base>` (after a fetch), else into local `<base>`.
pub fn merged_branches(repo: &Path, base: &str) -> Vec<String> {
    let _ = run(repo, &["fetch", "origin", base, "--quiet"]);
    let origin_base = format!("origin/{base}");
    let target = if run(repo, &["rev-parse", "--verify", "--quiet", &origin_base]).is_ok() { origin_base } else { base.to_string() };
    run(repo, &["branch", "--merged", &target, "--format=%(refname:short)"])
        .map(|o| o.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default()
}

/// Commits reachable from HEAD but not from `base_ref`: the work this branch added. None when git can't say.
pub fn commits_ahead(worktree: &Path, base_ref: &str) -> Option<u32> {
    run(worktree, &["rev-list", "--count", &format!("{base_ref}..HEAD")]).ok()?.trim().parse().ok()
}

/// True if the branch ever moved past its creation (a fresh branch is trivially "merged" into its base).
pub fn branch_has_own_commits(repo: &Path, branch: &str) -> bool {
    run(repo, &["reflog", "show", "--format=%gs", &format!("refs/heads/{branch}")])
        .map(|o| o.lines().filter(|l| !l.trim().is_empty()).count() > 1)
        .unwrap_or(false)
}

/// True when the worktree has no uncommitted or untracked changes; false when git can't tell.
pub fn is_clean(worktree: &Path) -> bool {
    run(worktree, &STATUS).map(|s| s.is_empty()).unwrap_or(false)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    pub untracked: bool,
    /// Fingerprint of the file's text on disk, so an edit that keeps the line counts still shows.
    /// None for a deleted file and for remote worktrees.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
}

fn file_stamp(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    // The list is refreshed often: a huge file is told apart by its size and time instead of being read.
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > 4 * 1024 * 1024 {
        let time = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
        return Some(format!("{}-{}", meta.len(), time.as_nanos()));
    }
    let bytes = std::fs::read(path).ok()?;
    Some(Sha256::digest(&bytes)[..8].iter().map(|b| format!("{b:02x}")).collect())
}

/// Merge base used for workspace changes, falling back to HEAD for a new base.
pub fn changes_merge_base(worktree: &Path, base: &str) -> String {
    let origin_base = format!("origin/{base}");
    run(worktree, &["merge-base", "HEAD", &origin_base])
        .or_else(|_| run(worktree, &["merge-base", "HEAD", base]))
        .unwrap_or_else(|_| "HEAD".into())
}

/// Everything this workspace changed relative to where it branched from base:
/// committed + uncommitted tracked changes, plus untracked files.
pub fn changes(worktree: &Path, base: &str) -> anyhow::Result<Vec<FileChange>> {
    let merge_base = changes_merge_base(worktree, base);

    let mut out: Vec<FileChange> = run(worktree, &["diff", "--numstat", &merge_base])?
        .lines()
        .filter_map(parse_numstat)
        .collect();
    let remote = crate::agent::transport::is_remote_path(worktree);
    let remote_counts = if remote { remote_untracked_lines(worktree) } else { HashMap::new() };
    for path in run(worktree, &["ls-files", "--others", "--exclude-standard"])?.lines() {
        let additions = if remote {
            remote_counts.get(path).copied().unwrap_or(0)
        } else {
            std::fs::read_to_string(worktree.join(path)).map(|s| s.lines().count() as u32).unwrap_or(0)
        };
        out.push(FileChange { path: path.to_string(), additions, deletions: 0, untracked: true, stamp: None });
    }
    if !remote {
        for file in &mut out {
            file.stamp = file_stamp(&worktree.join(&file.path));
        }
    }
    Ok(out)
}

/// Line counts of the untracked files of a remote worktree in one call (`wc -l`); empty when it fails.
fn remote_untracked_lines(worktree: &Path) -> HashMap<String, u32> {
    let script = "git ls-files --others --exclude-standard -z | xargs -0 -r wc -l";
    let counts = exec("sh", worktree, &["-c", script]).unwrap_or_default();
    parse_wc_lines(&counts)
}

/// `wc -l` output for several files (`   12 path`, plus a trailing `total` line) as path -> lines.
pub fn parse_wc_lines(out: &str) -> HashMap<String, u32> {
    let mut rows: Vec<(String, u32)> = out
        .lines()
        .filter_map(|l| {
            let l = l.trim_start();
            let (n, path) = l.split_once(' ')?;
            Some((path.trim_start().to_string(), n.parse().ok()?))
        })
        .collect();
    // With two or more files wc ends with `<sum> total`; a single file has no such line.
    if rows.len() > 1 && rows.last().is_some_and(|(p, n)| p == "total" && *n == rows[..rows.len() - 1].iter().map(|r| r.1).sum::<u32>()) {
        rows.pop();
    }
    rows.into_iter().collect()
}

/// Every line of `git diff --numstat --no-renames` output as a (tracked) file change.
pub fn parse_numstat_lines(out: &str) -> Vec<FileChange> {
    out.lines().filter_map(parse_numstat).collect()
}

fn parse_numstat(line: &str) -> Option<FileChange> {
    let mut parts = line.splitn(3, '\t');
    let add = parts.next()?;
    let del = parts.next()?;
    let path = parts.next()?;
    Some(FileChange {
        path: path.to_string(),
        // Binary files report "-".
        additions: add.parse().unwrap_or(0),
        deletions: del.parse().unwrap_or(0),
        untracked: false,
        stamp: None,
    })
}

/// `host/owner/repo` of a remote URL, without any credentials or query it carries. None for a
/// local path or anything that does not look like a hosted repository.
pub fn remote_slug(url: &str) -> Option<String> {
    let url = url.trim();
    let (host, path) = match url.split_once("://") {
        Some(("https" | "http" | "ssh" | "git", rest)) => rest.split_once('/')?,
        Some(_) => return None,
        // scp form, `git@host:owner/repo`. A one-letter "host" is a Windows drive.
        None => url.split_once(':').filter(|(h, _)| h.len() > 1 && !h.contains(['/', '\\']))?,
    };
    let host = host.rsplit('@').next()?.split(':').next()?;
    let path = path.split(['?', '#']).next()?.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    (!host.is_empty() && path.contains('/') && !path.contains('@')).then(|| format!("{host}/{path}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn remote_slug_drops_credentials_and_local_paths() {
        for url in ["https://github.com/acme/relay.git", "https://user:s3cret@github.com/acme/relay", "git@github.com:acme/relay.git", "ssh://git@github.com:22/acme/relay.git", "https://github.com/acme/relay.git?token=s3cret"] {
            assert_eq!(super::remote_slug(url).as_deref(), Some("github.com/acme/relay"), "{url}");
        }
        for url in ["C:/repos/relay", r"C:\repos\relay", "/srv/git/relay.git", "file:///srv/git/relay.git", ""] {
            assert_eq!(super::remote_slug(url), None, "{url}");
        }
    }
    use super::*;

    #[test]
    fn overrides_keep_the_users_own_settings() {
        let listed = "global\0credential.https://github.com.helper\n!gh auth git-credential\0global\0core.sshcommand\nplink\0local\0credential.helper\n!evil\0local\0core.sshcommand\nevil\0local\0filter.a=b.clean\nevil\0";
        let got = overrides(listed, "none").unwrap();
        let values = |key: &str| got.iter().filter(|(k, _)| k == key).map(|(_, v)| v.as_str()).collect::<Vec<_>>();
        assert_eq!(values("credential.helper"), [""]);
        assert_eq!(values("credential.https://github.com.helper"), ["!gh auth git-credential"]);
        assert_eq!(values("core.sshcommand"), ["plink"]);
        assert_eq!(values("filter.a=b.clean"), [""]);
        assert!(!overrides("global\0credential.helper\nmanager\0", "none").unwrap().iter().any(|(k, _)| k.starts_with("credential")));
        let args = |a: &[&str]| safe_args(a.iter().map(|s| s.to_string()).collect()).join(" ");
        assert_eq!(args(&["-c", "a=b", "diff", "HEAD"]), "-c a=b diff --no-ext-diff --no-textconv --ignore-submodules=dirty HEAD");
        assert_eq!(args(&["fetch", "origin"]), "fetch origin");
    }

    #[test]
    fn discarding_a_new_worktree_removes_its_folder_and_branch() {
        let repo = tmp_repo("discard");
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        commit_all(&repo);
        run(&repo, &["branch", "-M", "main"]).unwrap();
        let path = repo.join(".git/wt");
        create_worktree(&repo, &path, "task", "main").unwrap();
        discard_new_worktree(&repo, &path, "task");
        assert!(!path.exists() && !branch_exists(&repo, "task"));
    }

    #[test]
    fn a_worktree_that_cannot_be_created_leaves_no_branch() {
        let repo = tmp_repo("no-folder");
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        commit_all(&repo);
        run(&repo, &["branch", "-M", "main"]).unwrap();
        // Too long a folder name for either NTFS or ext4: git makes the branch, then fails.
        assert!(create_worktree(&repo, &repo.join(".git").join("w".repeat(300)), "task", "main").is_err());
        assert!(!branch_exists(&repo, "task"));
        assert!(create_worktree_from(&repo, &repo.join(".git").join("w".repeat(300)), "review", "main").is_err());
        assert!(!branch_exists(&repo, "review"));
        run(&repo, &["branch", "kept"]).unwrap();
        assert!(create_worktree(&repo, &repo.join(".git/wt"), "kept", "main").is_err());
        assert!(branch_exists(&repo, "kept"));
    }

    #[test]
    fn a_rewritten_line_changes_the_stamp_although_the_counts_stay() {
        let repo = tmp_repo("stamp");
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        commit_all(&repo);
        run(&repo, &["branch", "-M", "main"]).unwrap();
        let change = |text: &str| {
            std::fs::write(repo.join("a.txt"), text).unwrap();
            std::fs::write(repo.join("new.txt"), text).unwrap();
            changes(&repo, "main").unwrap()
        };
        let (first, second) = (change("two\n"), change("six\n"));
        assert_eq!(first.len(), 2);
        for (a, b) in first.iter().zip(&second) {
            assert_eq!((a.additions, a.deletions), (b.additions, b.deletions));
            assert!(a.stamp.is_some() && a.stamp != b.stamp, "{}", a.path);
        }
    }

    #[test]
    fn a_base_that_cannot_be_branched_from_says_why() {
        let repo = tmp_repo("no-base");
        let add = || create_worktree(&repo, &repo.join(".git/wt"), "task", "main").unwrap_err().to_string();
        assert!(add().contains("no commits yet"), "{}", add());
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        commit_all(&repo);
        run(&repo, &["branch", "-M", "other"]).unwrap();
        assert!(add().contains("`main` no longer exists"), "{}", add());
    }

    // `add` and `commit`, because some development environments already run git's read commands
    // without repository programs, which would hide a regression.
    #[cfg(unix)]
    #[test]
    fn untrusted_repositories_do_not_run_configured_programs() {
        use std::os::unix::fs::PermissionsExt;
        for untrusted in [true, false] {
            let repo = tmp_repo(if untrusted { "hostile" } else { "own" });
            std::fs::write(repo.join("a.txt"), "one\n").unwrap();
            std::fs::write(repo.join(".gitattributes"), "*.txt filter=x\n").unwrap();
            commit_all(&repo);
            let (filtered, hooked) = (repo.join(".git/filtered"), repo.join(".git/hooked"));
            run(&repo, &["config", "filter.x.clean", &format!("touch '{}'; cat", filtered.display())]).unwrap();
            let hook = repo.join(".git/hooks/pre-commit");
            std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
            std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", hooked.display())).unwrap();
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::write(repo.join("a.txt"), "changed\n").unwrap();
            if untrusted {
                distrust(&repo);
            }
            commit_all(&repo);
            assert_eq!(filtered.exists(), !untrusted);
            assert_eq!(hooked.exists(), !untrusted);
            let _ = std::fs::remove_dir_all(&repo);
        }
    }

    #[test]
    fn every_way_to_name_a_program_is_overridden_or_refused() {
        let local = |key: &str| overrides(&format!("local\0{key}\nevil\0"), "none");
        let value = |key: &str, wanted: &str| local(key).unwrap().into_iter().rev().find(|(k, _)| k == wanted).map(|(_, v)| v);
        for name in ["x", "My Hook", "a.b.C", "a=b"] {
            for part in ["command", "event"] {
                assert_eq!(value(&format!("hook.{name}.{part}"), &format!("hook.{name}.enabled")).as_deref(), Some("false"), "{name}");
            }
        }
        for signing in ["commit.gpgSign", "tag.gpgSign", "push.gpgSign"] {
            assert_eq!(value("user.name", signing).as_deref(), Some("false"));
        }
        assert_eq!(value("gpg.ssh.defaultkeycommand", "gpg.ssh.defaultkeycommand").as_deref(), Some("true"));
        assert_eq!(value("gpg.ssh.program", "gpg.ssh.program").as_deref(), Some("ssh-keygen"));
        for refused in ["include.path", "includeif.onbranch:a.b.path", "remote.o.vcs", "lfs.customtransfer.x.path", "lfs.extension.x.clean", "gc.recentobjectshook", "new.thing.somecommand"] {
            assert_eq!(local(refused), Err(refused.to_string()));
            assert!(overrides(&format!("global\0{refused}\nmine\0"), "none").is_ok(), "{refused}");
        }
        for harmless in ["alias.cmd", "diff.x.command", "uploadpack.packobjectshook", "branch.main.remote"] {
            assert!(local(harmless).is_ok(), "{harmless}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_git_that_cannot_be_hardened_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        // Too old for `--show-scope`, then too old to read overrides from the environment.
        for (name, script) in [("no-scope", "echo 'error: unknown option `show-scope' >&2; exit 129"), ("no-env", "printf 'local\\000core.bare\\000'")] {
            let git = dir.path().join(name);
            std::fs::write(&git, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&git, std::fs::Permissions::from_mode(0o755)).unwrap();
            let error = loop {
                match list_config(&git.to_string_lossy(), dir.path()) {
                    // Another test's fork can briefly hold the new script open for writing.
                    Err(e) if format!("{e:#}").contains("Text file busy") => continue,
                    other => break other.unwrap_err().to_string(),
                }
            };
            assert!(error.contains("2.31 or newer"), "{error}");
        }
    }

    #[test]
    fn a_refused_setting_blocks_git_but_not_adding_the_project() {
        let repo = tmp_repo("refused");
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        commit_all(&repo);
        run(&repo, &["config", "include.path", "../extra"]).unwrap();
        distrust(&repo);
        assert!(run(&repo, &["status"]).unwrap_err().to_string().contains("include.path"));
        assert!(toplevel(&repo).is_ok());
        assert_eq!(default_branch(&repo), "main");
        assert!(run(&repo, &["push", "origin", "main"]).unwrap_err().to_string().contains("Trust it to push"));
        let _ = std::fs::remove_dir_all(&repo);
    }

    // Config hooks need git 2.54; older versions ignore them, so only the trusted half depends on it.
    #[cfg(unix)]
    #[test]
    fn untrusted_repositories_do_not_run_config_hooks_or_signing_commands() {
        let version = run(Path::new("."), &["--version"]).unwrap();
        let version = crate::forecast::parse_version(&version).unwrap();
        for untrusted in [true, false] {
            let repo = tmp_repo(if untrusted { "hostile-config" } else { "own-config" });
            std::fs::write(repo.join("a.txt"), "one\n").unwrap();
            commit_all(&repo);
            let origin = repo.join(".git/origin.git");
            run(&repo, &["init", "-q", "--bare", &origin.to_string_lossy()]).unwrap();
            run(&repo, &["remote", "add", "origin", &origin.to_string_lossy()]).unwrap();
            run(&repo, &["push", "-q", "origin", "main"]).unwrap();
            // A new commit on the remote's side, so that the fetch updates a ref.
            run(&repo, &["update-ref", "-d", "refs/remotes/origin/main"]).unwrap();
            let marker = |name: &str| repo.join(".git").join(name);
            for (name, events) in [("My.Hook x", &["post-index-change"][..]), ("y", &["reference-transaction", "pre-commit"][..])] {
                run(&repo, &["config", &format!("hook.{name}.command"), &format!("touch '{}'; true", marker(name).display())]).unwrap();
                for event in events {
                    run(&repo, &["config", "--add", &format!("hook.{name}.event"), event]).unwrap();
                }
            }
            for (key, value) in [("commit.gpgsign", "true"), ("gpg.format", "ssh")] {
                run(&repo, &["config", key, value]).unwrap();
            }
            run(&repo, &["config", "gpg.ssh.defaultKeyCommand", &format!("touch '{}'", marker("keyed").display())]).unwrap();
            if untrusted {
                distrust(&repo);
            }
            // status refreshes the index, fetch moves a ref, commit signs.
            std::fs::write(repo.join("a.txt"), "one\n").unwrap();
            run(&repo, &["status", "--porcelain"]).unwrap();
            run(&repo, &["fetch", "-q", "origin", "main"]).unwrap();
            std::fs::write(repo.join("a.txt"), "two\n").unwrap();
            run(&repo, &["add", "-A"]).unwrap();
            // Without the machine's own signing key, which would make git skip the repository's key command.
            let mut commit = Command::new("git");
            commit.args(["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qm", "two"]).current_dir(&repo).env("GIT_CONFIG_GLOBAL", "/dev/null");
            harden_if_untrusted(&mut commit, &repo).unwrap();
            let committed = commit.output().unwrap();
            assert_eq!(committed.status.success(), untrusted, "{}", String::from_utf8_lossy(&committed.stderr));
            assert_eq!(marker("keyed").exists(), !untrusted);
            for name in ["My.Hook x", "y"] {
                assert_eq!(marker(name).exists(), !untrusted && version >= (2, 54), "{name}");
            }
            let _ = std::fs::remove_dir_all(&repo);
        }
    }

    #[test]
    fn slugify_cases() {
        assert_eq!(slugify("Fix Onboarding Crash!"), "fix-onboarding-crash");
        assert_eq!(slugify("  --  "), "task");
        assert_eq!(slugify("a/b_c"), "a-b-c");
    }

    fn tmp_repo(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("orbit-git-{name}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        run(&d, &["init", "-q", "-b", "main"]).unwrap();
        d
    }

    fn commit_all(d: &Path) {
        run(d, &["add", "-A"]).unwrap();
        run(d, &["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qm", "init"]).unwrap();
    }

    #[test]
    fn editable_location_root_tracked_subfolder_and_ignored_subfolder() {
        let d = tmp_repo("editable");
        std::fs::create_dir_all(d.join("packages/app")).unwrap();
        std::fs::write(d.join("packages/app/index.js"), "x").unwrap();
        std::fs::write(d.join(".gitignore"), ".scratch/\n").unwrap();
        std::fs::create_dir_all(d.join(".scratch/consumer")).unwrap();
        std::fs::write(d.join(".scratch/consumer/a.txt"), "x").unwrap();
        std::fs::create_dir_all(d.join("newdir")).unwrap();
        std::fs::write(d.join("newdir/b.txt"), "x").unwrap();
        commit_all(&d);
        std::fs::create_dir_all(d.join("untracked")).unwrap();
        std::fs::write(d.join("untracked/c.txt"), "x").unwrap();

        // The repository root.
        let (top, rel) = editable_location(&d).unwrap();
        assert!(rel.as_os_str().is_empty());
        assert_eq!(crate::related::canonical(&top), crate::related::canonical(&d));
        // A tracked monorepo package: allowed, with its relative path.
        let (_, rel) = editable_location(&d.join("packages").join("app")).unwrap();
        assert_eq!(rel.to_string_lossy().replace('\\', "/"), "packages/app");
        // Git-ignored and untracked folders inside the repo are not git repositories of their own.
        for bad in [".scratch/consumer", "untracked"] {
            let e = editable_location(&d.join(bad)).unwrap_err();
            assert!(e.contains("Only git repositories"), "{bad}: {e}");
        }
        // A folder outside any repo.
        let plain = std::env::temp_dir().join(format!("orbit-git-plain-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&plain).unwrap();
        assert!(editable_location(&plain).unwrap_err().contains("Only git repositories"));
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&plain);
    }

    #[test]
    fn commits_ahead_ignores_reflog_noise() {
        let d = tmp_repo("ahead");
        std::fs::write(d.join("a.txt"), "1").unwrap();
        commit_all(&d);
        run(&d, &["checkout", "-q", "-b", "work"]).unwrap();
        assert_eq!(commits_ahead(&d, "main"), Some(0));
        // A commit that is then thrown away leaves reflog entries but no work.
        std::fs::write(d.join("b.txt"), "2").unwrap();
        run(&d, &["add", "-A"]).unwrap();
        run(&d, &["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qm", "tmp"]).unwrap();
        run(&d, &["reset", "-q", "--hard", "HEAD~1"]).unwrap();
        assert!(branch_has_own_commits(&d, "work"), "the reflog does see the noise");
        assert_eq!(commits_ahead(&d, "main"), Some(0), "but the branch added nothing");
        std::fs::write(d.join("c.txt"), "3").unwrap();
        run(&d, &["add", "-A"]).unwrap();
        run(&d, &["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qm", "real"]).unwrap();
        assert_eq!(commits_ahead(&d, "main"), Some(1));
        assert_eq!(commits_ahead(&d, "no-such-ref"), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn remove_worktree_tolerates_missing_folder_and_dirty_paths_listed() {
        let d = tmp_repo("rm");
        std::fs::write(d.join("a.txt"), "1").unwrap();
        commit_all(&d);
        let wt = d.parent().unwrap().join(format!("orbit-wt-{}", uuid::Uuid::new_v4().simple()));
        run(&d, &["worktree", "add", "-b", "w", &wt.to_string_lossy()]).unwrap();
        assert!(dirty_paths(&wt, 5).unwrap().is_empty());
        // A setting that hides untracked files must not make them look safe to delete.
        run(&d, &["config", "status.showUntrackedFiles", "no"]).unwrap();
        std::fs::write(wt.join("new.txt"), "x").unwrap();
        assert_eq!(dirty_paths(&wt, 5).unwrap(), vec!["new.txt".to_string()]);
        assert!(!is_clean(&wt));
        // Unreadable is not clean.
        assert!(dirty_paths(&d.join("no-such-folder"), 5).is_err());
        assert!(!is_clean(&d.join("no-such-folder")));
        std::fs::remove_file(wt.join("new.txt")).unwrap();
        // Folder deleted by hand: removal still succeeds and the stale record is pruned.
        std::fs::remove_dir_all(&wt).unwrap();
        remove_worktree(&d, &wt).unwrap();
        assert!(!run(&d, &["worktree", "list"]).unwrap().contains("orbit-wt-"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn remove_worktree_removes_unregistered_empty_folder() {
        let d = tmp_repo("rm-unregistered");
        let wt = d.join("empty");
        std::fs::create_dir(&wt).unwrap();
        remove_worktree(&d, &wt).unwrap();
        assert!(!wt.exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn missing_program_is_readable() {
        let e = exec("orbit-no-such-tool-xyz", Path::new("."), &["--version"]).unwrap_err();
        assert!(format!("{e:#}").contains("`orbit-no-such-tool-xyz` is not installed or not on PATH"));
        assert!(not_installed("gh").contains("cli.github.com"));
    }

    #[test]
    fn missing_folder_is_not_reported_as_a_missing_program() {
        let e = exec("git", Path::new("orbit-no-such-folder"), &["status"]).unwrap_err().to_string();
        assert!(e.contains("is missing") && !e.contains("not installed"), "{e}");
    }

    #[test]
    fn wc_output_for_untracked_files() {
        let m = parse_wc_lines("  3 a.txt
 10 my dir/b c.txt
 13 total
");
        assert_eq!(m.get("a.txt"), Some(&3));
        assert_eq!(m.get("my dir/b c.txt"), Some(&10));
        assert!(!m.contains_key("total"));
        assert_eq!(parse_wc_lines("5 total
").get("total"), Some(&5), "a lone file named total is kept");
        assert!(parse_wc_lines("").is_empty());
    }

    #[test]
    fn numstat() {
        let c = parse_numstat("12\t3\tsrc/main.rs").unwrap();
        assert_eq!((c.additions, c.deletions, c.path.as_str()), (12, 3, "src/main.rs"));
        assert_eq!(parse_numstat("-\t-\timg.png").unwrap().additions, 0);
    }
}
