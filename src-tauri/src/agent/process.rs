use anyhow::{anyhow, Context};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::process::Command;

/// Resolves an agent binary by identity, not by name. `bun run` puts every ancestor
/// `node_modules/.bin` on PATH, so the first `codex` / `claude` hit can be an unrelated npm package.
/// For those two CLIs each candidate (PATH hits in order, then the vendors' own install locations,
/// see `fallback_dirs`) is accepted only when `--version` identifies it; the verified path is cached
/// for the app's lifetime. Other tools (`gh`, `git`) resolve to the first PATH hit.
pub fn resolve(bin: &str) -> anyhow::Result<PathBuf> {
    if identity_of(bin).is_none() {
        return resolve_plain(bin);
    }
    let cached = verified_cache().lock().unwrap_or_else(|e| e.into_inner()).get(bin).cloned();
    if let Some(p) = cached {
        return Ok(p);
    }
    let cands = candidates(bin, std::env::var_os("PATH"), home_dir().as_deref());
    let found = pick(bin, &cands, &probe_version)?;
    verified_cache().lock().unwrap_or_else(|e| e.into_inner()).insert(bin.to_string(), found.clone());
    Ok(found)
}

fn verified_cache() -> &'static Mutex<HashMap<String, PathBuf>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

fn resolve_plain(bin: &str) -> anyhow::Result<PathBuf> {
    if let Ok(p) = which::which(bin) {
        return Ok(p);
    }
    let dirs = fallback_dirs(bin, home_dir().as_deref());
    which::which_in(bin, std::env::join_paths(&dirs).ok(), std::env::current_dir().unwrap_or_default())
        .with_context(|| format!("`{bin}` not found on PATH (also looked in {} common install locations)", dirs.len()))
}

/// What a CLI must look like to be accepted: display name, vendor, official npm package, `--version` matcher.
struct Identity {
    name: &'static str,
    owner: &'static str,
    package: &'static [&'static str],
    matches: fn(&str) -> bool,
}

fn identity_of(bin: &str) -> Option<Identity> {
    match bin {
        "codex" => Some(Identity { name: "Codex", owner: "OpenAI's Codex", package: &["@openai", "codex"], matches: codex_version_ok }),
        "claude" => Some(Identity { name: "Claude Code", owner: "Anthropic's Claude Code", package: &["@anthropic-ai", "claude-code"], matches: claude_version_ok }),
        _ => None,
    }
}

/// `codex --version` prints `codex-cli 0.160.0` (the Codex app's build: `codex-cli 0.162.0-alpha.17.2`).
pub fn codex_version_ok(out: &str) -> bool {
    out.lines().any(|l| l.trim_start().to_ascii_lowercase().starts_with("codex-cli"))
}

/// `claude --version` prints `2.1.295 (Claude Code)`.
pub fn claude_version_ok(out: &str) -> bool {
    out.contains("(Claude Code)")
}

/// A binary in a `node_modules/.bin` folder belongs to whatever package the project installed under
/// that name. True when it is not in such a folder, or that `node_modules` holds the official package.
pub fn npm_bin_is_official(path: &Path, package: &[&str]) -> bool {
    let Some(dir) = path.parent() else { return true };
    let in_bin = dir.file_name().is_some_and(|n| n == ".bin") && dir.parent().and_then(Path::file_name).is_some_and(|n| n == "node_modules");
    if !in_bin {
        return true;
    }
    let mut pkg = dir.parent().map(Path::to_path_buf).unwrap_or_default();
    pkg.extend(package);
    pkg.join("package.json").is_file()
}

/// Every plausible location for `bin`, best first: PATH hits (npm shims mapped to the native Codex
/// binary), then the fallback install dirs. Duplicates removed.
pub fn candidates(bin: &str, path_var: Option<OsString>, home: Option<&Path>) -> Vec<PathBuf> {
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut out: Vec<PathBuf> = vec![];
    let mut push = |p: PathBuf| {
        if !out.contains(&p) {
            out.push(p);
        }
    };
    if let Ok(hits) = which::which_in_all(bin, path_var, &cwd) {
        for p in hits {
            // An npm `codex.cmd` shim runs a Node wrapper that re-spawns the real binary; drive the native
            // binary inside the package instead, so Orbit talks to the process it expects over plain pipes.
            match (bin == "codex").then(|| native_behind_shim(&p)).flatten() {
                Some(native) => push(native),
                None => push(p),
            }
        }
    }
    let dirs = fallback_dirs(bin, home);
    if let Ok(hits) = which::which_in_all(bin, std::env::join_paths(&dirs).ok(), &cwd) {
        hits.for_each(&mut push);
    }
    out
}

