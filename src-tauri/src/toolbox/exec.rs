//! The run's own command runner (streamed, timed, killable) and the secret masking applied to
//! everything a run shows, stores or sends to a model.
use std::collections::VecDeque;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// How much of a command's output is kept.
const TAIL_LINES: usize = 200;
const TAIL_BYTES: usize = 8 * 1024;
/// A line longer than this is shown in pieces.
const LINE_BYTES: usize = 32 * 1024;

const MASK: &str = "[masked]";
const MIN_SECRET: usize = 6;

/// Values to blank out: `.env` files of the project and environment variables that look secret.
#[derive(Debug, Clone, Default)]
pub struct Masker {
    /// Longest first, so a secret containing another is replaced whole.
    secrets: Vec<String>,
}

fn secret_name(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    if matches!(n.as_str(), "PWD" | "OLDPWD") || n.contains("AUTHOR") {
        return false;
    }
    ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "CREDENTIAL", "PRIVATE", "CONNECTIONSTRING", "CONNECTION_STRING", "AUTH", "DSN", "_PWD", "_PASS"]
        .iter()
        .any(|part| n.contains(part))
}

/// Ordinary configuration words (`production`, `true`, `8080`, a local address) that would corrupt
/// diffs and prompts if they were blanked everywhere. Only for names that do not look secret.
fn plain_value(value: &str) -> bool {
    let v = value.trim();
    v.chars().all(|c| c.is_ascii_alphabetic()) || v.parse::<f64>().is_ok() || v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("false") || local_url(v)
}

/// A URL on this computer that carries no user, password or query.
fn local_url(v: &str) -> bool {
    let Some((scheme, rest)) = v.split_once("://") else { return false };
    if scheme.is_empty() || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || c == '+') || rest.contains(['@', '?', '#', ' ']) {
        return false;
    }
    let authority = rest.split('/').next().unwrap_or_default();
    let (host, port) = match authority.strip_prefix("[::1]") {
        Some(port) => ("[::1]", port.strip_prefix(':').unwrap_or(port)),
        None => authority.split_once(':').unwrap_or((authority, "")),
    };
    matches!(host.to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "[::1]") && port.chars().all(|c| c.is_ascii_digit())
}

/// The names and values of a dotenv file, including quoted values that span lines.
fn dotenv_values(text: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else { continue };
        let name = name.trim();
        let name = name.strip_prefix("export ").unwrap_or(name).trim().to_string();
        let value = value.trim();
        match value.chars().next() {
            Some(quote @ ('"' | '\'')) => {
                let mut body = value[1..].to_string();
                while !body.contains(quote) {
                    let Some(next) = lines.next() else { break };
                    body.push('\n');
                    body.push_str(next);
                }
                out.push((name, body.split(quote).next().unwrap_or_default().to_string()));
            }
            _ => out.push((name, value.split(" #").next().unwrap_or_default().trim().to_string())),
        }
    }
    out
}

fn env_files(dir: &Path, depth: usize, found: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten().take(2000) {
        if found.len() >= 50 {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if depth > 0 && !matches!(name.as_str(), ".git" | "node_modules" | "target" | "bin" | "obj") {
                env_files(&entry.path(), depth - 1, found);
            }
        } else if (name == ".env" || name.starts_with(".env.") || name.ends_with(".env"))
            && ![".example", ".sample", ".template"].iter().any(|s| name.ends_with(s))
        {
            found.push(entry.path());
        }
    }
}

impl Masker {
    pub fn new(values: impl IntoIterator<Item = String>) -> Self {
        // Output is masked line by line, so each line of a long value is a secret of its own.
        let mut secrets: Vec<String> = values
            .into_iter()
            .flat_map(|v| v.split(['\n', '\r']).chain(v.split("\\n")).map(|l| l.trim().to_string()).collect::<Vec<_>>())
            .filter(|v| v.chars().count() >= MIN_SECRET && v != MASK)
            .collect();
        // Text fenced as a JSON string (once, or twice for a list inside one) spells `\` and `"` differently.
        let escaped = |s: &str| serde_json::Value::from(s).to_string().strip_prefix('"')?.strip_suffix('"').map(String::from);
        for i in 0..secrets.len() {
            let once = escaped(&secrets[i]).filter(|e| *e != secrets[i]);
            if let Some(once) = once {
                secrets.extend(escaped(&once));
                secrets.push(once);
            }
        }
        secrets.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
        secrets.dedup();
        Masker { secrets }
    }

