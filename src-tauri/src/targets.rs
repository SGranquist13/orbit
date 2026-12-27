//! Remote and sandboxed workspaces (Preview): run a workspace's agent on an SSH host or inside a
//! local Docker container, with the same chat UI.
//!
//! A target is a saved place (`targets` table). A workspace placed on one keeps `target_id`, and its
//! `path` is a path on the target. The agent runs through `agent::transport::Transport`; every git /
//! gh call Orbit makes for the workspace follows it because `git::exec` consults the transport
//! registry (`register_all` at startup, `register` when a workspace is created). Scope: chat,
//! interrupt, resume, the changes list and Ship. The Code view, terminal, live preview and setup
//! scripts stay local (`Feature` in the transport's capability table); auto-sync and turn checks skip
//! remote workspaces. Agent logins on a target are the user's job: Orbit never copies credentials.

use crate::agent::transport::{self, join_remote, run_argv, run_script, sh_path, sh_quote, Feature, ProbeReport, TargetInput, Transport};
use crate::db::{Repo, Workspace};
use crate::{err, AppState, CmdResult};
use rusqlite::Row;
use serde::Serialize;
use std::path::Path;
use tauri::State;

/// Where repositories live inside a sandbox container when the target does not say.
pub const DOCKER_DEFAULT_ROOT: &str = "/work";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    /// "ssh" | "docker"
    pub kind: String,
    pub name: String,
    pub ssh_host: Option<String>,
    pub ssh_port: Option<u16>,
    pub docker_image: Option<String>,
    /// Where repos and worktrees live on the target (`~/orbit`), or the work volume's mount in a container.
    pub remote_root: String,
    pub created_at: i64,
}

pub fn target_from_row(r: &Row) -> rusqlite::Result<Target> {
    Ok(Target {
        id: r.get(0)?,
        kind: r.get(1)?,
        name: r.get(2)?,
        ssh_host: r.get(3)?,
        ssh_port: r.get(4)?,
        docker_image: r.get(5)?,
        remote_root: r.get(6)?,
        created_at: r.get(7)?,
    })
}

/// `orbit-<workspace id>`: one long-lived container per sandbox workspace (also its volume's name).
pub fn container_name(ws_id: &str) -> String {
    format!("orbit-{ws_id}")
}

impl Target {
    pub fn root(&self) -> String {
        match (self.kind.as_str(), self.remote_root.trim()) {
            ("docker", "") => DOCKER_DEFAULT_ROOT.to_string(),
            (_, r) => r.to_string(),
        }
    }

    /// The transport for the workspace `ws_id` on this target (a docker target has one container per workspace).
    pub fn transport_for(&self, ws_id: &str) -> Transport {
        match self.kind.as_str() {
            "ssh" => Transport::Ssh { host: self.ssh_host.clone().unwrap_or_default(), port: self.ssh_port },
            "docker" => Transport::Docker { container: container_name(ws_id) },
            _ => Transport::Local,
        }
    }
}

/// Registers every live remote workspace so git/gh calls for it are routed (startup).
pub fn register_all(state: &AppState) {
    let (workspaces, targets) = {
        let db = state.db();
        (db.workspaces().unwrap_or_default(), db.targets().unwrap_or_default())
    };
    for ws in workspaces {
        if let Some(t) = ws.target_id.as_deref().and_then(|id| targets.iter().find(|t| t.id == id)) {
            transport::register(&ws.path, t.transport_for(&ws.id));
        }
    }
}

// ---- provisioning ----

/// What a new remote workspace needs from its repo.
pub struct Placement<'a> {
    pub ws_id: &'a str,
    pub repo: &'a Repo,
    pub dir_name: &'a str,
    pub branch: &'a str,
    pub existing_branch: bool,
    pub start_ref: Option<&'a str>,
}