/// First candidate that is not a foreign npm package and whose `--version` output identifies the right CLI.
fn pick(bin: &str, cands: &[PathBuf], version_of: &dyn Fn(&Path) -> Option<String>) -> anyhow::Result<PathBuf> {
    let id = identity_of(bin).ok_or_else(|| anyhow!("no identity check for `{bin}`"))?;
    let mut rejected: Option<&PathBuf> = None;
    for c in cands {
        if npm_bin_is_official(c, id.package) && version_of(c).is_some_and(|out| (id.matches)(&out)) {
            return Ok(c.clone());
        }
        rejected.get_or_insert(c);
    }
    let fix = format!("Install {} or add it to PATH, then try again.", id.name);
    Err(match rejected {
        Some(p) => anyhow!("Couldn't find the {} CLI (found {}, but it isn't {}). {fix}", id.name, p.display(), id.owner),
        None => anyhow!("Couldn't find the {} CLI (`{bin}` is not on PATH or in the usual install locations). {fix}", id.name),
    })
}

/// Runs `<path> --version` once: windowless, stdin null, 5 s timeout. Returns stdout + stderr.
fn probe_version(path: &Path) -> Option<String> {
    let mut cmd = std::process::Command::new(path);
    cmd.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = spawn_std(&mut cmd).ok()?;
    fn drain(r: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
        std::thread::spawn(move || {
            let mut buf = vec![];
            if let Some(mut r) = r {
                let _ = r.read_to_end(&mut buf);
            }
            String::from_utf8_lossy(&buf).into_owned()
        })
    }
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    let mut text = out.join().unwrap_or_default();
    text.push('\n');
    text.push_str(&err.join().unwrap_or_default());
    Some(text)
}

/// For an npm shim (`<prefix>/codex.cmd`), the platform package's native `codex.exe`, if installed.
pub fn native_behind_shim(shim: &Path) -> Option<PathBuf> {
    let ext = shim.extension()?.to_string_lossy().to_ascii_lowercase();
    if !matches!(ext.as_str(), "cmd" | "bat" | "ps1") {
        return None;
    }
    let pkg = shim.parent()?.join("node_modules").join("@openai").join("codex").join("node_modules").join("@openai");
    std::fs::read_dir(&pkg)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("codex-win32"))
        .flat_map(|e| std::fs::read_dir(e.path().join("vendor")).into_iter().flatten().flatten())
        .map(|v| v.path().join("bin").join("codex.exe"))
        .find(|p| p.is_file())
}

/// Directories that may hold `bin` although PATH does not list them: the Codex app's own copy
/// (`~/.codex/.sandbox-bin`), the OpenAI VS Code extension's bundled CLI (newest version first),
/// and the usual global npm / pnpm / bun / local bin folders.
pub fn fallback_dirs(bin: &str, home: Option<&Path>) -> Vec<PathBuf> {
    let Some(home) = home else { return vec![] };
    let mut dirs = vec![];
    if bin == "codex" {
        // The Codex desktop app's own binary (newest build first) is the one known to serve `app-server`.
        let app_bins = home.join("AppData").join("Local").join("OpenAI").join("Codex").join("bin");
        let mut builds: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&app_bins)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().join("codex.exe").is_file())
            .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
            .collect();
        builds.sort_by_key(|b| std::cmp::Reverse(b.0));
        dirs.extend(builds.into_iter().map(|b| b.1));
        dirs.push(home.join(".codex").join(".sandbox-bin"));
        let ext = home.join(".vscode").join("extensions");
        let mut found: Vec<PathBuf> = std::fs::read_dir(&ext)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("openai.chatgpt"))
            .flat_map(|e| {
                let bin_dir = e.path().join("bin");
                std::fs::read_dir(&bin_dir).into_iter().flatten().flatten().map(|p| p.path()).collect::<Vec<_>>()
            })
            .filter(|p| p.is_dir())
            .collect();
        found.sort();
        found.reverse();
        dirs.extend(found);
    }
    dirs.extend([
        home.join("AppData").join("Roaming").join("npm"),
        home.join("AppData").join("Local").join("pnpm"),
        home.join(".bun").join("bin"),
        home.join(".local").join("bin"),
    ]);
    dirs.retain(|d| d.is_dir());
    dirs
}