    /// Reads the `.env` files under each of `dirs` and this process's secret-looking variables.
    pub fn load(dirs: &[&Path]) -> Self {
        let mut values: Vec<String> = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .filter(|(k, _)| secret_name(k))
            .map(|(_, v)| v)
            .collect();
        for dir in dirs {
            let mut files = vec![];
            env_files(dir, 3, &mut files);
            for file in files {
                let mut text = String::new();
                // A linked .env is still read: its values are what the commands see.
                if std::fs::metadata(&file).is_ok_and(|m| m.is_file()) && std::fs::File::open(&file).and_then(|f| f.take(64 * 1024).read_to_string(&mut text)).is_ok() {
                    values.extend(dotenv_values(&text).into_iter().filter(|(name, value)| secret_name(name) || !plain_value(value)).map(|(_, value)| value));
                }
            }
        }
        Masker::new(values)
    }

    pub fn mask(&self, text: &str) -> String {
        let mut out = text.to_string();
        for secret in &self.secrets {
            if out.contains(secret.as_str()) {
                out = out.replace(secret.as_str(), MASK);
            }
        }
        out
    }

    /// Masks every string inside a JSON value.
    pub fn mask_json(&self, value: &mut serde_json::Value) {
        match value {
            serde_json::Value::String(s) => *s = self.mask(s),
            serde_json::Value::Array(a) => a.iter_mut().for_each(|v| self.mask_json(v)),
            serde_json::Value::Object(o) => o.values_mut().for_each(|v| self.mask_json(v)),
            _ => {}
        }
    }

    /// The length of the longest secret, in bytes.
    pub fn longest(&self) -> usize {
        self.secrets.first().map_or(0, String::len)
    }
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Ended {
    Passed,
    Failed,
    TimedOut,
    Cancelled,
}

#[derive(Debug)]
pub struct Ran {
    pub ended: Ended,
    /// The last of stdout and stderr, masked.
    pub tail: String,
}

struct Output<'a> {
    masker: &'a Masker,
    tail: VecDeque<String>,
    on_line: &'a mut dyn FnMut(&str),
}

impl Output<'_> {
    fn emit(&mut self, line: String) {
        (self.on_line)(&line);
        if self.tail.len() == TAIL_LINES {
            self.tail.pop_front();
        }
        self.tail.push_back(line);
    }

    /// Takes every finished line out of `buffer`. A very long unfinished one is let out in pieces,
    /// holding back enough that a secret cannot straddle two of them unmasked.
    fn drain(&mut self, buffer: &mut Vec<u8>, ended: bool) {
        while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            let line = self.masker.mask(String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']));
            self.emit(line);
        }
        if ended && !buffer.is_empty() {
            let line = self.masker.mask(String::from_utf8_lossy(buffer).trim_end_matches('\r'));
            buffer.clear();
            self.emit(line);
        } else if buffer.len() > LINE_BYTES + self.masker.longest() {
            let masked = self.masker.mask(&String::from_utf8_lossy(buffer));
            let mut cut = masked.len().saturating_sub(self.masker.longest());
            while !masked.is_char_boundary(cut) {
                cut -= 1;
            }
            *buffer = masked.as_bytes()[cut..].to_vec();
            self.emit(masked[..cut].to_string());
        }
    }

    fn tail(&self) -> String {
        let text = self.tail.iter().cloned().collect::<Vec<_>>().join("\n");
        crate::turn_checks::failure_tail(&text, TAIL_LINES, TAIL_BYTES)
    }
}

/// Something a command started, kept until teardown is over so that nothing it left behind survives.
#[derive(Debug)]
pub struct Group {
    pid: u32,
    /// Windows: a job of the command's own. Closing it (here, on drop) ends every process in it.
    #[cfg(windows)]
    _job: Option<crate::agent::job::Job>,
}