fn origin_url(repo_path: &str) -> Option<String> {
    crate::git::run(Path::new(repo_path), &["remote", "get-url", "origin"]).ok().filter(|u| !u.trim().is_empty())
}

/// The shell script that makes the worktree for an ssh target (pure; tested). `repo_dir` is where the
/// clone lives (`<root>/<repo>`), `wt` the new worktree's path.
pub fn ssh_worktree_script(origin: &str, repo_dir: &str, wt: &str, p: &Placement, base: &str) -> String {
    let (r, w) = (sh_path(repo_dir), sh_path(wt));
    let mut s = format!("set -e\nR={r}\nif [ ! -d \"$R/.git\" ]; then mkdir -p \"$(dirname \"$R\")\"; git clone {} \"$R\"; fi\n", sh_quote(origin));
    if p.existing_branch {
        s.push_str(&format!("git -C \"$R\" fetch origin {} --quiet || true\ngit -C \"$R\" worktree add {w} {}\n", sh_quote(p.branch), sh_quote(p.branch)));
    } else {
        let start = p.start_ref.unwrap_or(base);
        s.push_str(&format!(
            "git -C \"$R\" fetch origin {b} --quiet || true\nS=origin/{b}\ngit -C \"$R\" rev-parse --verify --quiet \"$S\" >/dev/null || S={b}\ngit -C \"$R\" worktree add -b {br} {w} \"$S\"\n",
            b = sh_quote(start),
            br = sh_quote(p.branch),
        ));
    }
    s
}

/// The script run inside a fresh sandbox container: a plain clone of the read-only `/src` mount on a new branch.
pub fn docker_clone_script(clone_dir: &str, p: &Placement, base: &str, real_origin: Option<&str>, identity: Option<(&str, &str)>) -> String {
    let d = sh_quote(clone_dir);
    let mut s = format!("set -e\nmkdir -p \"$(dirname {d})\"\ngit -c safe.directory='*' clone --quiet /src {d}\ncd {d}\ngit config --global --add safe.directory '*'\n");
    if let Some((name, email)) = identity {
        s.push_str(&format!("git config user.name {}\ngit config user.email {}\n", sh_quote(name), sh_quote(email)));
    }
    if p.existing_branch {
        s.push_str(&format!("git checkout --quiet {}\n", sh_quote(p.branch)));
    } else {
        let start = sh_quote(p.start_ref.unwrap_or(base));
        s.push_str(&format!("S=origin/{start}\ngit rev-parse --verify --quiet \"$S\" >/dev/null || S={start}\ngit checkout --quiet -b {} \"$S\"\n", sh_quote(p.branch)));
    }
    if let Some(url) = real_origin {
        s.push_str(&format!("git remote set-url origin {}\n", sh_quote(url)));
    }
    s
}