/// Builds a piped, windowless child process with host-agent env vars scrubbed.
pub fn command(bin: &str, args: &[String], cwd: &Path) -> anyhow::Result<Command> {
    #[cfg(test)]
    if let Some(fake) = fake_codex(bin, args, cwd)? {
        return Ok(fake);
    }
    let path = resolve(bin)?;
    if !cwd.is_dir() {
        return Err(anyhow!("{}", crate::git::missing_folder(cwd)));
    }
    let mut cmd = Command::new(path);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    scrub_env(&mut cmd);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// Tests only: a working folder holding `fake-codex.json` gets `node scripts/fakes/codex-app-server.mjs`
/// instead of the real CLI, so nothing on this machine is looked up or run as `codex`.
#[cfg(test)]
fn fake_codex(bin: &str, args: &[String], cwd: &Path) -> anyhow::Result<Option<Command>> {
    if bin != "codex" || !cwd.join("fake-codex.json").is_file() {
        return Ok(None);
    }
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fakes/codex-app-server.mjs");
    let mut cmd = Command::new(which::which("node")?);
    cmd.arg(script).args(args).current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    Ok(Some(cmd))
}

/// Like `command`, but through `transport`: `Local` is exactly `command(bin, args, cwd)`; `Ssh` /
/// `Docker` run `bin args` on the target in `cwd` (a path there) by wrapping it in `ssh.exe` /
/// `docker exec -i`. The wrapper is scrubbed of host session vars like any agent; nothing is forwarded.
/// The binary identity check for remote agents runs on the target (`transport::PROBE_SCRIPT`, Settings > Remote).
pub fn command_via(transport: &super::transport::Transport, bin: &str, args: &[String], cwd: &Path) -> anyhow::Result<Command> {
    let Some((program, wrapped)) = transport.exec_argv(Some(&cwd.to_string_lossy()), bin, args) else {
        return command(bin, args, cwd);
    };
    let mut cmd = Command::new(resolve_plain(&program)?);
    cmd.args(wrapped).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    scrub_env(&mut cmd);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// Spawns a child and ties its process tree to Orbit's lifetime on Windows.
pub fn spawn(cmd: &mut Command) -> std::io::Result<tokio::process::Child> {
    if let Some(path) = child_path() {
        cmd.env("PATH", path);
    }
    let child = cmd.spawn()?;
    super::job::track(&child);
    Ok(child)
}

/// As [`spawn`], in a process tree of its own: dropping the tree ends everything the child started.
pub fn spawn_tree(cmd: &mut Command) -> std::io::Result<(tokio::process::Child, super::job::Tree)> {
    if let Some(path) = child_path() {
        cmd.env("PATH", path);
    }
    super::job::spawn_tree(cmd)
}

/// Runs a one-shot command in a process tree of its own, as sessions are: nothing it started outlives
/// the call. Dropping the future ends the tree too. `hold` is dropped only once the process has gone,
/// so a caller that dropped the call can still wait for that. `cmd` needs all three pipes.
pub async fn output_in_tree(mut cmd: Command, input: Vec<u8>, limit: Duration, hold: impl Send + 'static) -> std::io::Result<std::process::Output> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    cmd.kill_on_drop(true);
    let (mut child, tree) = spawn_tree(&mut cmd)?;
    let stdin = child.stdin.take();
    let read = |pipe: Option<Box<dyn tokio::io::AsyncRead + Send + Unpin>>| {
        tokio::spawn(async move {
            let mut all = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut all).await;
            }
            all
        })
    };
    let stdout = read(child.stdout.take().map(|p| Box::new(p) as _));
    let stderr = read(child.stderr.take().map(|p| Box::new(p) as _));
    let (mut done, result) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let run = async {
            if let Some(mut stdin) = stdin {
                stdin.write_all(&input).await?;
            }
            child.wait().await
        };
        let status = tokio::select! {
            status = tokio::time::timeout(limit, run) => status.unwrap_or_else(|_| Err(std::io::ErrorKind::TimedOut.into())),
            _ = done.closed() => Err(std::io::ErrorKind::Interrupted.into()),
        };
        if status.is_err() {
            let _ = child.kill().await;
        }
        // Before the pipes are read to their end: something left behind could hold them open.
        drop(tree);
        // Bounded: a process that left the tree could keep a pipe open for ever.
        let all = |pipe| async { tokio::time::timeout(Duration::from_secs(5), pipe).await.ok().and_then(Result::ok).unwrap_or_default() };
        let status = match status {
            Ok(status) => Ok(std::process::Output { status, stdout: all(stdout).await, stderr: all(stderr).await }),
            Err(e) => Err(e),
        };
        drop(hold);
        let _ = done.send(status);
    });
    result.await.unwrap_or_else(|_| Err(std::io::ErrorKind::BrokenPipe.into()))
}