/// Runs one command through the platform shell in `dir`. Its process tree is killed on timeout or
/// when `cancel` is set. `groups` collects what was started, so [`kill_leftovers`] can end anything a
/// command left running. Blocking.
pub fn run_command(dir: &Path, command: &str, timeout: Duration, masker: &Masker, cancel: &AtomicBool, groups: &mut Vec<Group>, on_line: &mut dyn FnMut(&str)) -> Ran {
    let mut out = Output { masker, tail: VecDeque::new(), on_line };
    #[cfg(windows)]
    let spawned = crate::agent::process::spawn_std_held(&mut crate::checks::shell(dir, command));
    #[cfg(not(windows))]
    let spawned = crate::agent::process::spawn_std(&mut crate::checks::shell(dir, command)).map(|c| (c, ()));
    #[cfg_attr(not(windows), allow(unused_variables))]
    let (mut child, job) = match spawned {
        Ok(c) => c,
        Err(e) => {
            out.emit(masker.mask(&format!("Could not start `{command}`: {e}")));
            return Ran { ended: Ended::Failed, tail: out.tail() };
        }
    };
    groups.push(Group {
        pid: child.id(),
        #[cfg(windows)]
        _job: job,
    });
    let (tx, rx) = mpsc::sync_channel::<(usize, Vec<u8>)>(64);
    let pipes: [Option<Box<dyn Read + Send>>; 2] =
        [child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>), child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)];
    for (i, pipe) in pipes.into_iter().enumerate() {
        let (tx, Some(mut pipe)) = (tx.clone(), pipe) else { continue };
        std::thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if tx.send((i, chunk[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(tx);
    let mut buffers = [vec![], vec![]];
    let started = Instant::now();
    // Set once the command itself is gone: something it left behind may hold the pipes open.
    let mut gone: Option<(Instant, Ended)> = None;
    let ended = loop {
        match rx.recv_timeout(Duration::from_millis(30)) {
            Ok((i, bytes)) => {
                buffers[i].extend_from_slice(&bytes);
                out.drain(&mut buffers[i], false);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if let Some((_, ended)) = gone {
                    break ended;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if let Some((at, ended)) = gone {
            if at.elapsed() > Duration::from_secs(1) {
                break ended;
            }
            continue;
        }
        let stop = if cancel.load(Ordering::SeqCst) {
            Some(Ended::Cancelled)
        } else if started.elapsed() >= timeout {
            Some(Ended::TimedOut)
        } else {
            None
        };
        if let Some(why) = stop {
            crate::checks::kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            gone = Some((Instant::now(), why));
            continue;
        }
        match child.try_wait() {
            Ok(Some(status)) => gone = Some((Instant::now(), if status.success() { Ended::Passed } else { Ended::Failed })),
            Ok(None) => {}
            Err(_) => gone = Some((Instant::now(), Ended::Failed)),
        }
    };
    for buffer in &mut buffers {
        out.drain(buffer, true);
    }
    if ended == Ended::TimedOut {
        out.emit(format!("Stopped after {} seconds (the command timeout).", timeout.as_secs()));
    }
    Ran { ended, tail: out.tail() }
}

/// Ends whatever earlier commands left running in the background: the process group on Unix, the
/// command's job on Windows (closed as the entry is dropped).
pub fn kill_leftovers(groups: &mut Vec<Group>) {
    for group in groups.drain(..) {
        if cfg!(not(windows)) {
            crate::checks::kill_tree(group.pid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotenv_values_and_secret_names_are_masked() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("api")).unwrap();
        std::fs::write(
            tmp.path().join(".env"),
            "# c\nexport A=hunter22\nB=\"quoted value\" \nC=short\nD='multi-line-one\nmulti-line-two'\nE=plain123 # note\n",
        )
        .unwrap();
        std::fs::write(tmp.path().join("api/.env.local"), "F=nested-secret\n").unwrap();
        std::fs::write(tmp.path().join(".env.example"), "G=placeholder-value\n").unwrap();
        let m = Masker::load(&[tmp.path()]);
        let text = "hunter22 quoted value short multi-line-one multi-line-two plain123 nested-secret placeholder-value";
        assert_eq!(m.mask(text), "[masked] [masked] short [masked] [masked] [masked] [masked] placeholder-value");
        for name in ["API_KEY", "gh_token", "DB_PASSWORD", "Npm_Auth", "SENTRY_DSN"] {
            assert!(secret_name(name), "{name}");
        }
        for name in ["PATH", "PWD", "HOME", "GIT_AUTHOR_NAME"] {
            assert!(!secret_name(name), "{name}");
        }
        std::fs::write(
            tmp.path().join(".env"),
            "NODE_ENV=production\nDEBUG=falsey\nPORT=123456\nAPI=http://localhost:3000/v1\nAPI6=http://[::1]:80\nDB=postgres://u:pw@localhost/db\nREMOTE=https://internal.example.com\nAPI_TOKEN=production\nMY_SECRET=1234567\n",
        )
        .unwrap();
        let m = Masker::load(&[tmp.path()]);
        assert_eq!(m.mask("falsey 123456 http://localhost:3000/v1 http://[::1]:80"), "falsey 123456 http://localhost:3000/v1 http://[::1]:80");
        // A secret-looking name is always masked, whatever its value looks like.
        assert_eq!(m.mask("production 1234567 postgres://u:pw@localhost/db https://internal.example.com"), "[masked] [masked] [masked] [masked]");
        assert!(plain_value("development") && plain_value("true") && !plain_value("http://localhost.evil.com") && !plain_value("http://localhost/?k=abc"));
        let odd = r#"pa\ss"word"#;
        let masker = Masker::new([odd.to_string()]);
        let once = crate::toolbox::prompts::data("Diff", odd);
        let twice = crate::toolbox::prompts::data("Findings", &serde_json::to_string(odd).unwrap());
        for text in [odd, &once, &twice] {
            let masked = masker.mask(text);
            assert!(masked.contains(MASK) && !masked.contains("word") && !masked.contains("ss"), "{masked}");
        }
        assert_eq!(Masker::new(["abcdef".into(), "abcdefghij".into()]).mask("abcdefghij abcdef"), "[masked] [masked]");
    }

    #[cfg(unix)]
    fn run(command: &str, timeout: u64, cancel: &AtomicBool) -> (Ran, Vec<String>) {
        let tmp = tempfile::tempdir().unwrap();
        let masker = Masker::new(["topsecret-value".into()]);
        let (mut lines, mut groups) = (vec![], vec![]);
        let ran = run_command(tmp.path(), command, Duration::from_secs(timeout), &masker, cancel, &mut groups, &mut |l| lines.push(l.to_string()));
        kill_leftovers(&mut groups);
        (ran, lines)
    }

    #[cfg(unix)]
    #[test]
    fn commands_stream_masked_output_and_report_how_they_ended() {
        let never = AtomicBool::new(false);
        let (ran, lines) = run("echo token topsecret-value; echo err >&2", 30, &never);
        assert_eq!(ran.ended, Ended::Passed);
        assert!(lines.contains(&"token [masked]".to_string()) && lines.contains(&"err".to_string()), "{lines:?}");
        assert!(!ran.tail.contains("topsecret"));
        assert_eq!(run("exit 3", 30, &never).0.ended, Ended::Failed);
        // A long line without a newline is cut into pieces and still masked.
        let (ran, lines) = run("head -c 40000 /dev/zero | tr '\\0' a; printf topsecret-value; head -c 40000 /dev/zero | tr '\\0' b", 30, &never);
        assert!(lines.len() > 1 && !lines.concat().contains("topsecret") && lines.concat().contains(MASK), "{}", ran.tail.len());
    }

    #[cfg(windows)]
    #[test]
    fn what_a_command_leaves_running_ends_with_the_run() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut groups, never) = (vec![], AtomicBool::new(false));
        let line = "start /b cmd /c \"ping -n 5 127.0.0.1 >nul & echo x> late.txt\"";
        run_command(tmp.path(), line, Duration::from_secs(30), &Masker::default(), &never, &mut groups, &mut |_| {});
        kill_leftovers(&mut groups);
        std::thread::sleep(Duration::from_secs(8));
        assert!(!tmp.path().join("late.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_timeout_or_a_stop_kills_the_whole_tree() {
        for (timeout, stop, want) in [(1, false, Ended::TimedOut), (30, true, Ended::Cancelled)] {
            let started = Instant::now();
            let (ran, lines) = run("sleep 20 & echo $!; wait", timeout, &AtomicBool::new(stop));
            assert_eq!(ran.ended, want);
            assert!(started.elapsed() < Duration::from_secs(8));
            if let Some(pid) = lines.first().and_then(|l| l.parse::<u32>().ok()) {
                std::thread::sleep(Duration::from_millis(100));
                // Gone, or a zombie waiting for its new parent to collect it.
                let state = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
                assert!(state.is_empty() || state.contains(") Z"), "{state}");
            }
        }
    }
}