/// Creates the remote half of a new workspace and returns its path on the target.
pub fn provision(target: &Target, p: &Placement, base: &str) -> anyhow::Result<String> {
    let transport = target.transport_for(p.ws_id);
    let root = target.root();
    let url = origin_url(&p.repo.path);
    match target.kind.as_str() {
        "ssh" => {
            let url = url.ok_or_else(|| anyhow::anyhow!("{} has no `origin` remote, so it can't be cloned onto {}", p.repo.name, target.name))?;
            let repo_dir = join_remote(&root, &[&p.repo.name])?;
            let wt = join_remote(&root, &[".orbit-worktrees", &p.repo.name, p.dir_name])?;
            run_script(&transport, &ssh_worktree_script(&url, &repo_dir, &wt, p, base)).map_err(|e| anyhow::anyhow!("{e:#}"))?;
            Ok(wt)
        }
        "docker" => {
            if p.repo.path.contains(',') {
                return Err(anyhow::anyhow!("A sandbox can't mount a folder whose path contains a comma"));
            }
            let image = target.docker_image.clone().unwrap_or_default();
            let name = container_name(p.ws_id);
            let clone_dir = join_remote(&root, &[&p.repo.name])?;
            // The repo is mounted read-only; the work lives in a named volume that goes away with the workspace.
            let start: Vec<String> = [
                "run", "-d", "--name", &name, "--entrypoint", "tail",
                "--mount", &format!("type=bind,source={},target=/src,readonly", p.repo.path),
                "--mount", &format!("type=volume,source={name},target={root}"),
                &image, "-f", "/dev/null",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect();
            run_argv("docker", &start)?;
            let name_cfg = crate::git::run(Path::new(&p.repo.path), &["config", "user.name"]).ok();
            let email_cfg = crate::git::run(Path::new(&p.repo.path), &["config", "user.email"]).ok();
            let identity = name_cfg.as_deref().zip(email_cfg.as_deref());
            let script = docker_clone_script(&clone_dir, p, base, url.as_deref(), identity);
            if let Err(e) = run_script(&transport, &script) {
                remove_sandbox(p.ws_id);
                return Err(anyhow::anyhow!("{e:#}"));
            }
            Ok(clone_dir)
        }
        other => Err(anyhow::anyhow!("unknown target kind {other}")),
    }
}

/// Removes a sandbox container and its volume (best effort).
pub fn remove_sandbox(ws_id: &str) {
    let name = container_name(ws_id);
    let _ = run_argv("docker", &["rm".into(), "-f".into(), name.clone()]);
    let _ = run_argv("docker", &["volume".into(), "rm".into(), "-f".into(), name]);
}

/// Archive with worktree removal: drops the remote worktree (ssh) or the whole sandbox (docker).
pub fn remove_workspace(target: &Target, ws: &Workspace, repo: &Repo) -> anyhow::Result<()> {
    match target.kind.as_str() {
        "docker" => {
            remove_sandbox(&ws.id);
            Ok(())
        }
        _ => {
            let transport = target.transport_for(&ws.id);
            let repo_dir = join_remote(&target.root(), &[&repo.name])?;
            let script = format!("git -C {} worktree remove --force {} || true\ngit -C {} worktree prune || true", sh_path(&repo_dir), sh_path(&ws.path), sh_path(&repo_dir));
            run_script(&transport, &script).map(|_| ())
        }
    }
}

/// Archive without removal: a stopped sandbox keeps its work and costs nothing.
pub fn stop_sandbox(ws_id: &str) {
    let _ = run_argv("docker", &["stop".into(), container_name(ws_id)]);
}

/// Before a session starts: a sandbox container that was stopped (archive, reboot) is started again.
pub fn ensure_ready(target: &Target, ws: &Workspace) -> anyhow::Result<()> {
    if target.kind == "docker" {
        run_argv("docker", &["start".into(), container_name(&ws.id)]).map_err(|e| anyhow::anyhow!("The sandbox container for this workspace could not be started ({e:#}); it may have been removed"))?;
    }
    Ok(())
}

// ---- commands ----

#[tauri::command]
pub fn list_targets(state: State<AppState>) -> CmdResult<Vec<Target>> {
    state.db().targets().map_err(err)
}

#[tauri::command]
pub fn save_target(state: State<AppState>, id: Option<String>, input: TargetInput) -> CmdResult<Target> {
    transport::validate_target(&input)?;
    let existing = id.as_deref().filter(|i| !i.is_empty()).map(|i| state.db().target(i)).transpose().map_err(err)?;
    let kind = input.kind.clone();
    let target = Target {
        id: existing.as_ref().map(|t| t.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: input.name.trim().to_string(),
        ssh_host: (kind == "ssh").then(|| input.ssh_host.clone().unwrap_or_default().trim().to_string()),
        ssh_port: if kind == "ssh" { input.ssh_port } else { None },
        docker_image: (kind == "docker").then(|| input.docker_image.clone().unwrap_or_default().trim().to_string()),
        remote_root: input.remote_root.clone().unwrap_or_default().trim().to_string(),
        kind,
        created_at: existing.as_ref().map(|t| t.created_at).unwrap_or_else(crate::db::now),
    };
    if let Some(old) = &existing {
        if old.kind != target.kind {
            return Err("A target's kind can't change; remove it and add a new one".into());
        }
    }
    state.db().save_target(&target).map_err(err)?;
    // Live workspaces on this target follow an edited host / port.
    register_all(&state);
    Ok(target)
}

#[tauri::command]
pub fn delete_target(state: State<AppState>, id: String) -> CmdResult<()> {
    let count = state.db().target_workspace_count(&id).map_err(err)?;
    if count > 0 {
        return Err(format!("{count} workspace(s) still run on this target; archive them first"));
    }
    state.db().delete_target(&id).map_err(err)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetTest {
    pub ok: bool,
    pub message: String,
    pub tools: ProbeReport,
}

/// Connects to a saved target and reports which agent CLIs it has.
#[tauri::command]
pub async fn test_target(state: State<'_, AppState>, id: String) -> CmdResult<TargetTest> {
    let target = state.db().target(&id).map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || Ok(probe_target(&target))).await.map_err(err)?
}

fn summarize(tools: ProbeReport, name: &str) -> TargetTest {
    let found: Vec<&str> = [("Claude Code", tools.claude.is_some()), ("Codex", tools.codex.is_some())].iter().filter(|(_, ok)| *ok).map(|(n, _)| *n).collect();
    let ok = tools.git.is_some() && !found.is_empty();
    let message = match (tools.git.is_some(), found.is_empty()) {
        (false, _) => format!("Connected to {name}, but git is not installed there"),
        (true, true) => format!("Connected to {name}, but neither Claude Code nor Codex is installed there (log in to the CLI you use on the target)"),
        (true, false) => format!("Connected to {name}: {} found. Sign in to the CLI on the target yourself; Orbit never copies credentials", found.join(" and ")),
    };
    TargetTest { ok, message, tools }
}

pub fn probe_target(target: &Target) -> TargetTest {
    let fail = |m: String| TargetTest { ok: false, message: m, tools: ProbeReport::default() };
    match target.kind.as_str() {
        "ssh" => {
            let t = target.transport_for("");
            match run_script(&t, transport::PROBE_SCRIPT) {
                Ok(out) => summarize(transport::parse_probe(&out), &target.name),
                Err(e) => fail(format!("Could not reach {}: {e:#}. ssh runs without prompts, so add your key to the agent or ~/.ssh/config first", target.name)),
            }
        }
        "docker" => {
            if let Err(e) = run_argv("docker", &["version".into(), "--format".into(), "{{.Server.Version}}".into()]) {
                return fail(format!("Docker isn't running or isn't installed: {e:#}"));
            }
            let image = target.docker_image.clone().unwrap_or_default();
            if run_argv("docker", &["image".into(), "inspect".into(), "--format".into(), "{{.Id}}".into(), image.clone()]).is_err() {
                return fail(format!("Image {image} isn't on this PC yet; run `docker pull {image}` first"));
            }
            let args: Vec<String> = ["run", "--rm", "--entrypoint", "sh", &image, "-c", transport::PROBE_SCRIPT].iter().map(|s| s.to_string()).collect();
            match run_argv("docker", &args) {
                Ok(out) => summarize(transport::parse_probe(&out), &target.name),
                Err(e) => fail(format!("Could not start {image}: {e:#}")),
            }
        }
        other => fail(format!("Unknown target kind {other}")),
    }
}

/// True when `ws` is placed on a target and `feature` is local-only (the Preview's capability table).
pub fn refuses(ws: &Workspace, feature: Feature) -> bool {
    ws.target_id.is_some() && !Transport::remote_allows(feature)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> Repo {
        Repo { id: "r".into(), name: "my repo".into(), path: "C:/src/my repo".into(), base_branch: "main".into(), trusted: true }
    }

    fn placement<'a>(repo: &'a Repo, existing: bool, start: Option<&'a str>) -> Placement<'a> {
        Placement { ws_id: "w1", repo, dir_name: "fix-1a2b", branch: "orbit/fix it", existing_branch: existing, start_ref: start }
    }

    #[test]
    fn ssh_script_clones_if_missing_then_adds_a_worktree_with_quoted_paths() {
        let r = repo();
        let s = ssh_worktree_script("git@github.com:me/my repo.git", "~/orbit/my repo", "~/orbit/.orbit-worktrees/my repo/fix-1a2b", &placement(&r, false, None), "main");
        assert!(s.contains("R=\"$HOME\"/'orbit/my repo'"), "{s}");
        assert!(s.contains("git clone 'git@github.com:me/my repo.git' \"$R\""), "{s}");
        assert!(s.contains("worktree add -b 'orbit/fix it' \"$HOME\"/'orbit/.orbit-worktrees/my repo/fix-1a2b' \"$S\""), "{s}");
        assert!(s.contains("S=origin/main"));
        let s = ssh_worktree_script("u", "/srv/r", "/srv/w", &placement(&r, true, None), "main");
        assert!(s.contains("worktree add /srv/w 'orbit/fix it'"), "{s}");
        let s = ssh_worktree_script("u", "/srv/r", "/srv/w", &placement(&r, false, Some("feature/a")), "main");
        assert!(s.contains("S=origin/feature/a"), "{s}");
    }

    #[test]
    fn docker_script_clones_the_readonly_mount_and_points_origin_at_the_real_remote() {
        let r = repo();
        let s = docker_clone_script("/work/my repo", &placement(&r, false, None), "main", Some("https://github.com/me/r.git"), Some(("Ann", "a@x.io")));
        assert!(s.contains("clone --quiet /src '/work/my repo'"), "{s}");
        assert!(s.contains("checkout --quiet -b 'orbit/fix it' \"$S\""), "{s}");
        assert!(s.contains("remote set-url origin https://github.com/me/r.git"), "{s}");
        assert!(s.contains("user.name Ann") && s.contains("user.email a@x.io"));
        let s = docker_clone_script("/work/r", &placement(&r, true, None), "main", None, None);
        assert!(s.contains("checkout --quiet 'orbit/fix it'") && !s.contains("set-url"), "{s}");
    }

    #[test]
    fn container_and_transport_per_workspace() {
        let t = Target { id: "t".into(), kind: "docker".into(), name: "sb".into(), ssh_host: None, ssh_port: None, docker_image: Some("node:22".into()), remote_root: String::new(), created_at: 0 };
        assert_eq!(t.root(), "/work");
        assert_eq!(t.transport_for("abc"), Transport::Docker { container: "orbit-abc".into() });
        let s = Target { kind: "ssh".into(), ssh_host: Some("devbox".into()), ssh_port: Some(2200), remote_root: "~/orbit".into(), ..t };
        assert_eq!(s.root(), "~/orbit");
        assert_eq!(s.transport_for("abc"), Transport::Ssh { host: "devbox".into(), port: Some(2200) });
    }

    #[test]
    fn probe_summary_tells_the_user_what_to_do() {
        let none = summarize(ProbeReport { git: Some("git version 2".into()), ..Default::default() }, "box");
        assert!(!none.ok && none.message.contains("neither Claude Code nor Codex"));
        let no_git = summarize(ProbeReport { claude: Some("1 (Claude Code)".into()), ..Default::default() }, "box");
        assert!(!no_git.ok && no_git.message.contains("git is not installed"));
        let good = summarize(ProbeReport { git: Some("git version 2".into()), claude: Some("1 (Claude Code)".into()), codex: None }, "box");
        assert!(good.ok && good.message.contains("Claude Code found") && good.message.contains("never copies credentials"));
    }
}