/// A blocking command in a job of its own: closing the job ends everything the command started.
#[cfg(windows)]
pub fn spawn_std_held(cmd: &mut std::process::Command) -> std::io::Result<(std::process::Child, Option<super::job::Job>)> {
    if let Some(path) = child_path() {
        cmd.env("PATH", path);
    }
    super::job::spawn_std_held(cmd)
}

/// Synchronous counterpart used by git/gh, version probes and check commands.
pub fn spawn_std(cmd: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    if let Some(path) = child_path() {
        cmd.env("PATH", path);
    }
    let child = cmd.spawn()?;
    super::job::track_std(&child);
    Ok(child)
}

/// When the IDE itself is launched from inside a Claude Code session, that host's
/// env (auth proxy URL, session ids, entrypoint) leaks into children and breaks their auth.
fn scrub_env(cmd: &mut Command) {
    for key in host_env_keys() {
        cmd.env_remove(key);
    }
}

/// PATH for children when Orbit runs from a cargo build (`tauri dev`, `cargo test`). Cargo prepends
/// every native search directory a build script declares, and whisper-rs-sys declares ~80 CMake folders
/// under `target`, which pushes PATH past cmd.exe's 8,191-character limit: `cmd /C` then finds nothing
/// (not even `where`). Drops entries inside the `target` dir holding this exe; `None` when nothing changes
/// (always the case for the installed app).
pub(crate) fn child_path() -> Option<&'static OsString> {
    static PATH: OnceLock<Option<OsString>> = OnceLock::new();
    PATH.get_or_init(|| {
        let exe = std::env::current_exe().ok()?;
        let target = exe.ancestors().find(|a| a.file_name().is_some_and(|n| n.eq_ignore_ascii_case("target")))?;
        let path = std::env::var_os("PATH")?;
        let kept: Vec<PathBuf> = std::env::split_paths(&path).filter(|p| !inside(p, target)).collect();
        if kept.len() == std::env::split_paths(&path).count() {
            return None;
        }
        std::env::join_paths(kept).ok()
    })
    .as_ref()
}

fn inside(path: &Path, dir: &Path) -> bool {
    let lower = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let (path, dir) = (lower(path), lower(dir));
    path == dir || path.starts_with(&format!("{dir}\\"))
}

/// Host session variables that must not leak into agents or interactive terminals.
pub(crate) fn host_env_keys() -> Vec<OsString> {
    let inside_claude_host = std::env::var_os("CLAUDECODE").is_some();
    std::env::vars_os().filter_map(|(key, _)| {
        let remove = key.to_str().is_some_and(|k| is_host_var(k) || (inside_claude_host && k == "ANTHROPIC_BASE_URL"));
        remove.then_some(key)
    }).collect()
}

fn is_host_var(key: &str) -> bool {
    key == "CLAUDECODE"
        || key == "CLAUDE_PID"
        || key == "CLAUDE_EFFORT"
        || key.starts_with("CLAUDE_CODE_")
        || key.starts_with("CLAUDE_AGENT_SDK_")
        || key.starts_with("CLAUDE_PREVIEW_")
}

#[cfg(test)]
mod tests {
    use super::{fallback_dirs, inside, is_host_var};

    #[test]
    fn cargo_build_dirs_are_dropped_from_child_path() {
        use std::path::Path;
        let target = Path::new(r"C:\src\orbit\src-tauri\target");
        assert!(inside(Path::new(r"C:\src\orbit\src-tauri\target\debug\build\whisper-rs-sys-1\out\build"), target));
        assert!(inside(Path::new(r"c:/SRC/orbit/src-tauri/target/debug/deps/"), target));
        assert!(inside(Path::new(r"C:\src\orbit\src-tauri\target"), target));
        assert!(!inside(Path::new(r"C:\Windows\System32"), target));
        assert!(!inside(Path::new(r"C:\src\orbit\src-tauri\target-other\bin"), target));
    }

    #[test]
    fn child_processes_can_run_cmd_builtins_and_system_tools() {
        // Under `cargo test` PATH holds whisper-rs-sys's build folders; `child_path` must keep cmd usable.
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "where ping"]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        let out = super::spawn_std(&mut cmd).unwrap().wait_with_output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn codex_is_found_where_the_codex_app_and_vscode_extension_keep_it() {
        let home = std::env::temp_dir().join(format!("orbit-fallback-{}", uuid::Uuid::new_v4().simple()));
        let sandbox = home.join(".codex").join(".sandbox-bin");
        let ext = home.join(".vscode/extensions/openai.chatgpt-1.0.0-win32-x64/bin/windows-x86_64");
        let other = home.join(".vscode/extensions/ms-python.python-1/bin/x");
        for d in [&sandbox, &ext, &other] {
            std::fs::create_dir_all(d).unwrap();
        }
        let dirs = fallback_dirs("codex", Some(&home));
        assert_eq!(dirs, [sandbox.clone(), ext.clone()], "app copy first, then the OpenAI extension only");
        let build = home.join("AppData/Local/OpenAI/Codex/bin/abc123");
        std::fs::create_dir_all(&build).unwrap();
        std::fs::write(build.join("codex.exe"), b"").unwrap();
        assert_eq!(fallback_dirs("codex", Some(&home))[0], build, "the Codex app's own build comes before the sandbox copy");
        assert!(fallback_dirs("claude", Some(&home)).is_empty(), "codex-specific dirs are not offered for other agents");
        assert!(fallback_dirs("codex", None).is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn npm_shim_maps_to_the_native_binary() {
        let root = std::env::temp_dir().join(format!("orbit-shim-{}", uuid::Uuid::new_v4().simple()));
        let bin = root.join("node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("codex.exe"), b"").unwrap();
        assert_eq!(super::native_behind_shim(&root.join("codex.cmd")), Some(bin.join("codex.exe")));
        assert_eq!(super::native_behind_shim(&root.join("codex.exe")), None, "real binaries are used as they are");
        assert_eq!(super::native_behind_shim(&std::env::temp_dir().join("codex.cmd")), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn version_matchers() {
        assert!(super::codex_version_ok("codex-cli 0.160.0\n"));
        assert!(super::codex_version_ok("\ncodex-cli 0.162.0-alpha.17.2"));
        assert!(!super::codex_version_ok("0.2.3\n(node:11316) Warning: Accessing non-existent property 'lineno'"));
        assert!(!super::codex_version_ok(""));
        assert!(super::claude_version_ok("2.1.295 (Claude Code)\n"));
        assert!(!super::claude_version_ok("1.0.0\n"));
    }

    #[test]
    fn foreign_npm_packages_in_node_modules_bin_are_rejected() {
        let root = std::env::temp_dir().join(format!("orbit-npm-{}", uuid::Uuid::new_v4().simple()));
        let bin = root.join("node_modules/.bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(root.join("node_modules/codex")).unwrap();
        std::fs::write(root.join("node_modules/codex/package.json"), br#"{"name":"codex"}"#).unwrap();
        let codex = bin.join("codex.exe");
        let pkg = ["@openai", "codex"];
        assert!(!super::npm_bin_is_official(&codex, &pkg), "unrelated `codex` package");
        std::fs::create_dir_all(root.join("node_modules/@openai/codex")).unwrap();
        std::fs::write(root.join("node_modules/@openai/codex/package.json"), br#"{"name":"@openai/codex"}"#).unwrap();
        assert!(super::npm_bin_is_official(&codex, &pkg), "official package installed alongside");
        assert!(super::npm_bin_is_official(&root.join("elsewhere/codex.exe"), &pkg), "outside node_modules/.bin is not judged by path");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn candidates_keep_path_order_then_fallbacks_and_pick_first_verified() {
        let root = std::env::temp_dir().join(format!("orbit-cand-{}", uuid::Uuid::new_v4().simple()));
        let (a, b) = (root.join("a"), root.join("b"));
        let sandbox = root.join(".codex/.sandbox-bin");
        for d in [&a, &b, &sandbox] {
            std::fs::create_dir_all(d).unwrap();
            std::fs::write(d.join("codex.exe"), b"").unwrap();
        }
        let path = std::env::join_paths([&a, &b]).unwrap();
        let cands = super::candidates("codex", Some(path), Some(&root));
        assert_eq!(cands, [a.join("codex.exe"), b.join("codex.exe"), sandbox.join("codex.exe")]);
        let fake = |p: &std::path::Path| Some(if p.starts_with(&a) { "0.2.3".to_string() } else { "codex-cli 1.0.0".to_string() });
        assert_eq!(super::pick("codex", &cands, &fake).unwrap(), b.join("codex.exe"));
        let never = |_: &std::path::Path| Some("0.2.3".to_string());
        let err = super::pick("codex", &cands, &never).unwrap_err().to_string();
        assert!(err.contains("Couldn't find the Codex CLI") && err.contains("isn't OpenAI's Codex"), "{err}");
        let err = super::pick("codex", &[], &never).unwrap_err().to_string();
        assert!(err.contains("not on PATH"), "{err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Opt-in: with the user's home `node_modules\.bin` (holding the unrelated npm `codex`) first on PATH,
    /// resolution must still land on a native OpenAI binary.
    #[test]
    #[ignore]
    fn live_codex_skips_unrelated_npm_package() {
        let bad = home_for_live().join("node_modules").join(".bin");
        let mut paths = vec![bad.clone()];
        paths.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap()));
        let cands = super::candidates("codex", Some(std::env::join_paths(paths).unwrap()), Some(&home_for_live()));
        eprintln!("candidates: {cands:#?}");
        assert!(cands.first().is_some_and(|c| c.starts_with(&bad)), "the bad codex is first on PATH");
        let got = super::pick("codex", &cands, &super::probe_version).expect("a real codex verifies");
        eprintln!("picked: {}", got.display());
        assert!(!got.starts_with(&bad));
        assert!(super::codex_version_ok(&super::probe_version(&got).unwrap()));
    }

    fn home_for_live() -> std::path::PathBuf {
        std::path::PathBuf::from(std::env::var_os("USERPROFILE").expect("USERPROFILE"))
    }

    /// Program, arguments, working folder and environment changes of a command.
    type Snapshot = (std::ffi::OsString, Vec<std::ffi::OsString>, Option<std::path::PathBuf>, Vec<(std::ffi::OsString, Option<std::ffi::OsString>)>);

    fn snapshot(cmd: &tokio::process::Command) -> Snapshot {
        let std = cmd.as_std();
        let mut envs: Vec<_> = std.get_envs().map(|(k, v)| (k.to_os_string(), v.map(|v| v.to_os_string()))).collect();
        envs.sort();
        (std.get_program().to_os_string(), std.get_args().map(|a| a.to_os_string()).collect(), std.get_current_dir().map(|d| d.to_path_buf()), envs)
    }

    #[test]
    fn local_transport_spawn_is_exactly_the_old_one() {
        // `git` has no identity check, so this resolves the same way on any machine that has it.
        let dir = std::env::temp_dir();
        let args: Vec<String> = ["status".into(), "--short".into(), "a b".into()].to_vec();
        let old = super::command("git", &args, &dir).unwrap();
        let via = super::command_via(&super::super::transport::Transport::Local, "git", &args, &dir).unwrap();
        assert_eq!(snapshot(&old), snapshot(&via), "program, args, cwd and env removals are identical");
    }

    #[test]
    fn remote_transports_wrap_the_agent_and_never_forward_host_env() {
        use super::super::transport::Transport;
        let args: Vec<String> = vec!["-p".into(), "x y".into()];
        let scrubbed = snapshot(&super::command("git", &args, &std::env::temp_dir()).unwrap()).3;
        let ssh = Transport::Ssh { host: "devbox".into(), port: None };
        let docker = Transport::Docker { container: "orbit-w".into() };
        for (t, expect) in [(ssh, "ssh"), (docker, "docker")] {
            // The wrapper binary may be missing on this machine; the argv builder is covered in transport.rs.
            let Ok(cmd) = super::command_via(&t, "claude", &args, std::path::Path::new("/work/repo")) else { continue };
            let (program, wrapped, cwd, envs) = snapshot(&cmd);
            assert!(std::path::Path::new(&program).file_stem().is_some_and(|s| s.eq_ignore_ascii_case(expect)), "{program:?}");
            assert!(wrapped.iter().any(|a| a.to_string_lossy().contains("claude")));
            assert_eq!(cwd, None, "the working directory is on the target, not here");
            assert_eq!(envs, scrubbed, "the same host variables are scrubbed, and none are added");
        }
    }

    #[test]
    fn scrubs_host_session_vars_only() {
        assert!(is_host_var("CLAUDECODE"));
        assert!(is_host_var("CLAUDE_CODE_SESSION_ID"));
        assert!(is_host_var("CLAUDE_AGENT_SDK_VERSION"));
        assert!(!is_host_var("ANTHROPIC_API_KEY"));
        assert!(!is_host_var("CLAUDE_CONFIG_DIR"));
    }

    /// Opt-in (`-- --include-ignored`): spawns the resolved `codex app-server` exactly as the adapter
    /// does and expects an `initialize` response, i.e. the binary Orbit picks is a working CLI.
    #[tokio::test]
    #[ignore]
    async fn live_codex_app_server_answers_initialize() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let path = super::resolve("codex").expect("codex resolves");
        eprintln!("resolved codex: {}", path.display());
        let mut cmd = super::command("codex", &["app-server".to_string()], &std::env::temp_dir()).unwrap();
        let mut child = cmd.spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut err = BufReader::new(child.stderr.take().unwrap()).lines();
        stdin.write_all(b"{\"id\":0,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"orbit\",\"title\":\"Orbit\",\"version\":\"0\"},\"capabilities\":null}}\n").await.unwrap();
        let got = tokio::time::timeout(std::time::Duration::from_secs(15), async {
            tokio::select! {
                l = out.next_line() => format!("stdout: {l:?}"),
                l = err.next_line() => format!("stderr: {l:?}"),
                s = child.wait() => format!("exited early: {s:?}"),
            }
        })
        .await;
        eprintln!("{got:?}");
        assert!(matches!(&got, Ok(s) if s.contains("result")), "{got:?}");
    }
}

#[cfg(all(test, unix))]
mod tree_tests {
    use super::*;
    use std::sync::Arc;

    fn sh(script: String) -> Command {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", &script]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        cmd
    }

    async fn gone(pid: u32) -> bool {
        for _ in 0..100 {
            // A dead process nobody has reaped yet is a zombie.
            if std::fs::read_to_string(format!("/proc/{pid}/stat")).map_or(true, |s| s.contains(") Z")) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        false
    }

    #[tokio::test]
    async fn a_finished_call_takes_what_it_started_with_it() {
        let out = output_in_tree(sh("cat; sleep 30 & echo $!".into()), b"in:".to_vec(), Duration::from_secs(20), ()).await.unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        assert!(out.status.success() && text.starts_with("in:"), "{text}");
        assert!(gone(text.trim_start_matches("in:").trim().parse().unwrap()).await);
    }

    #[tokio::test]
    async fn a_dropped_or_overdue_call_ends_its_tree_before_letting_go() {
        let tmp = tempfile::tempdir().unwrap();
        for overdue in [false, true] {
            let mark = tmp.path().join(format!("pid-{overdue}"));
            let held = Arc::new(());
            let limit = if overdue { Duration::from_secs(1) } else { Duration::from_secs(60) };
            let call = output_in_tree(sh(format!("sleep 30 & echo $! > {}; wait", mark.display())), vec![], limit, held.clone());
            let call = tokio::spawn(call);
            while !std::fs::read_to_string(&mark).is_ok_and(|s| s.ends_with('\n')) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            if overdue {
                assert_eq!(call.await.unwrap().unwrap_err().kind(), std::io::ErrorKind::TimedOut);
            } else {
                call.abort();
            }
            for _ in 0..100 {
                if Arc::strong_count(&held) == 1 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            assert_eq!(Arc::strong_count(&held), 1);
            assert!(gone(std::fs::read_to_string(&mark).unwrap().trim().parse().unwrap()).await);
        }
    }
}
