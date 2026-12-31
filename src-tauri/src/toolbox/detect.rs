//! How a project is tested, worked out from its files: the setup and test commands a built-in
//! toolbox starts with. It only reads (a few folders, size-capped, never through a link) and never
//! runs anything. Commands must work in both Windows `cmd` and `sh` from the project's root.
use super::config::{self, read_capped, Stack, Toolbox};
use serde_json::Value;
use std::path::{Path, PathBuf};

const READ_CAP: usize = 256 * 1024;
/// Folders one level down that are searched for projects, and how many may be used.
const MAX_FOLDERS: usize = 40;
const MAX_PROJECTS: usize = 4;
/// Entries and depth of the search for test files.
const MAX_SEARCHED: usize = 5000;
const MAX_DEPTH: usize = 5;
const SKIPPED: [&str; 7] = ["node_modules", "dist", "target", "build", "vendor", "venv", "__pycache__"];
const COMPILED_SECONDS: u64 = 900;
/// A Tauri app's first build in a new worktree is far slower than a plain crate's.
const TAURI_SECONDS: u64 = 1800;
/// So that such a build leaves the built-in toolbox's run time to do the work in.
const TAURI_MINUTES: u32 = 60;
const NOTHING: &str = "No tests were found. Type the command that tests this project, one per line.";

#[derive(Debug, Default)]
pub struct Detected {
    pub setup: Vec<String>,
    pub test: Vec<String>,
    /// The longest a command may need, or 0 to keep the toolbox's own.
    pub timeout_seconds: u64,
    /// What was found and why, for the person starting a run.
    pub notes: Vec<String>,
}

/// One project inside the repository: its root or a folder of it.
struct Part {
    stack: Stack,
    found: Detected,
}

/// A real file (a link does not count).
fn is_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

fn read(root: &Path, path: &Path) -> Option<String> {
    read_capped(root, path, READ_CAP).ok().flatten()
}

/// The entries of a folder, by name, so that the same project always gives the same answer.
fn entries(dir: &Path) -> Vec<(String, std::fs::FileType)> {
    let mut out: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .take(2000)
        .filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?)))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn searched_folder(name: &str) -> bool {
    !name.starts_with('.') && !SKIPPED.contains(&name)
}

/// A folder name that can go into a command without quoting.
fn plain(name: &str) -> bool {
    !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The files under `dir` whose name matches, as paths from `dir`.
fn files(dir: &Path, wanted: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let (mut out, mut seen) = (vec![], 0);
    let mut queue = std::collections::VecDeque::from([(PathBuf::new(), 0)]);
    while let Some((at, depth)) = queue.pop_front() {
        for (name, kind) in entries(&dir.join(&at)) {
            seen += 1;
            if seen > MAX_SEARCHED {
                return out;
            }
            if kind.is_dir() && depth < MAX_DEPTH && searched_folder(&name) {
                queue.push_back((at.join(&name), depth + 1));
            } else if kind.is_file() && wanted(&name) {
                out.push(at.join(&name));
            }
        }
    }
    out
}

/// One project folder. `dir` is empty for the root.
struct Folder<'a> {
    root: &'a Path,
    dir: &'a str,
}

impl Folder<'_> {
    fn path(&self) -> PathBuf {
        self.root.join(self.dir)
    }

    fn has(&self, file: &str) -> bool {
        is_file(&self.path().join(file))
    }

    fn read(&self, file: &str) -> Option<String> {
        read(self.root, &self.path().join(file))
    }

    fn label(&self, file: &str) -> String {
        if self.dir.is_empty() { file.into() } else { format!("{}/{file}", self.dir) }
    }

    /// `command`, run in this folder. Each command has a shell of its own, so `cd` does not carry.
    fn run(&self, command: impl AsRef<str>) -> String {
        let command = command.as_ref();
        if self.dir.is_empty() { command.into() } else { format!("cd {} && {command}", self.dir) }
    }
}

/// Which package manager a lockfile names. Shared with the ship check.
pub(crate) fn lockfile_runner(has: impl Fn(&str) -> bool) -> Option<&'static str> {
    if has("bun.lock") || has("bun.lockb") {
        Some("bun")
    } else if has("pnpm-lock.yaml") {
        Some("pnpm")
    } else if has("yarn.lock") {
        Some("yarn")
    } else {
        None
    }
}

/// The word that runs a tool installed by the project.
fn tool(runner: &str) -> &'static str {
    match runner {
        "bun" => "bunx",
        "pnpm" => "pnpm exec",
        "yarn" => "yarn",
        _ => "npx --no-install",
    }
}

/// The program a part of a script starts, past environment settings, and its arguments.
fn program(segment: &str) -> (&str, Vec<&str>) {
    let mut words = segment.split_whitespace().skip_while(|w| w.contains('=') || matches!(*w, "cross-env" | "npx" | "bunx"));
    (words.next().unwrap_or_default(), words.collect())
}

/// A command that runs the `name` script once. Test tools that wait for file changes would hang the
/// run until it times out. `None` when there is no safe way to run it once.
fn once(runner: &str, name: &str, script: &str) -> Option<String> {
    let run = format!("{runner} run {name}");
    let dashes = if runner == "npm" { " --" } else { "" };
    let segments: Vec<_> = script.split(['&', '|', ';']).map(str::trim).filter(|s| !s.is_empty()).collect();
    let flagged = |args: &[&str]| args.iter().any(|a| matches!(*a, "--watch" | "--watchAll" | "--watch=true" | "--watchAll=true"));
    let watching = segments.iter().find(|s| {
        let (tool, args) = program(s);
        match tool {
            "vitest" => flagged(&args) || args.first() == Some(&"watch") || !args.iter().any(|a| matches!(*a, "run" | "--run" | "--watch=false")),
            "ng" => args.first() == Some(&"test") && !args.iter().any(|a| matches!(*a, "--watch=false" | "--no-watch")),
            "react-scripts" => args.first() == Some(&"test") && !args.contains(&"--watchAll=false"),
            _ => flagged(&args),
        }
    });
    let Some(watching) = watching else { return Some(run) };
    let (program, args) = program(watching);
    let alone = segments.len() == 1;
    match program {
        "vitest" if alone && !flagged(&args) && !matches!(args.first(), Some(&"watch" | &"dev")) => Some(format!("{run}{dashes} --run")),
        "vitest" => Some(format!("{} vitest run", tool(runner))),
        "jest" if alone => Some(format!("{run}{dashes} --watch=false --watchAll=false")),
        "jest" => Some(format!("{} jest --ci", tool(runner))),
        "ng" if alone => Some(format!("{run}{dashes} --watch=false")),
        "react-scripts" if alone => Some(format!("{run}{dashes} --watchAll=false")),
        _ => None,
    }
}

fn javascript(at: &Folder) -> Option<Part> {
    if !at.has("package.json") {
        return None;
    }
    let manifest: Value = at.read("package.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let declared = manifest["packageManager"].as_str().and_then(|p| ["bun", "pnpm", "yarn", "npm"].into_iter().find(|r| p.split('@').next() == Some(r)));
    let runner = lockfile_runner(|f| at.has(f)).or(declared).unwrap_or("npm");
    let install = match runner {
        "bun" => "bun install",
        "pnpm" => "pnpm install --frozen-lockfile",
        "yarn" => "yarn install --frozen-lockfile",
        _ if at.has("package-lock.json") => "npm ci",
        _ => "npm install",
    };
    let file = at.label("package.json");
    let script = |name: &str| manifest["scripts"][name].as_str().filter(|s| !s.contains("no test specified"));
    let depends = |name: &str| ["dependencies", "devDependencies"].iter().any(|k| manifest[*k].get(name).is_some());
    let (mut test, mut notes) = (vec![], vec![]);

    let typecheck = ["typecheck", "type-check", "check-types"].into_iter().find(|n| script(n).is_some());
    let mut tsc = None;
    if let Some(name) = typecheck {
        test.push(format!("{runner} run {name}"));
        notes.push(format!("{file} has a {name} script."));
    } else if at.has("tsconfig.json") && depends("typescript") {
        tsc = Some(format!("{} tsc --noEmit", tool(runner)));
        test.extend(tsc.clone());
        notes.push(format!("{} and TypeScript: types are checked with tsc.", at.label("tsconfig.json")));
    }

    let mut tests = None;
    if let Some((name, body)) = ["test", "test:unit"].into_iter().find_map(|n| Some((n, script(n)?))) {
        tests = once(runner, name, body);
        notes.push(match &tests {
            Some(_) => format!("{file} has a {name} script."),
            None => format!("The {name} script in {file} waits for file changes, so it was left out."),
        });
    }
    if tests.is_none() {
        let known = ["vitest", "jest"].into_iter().find(|d| depends(d));
        if let Some(known) = known {
            let flags = if known == "vitest" { "run" } else { "--ci" };
            tests = Some(format!("{} {known} {flags} --passWithNoTests", tool(runner)));
            notes.push(format!("{file} uses {known}."));
        } else if runner == "bun" {
            let is_test = |n: &str| {
                let Some((stem, ext)) = n.rsplit_once('.') else { return false };
                matches!(ext, "js" | "jsx" | "ts" | "tsx" | "mjs" | "cjs") && [".test", ".spec", "_test", "_spec"].iter().any(|s| stem.ends_with(s))
            };
            if !files(&at.path(), is_test).is_empty() {
                tests = Some("bun test".into());
                notes.push(format!("Test files and a bun lockfile next to {file}: they run with bun test."));
            }
        }
    }
    match tests {
        Some(command) => test.push(command),
        None => {
            let build = script("build").filter(|b| !["--watch", "tauri build", "electron-builder"].iter().any(|s| b.contains(s)));
            if let Some(build) = build {
                if build.contains("tsc") {
                    test.retain(|c| Some(c) != tsc.as_ref());
                }
                test.push(format!("{runner} run build"));
                notes.push(format!("No tests next to {file}, so the build script checks that it compiles."));
            } else if test.is_empty() {
                notes.push(format!("No tests found next to {file}."));
            }
        }
    }
    let test = test.into_iter().map(|c| at.run(c)).collect();
    Some(Part { stack: Stack::TypeScript, found: Detected { setup: vec![at.run(install)], test, timeout_seconds: 0, notes } })
}

fn rust(at: &Folder) -> Option<Part> {
    if !at.has("Cargo.toml") {
        return None;
    }
    let test = if at.dir.is_empty() { "cargo test".into() } else { format!("cargo test --manifest-path {}", at.label("Cargo.toml")) };
    let timeout_seconds = if at.has("tauri.conf.json") { TAURI_SECONDS } else { COMPILED_SECONDS };
    let notes = vec![format!("{} is a Rust project.", at.label("Cargo.toml"))];
    Some(Part { stack: Stack::Rust, found: Detected { setup: vec![], test: vec![test], timeout_seconds, notes } })
}

const PYTHON_FILES: [&str; 6] = ["pyproject.toml", "setup.py", "setup.cfg", "pytest.ini", "tox.ini", "requirements.txt"];

fn python(at: &Folder) -> Option<Part> {
    let requirements: Vec<String> =
        entries(&at.path()).into_iter().map(|e| e.0).filter(|n| n.starts_with("requirements") && n.ends_with(".txt")).take(5).collect();
    if requirements.is_empty() && !PYTHON_FILES.iter().any(|f| at.has(f)) {
        return None;
    }
    let dir = at.path();
    let named = files(&dir, |n| n.ends_with(".py") && (n.starts_with("test") || n.ends_with("_test.py")));
    let mentions = |file: &str, word: &str| at.read(file).is_some_and(|t| t.contains(word));
    let configured = at.has("pytest.ini")
        || at.has("conftest.py")
        || at.has("tests/conftest.py")
        || ["pyproject.toml", "tox.ini", "setup.cfg"].into_iter().chain(requirements.iter().map(String::as_str)).any(|f| mentions(f, "pytest"))
        || named.iter().filter(|p| p.starts_with("tests")).take(20).any(|p| {
            read(at.root, &dir.join(p)).is_some_and(|t| t.lines().any(|l| l.starts_with("import pytest") || l.starts_with("from pytest")))
        });
    let (uv, poetry) = (at.has("uv.lock"), at.has("poetry.lock"));
    let lead = if uv { "uv run " } else if poetry { "poetry run " } else { "" };
    let mut found = Detected::default();
    // unittest only discovers files that start with "test".
    let unittest: Vec<&PathBuf> = named.iter().filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("test"))).collect();
    if configured && !named.is_empty() {
        let command = if lead.is_empty() { "python -m pytest".into() } else { format!("{lead}pytest") };
        found.test.push(at.run(command));
        found.notes.push(format!("{}: tests run with pytest.", at.label("Python project")));
    } else if let Some(first) = unittest.first() {
        let folder: Vec<_> = first.parent().into_iter().flat_map(Path::iter).filter_map(|c| c.to_str()).collect();
        let packaged = (1..=folder.len()).all(|n| is_file(&dir.join(folder[..n].iter().collect::<PathBuf>()).join("__init__.py")));
        let at_root = unittest.iter().any(|p| p.components().count() == 1);
        let discover = if at_root || packaged { String::new() } else { format!(" discover -s {}", folder.join("/")) };
        if discover.is_empty() || folder.iter().all(|c| plain(c)) {
            found.test.push(at.run(format!("{lead}python -m unittest{discover}")));
            found.notes.push(format!("{}: test files, run with unittest.", at.label("Python project")));
        }
    }
    if found.test.is_empty() {
        found.notes.push(format!("{}: no tests found.", at.label("Python project")));
    } else if poetry && !uv && !at.read("poetry.toml").is_some_and(|t| t.replace(' ', "").contains("create=false")) {
        // Into Poetry's own environment for this folder, never the machine's Python. A plain Python
        // project gets no setup, since installing there could change the machine's own.
        found.setup.push(at.run("poetry install --no-interaction"));
    }
    Some(Part { stack: Stack::Python, found })
}

fn go(at: &Folder) -> Option<Part> {
    at.has("go.mod").then(|| Part {
        stack: Stack::Generic,
        found: Detected { setup: vec![], test: vec![at.run("go test ./...")], timeout_seconds: COMPILED_SECONDS, notes: vec![format!("{} is a Go module.", at.label("go.mod"))] },
    })
}

fn dotnet(at: &Folder) -> Option<Part> {
    let names: Vec<String> = entries(&at.path()).into_iter().filter(|e| e.1.is_file()).map(|e| e.0).collect();
    let with = |ext: &str| names.iter().find(|n| Path::new(n).extension().and_then(|e| e.to_str()) == Some(ext));
    let file = with("sln").or_else(|| with("slnx")).or_else(|| with("csproj"))?;
    // At the root `dotnet` finds the file itself; elsewhere it is named.
    let target = if at.dir.is_empty() {
        String::new()
    } else if plain(file) {
        format!(" {}", at.label(file))
    } else {
        return None;
    };
    let found = Detected {
        setup: vec![format!("dotnet restore{target}")],
        test: vec![format!("dotnet build{target} --no-restore"), format!("dotnet test{target} --no-build")],
        timeout_seconds: 0,
        notes: vec![format!("{} is a .NET project.", at.label(file))],
    };
    Some(Part { stack: Stack::Dotnet, found })
}

fn java(at: &Folder) -> Option<Part> {
    let (file, command) = if at.has("pom.xml") {
        let wrapper = if cfg!(windows) { ("mvnw.cmd", ".\\mvnw.cmd") } else { ("mvnw", "./mvnw") };
        ("pom.xml", format!("{} -B test", if at.has(wrapper.0) { wrapper.1 } else { "mvn" }))
    } else {
        let file = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].into_iter().find(|f| at.has(f))?;
        let wrapper = if cfg!(windows) { ("gradlew.bat", ".\\gradlew.bat") } else { ("gradlew", "./gradlew") };
        (file, format!("{} test", if at.has(wrapper.0) { wrapper.1 } else { "gradle" }))
    };
    let found = Detected { setup: vec![], test: vec![at.run(command)], timeout_seconds: COMPILED_SECONDS, notes: vec![format!("{} is a Java project.", at.label(file))] };
    Some(Part { stack: Stack::Generic, found })
}

fn make(at: &Folder) -> Option<Part> {
    at.read("Makefile")?.lines().any(|l| l.strip_prefix("test").is_some_and(|r| r.trim_start().starts_with(':') && !r.trim_start().starts_with(":=")))
        .then(|| Part { stack: Stack::Generic, found: Detected { setup: vec![], test: vec!["make test".into()], timeout_seconds: 0, notes: vec!["The Makefile has a test target.".into()] } })
}

/// Every project found, root first.
fn parts(repo: &Path) -> Vec<Part> {
    let root = Folder { root: repo, dir: "" };
    let kinds: [fn(&Folder) -> Option<Part>; 6] = [javascript, rust, python, go, dotnet, java];
    let mut out: Vec<Part> = kinds.iter().filter_map(|k| k(&root)).collect();
    let bare = out.is_empty();
    let has = |out: &[Part], stack| out.iter().any(|p| p.stack == stack);
    let (no_rust, no_dotnet) = (!has(&out, Stack::Rust), !has(&out, Stack::Dotnet));
    let mut used = 0;
    let folders = entries(repo).into_iter().filter(|(name, kind)| kind.is_dir() && searched_folder(name) && plain(name));
    for (name, _) in folders.take(MAX_FOLDERS) {
        let at = Folder { root: repo, dir: &name };
        // Beside a manifest at the root (and its workspaces), only what the root's tools don't reach.
        let found: Vec<Part> = if bare {
            kinds.iter().filter_map(|k| k(&at)).collect()
        } else {
            [no_rust.then(|| rust(&at)).flatten(), no_dotnet.then(|| dotnet(&at)).flatten()].into_iter().flatten().collect()
        };
        if !found.is_empty() {
            out.extend(found);
            used += 1;
            if used == MAX_PROJECTS {
                break;
            }
        }
    }
    if out.iter().all(|p| p.found.test.is_empty()) {
        out.extend(make(&root));
    }
    out
}

fn combine(parts: impl IntoIterator<Item = Part>) -> Detected {
    let mut all = Detected::default();
    for part in parts {
        all.setup.extend(part.found.setup);
        all.test.extend(part.found.test);
        all.notes.extend(part.found.notes);
        all.timeout_seconds = all.timeout_seconds.max(part.found.timeout_seconds);
    }
    if all.timeout_seconds == TAURI_SECONDS {
        all.notes.push(format!("A Tauri app's first build is slow, so a run may take {TAURI_MINUTES} minutes."));
    }
    if all.test.is_empty() {
        all.notes.push(NOTHING.into());
    }
    all
}

/// What the template for `stack` should run in `repo`: everything found when it is the template the
/// project gets by itself, else only its own language's part. `None` leaves the template as it is.
pub fn for_stack(repo: &Path, stack: Stack) -> Option<Detected> {
    let found = parts(repo);
    if stack == config::detect_stack(repo) {
        return Some(combine(found));
    }
    let own: Vec<Part> = found.into_iter().filter(|p| p.stack == stack).collect();
    (!own.is_empty()).then(|| combine(own))
}

/// Puts the project's own commands into a built-in template.
pub fn apply(t: &mut Toolbox, stack: Stack, repo: &Path) {
    let Some(found) = for_stack(repo, stack) else { return };
    let e = &mut t.environment;
    (e.setup, e.test) = (found.setup, found.test);
    e.timeout_seconds = e.timeout_seconds.max(found.timeout_seconds);
    // Only ever a built-in's default: what the user chooses for a run or saves is applied over it.
    if found.timeout_seconds == TAURI_SECONDS {
        t.limits.max_minutes = t.limits.max_minutes.map(|m| m.max(TAURI_MINUTES));
    }
}

/// Why a built-in toolbox has the test commands it has. Empty for the user's own and the project's.
pub fn notes(t: &Toolbox, repo: &Path, added_check: bool) -> Vec<String> {
    let stack = [Stack::Dotnet, Stack::TypeScript, Stack::Rust, Stack::Python, Stack::Generic].into_iter().find(|s| config::template(*s, None).id == t.id);
    let mut notes = stack.and_then(|s| for_stack(repo, s)).map(|d| d.notes).unwrap_or_default();
    if added_check {
        notes.retain(|n| n != NOTHING);
        notes.push("Your check command for this project (from Settings) is included.".into());
    }
    notes
}

/// Adds the check command the user set for this project to a built-in toolbox's tests, unless it is
/// there already or the toolbox would refuse it. True when the toolbox now runs it.
pub fn add_check(t: &mut Toolbox, check: Option<&str>) -> bool {
    let Some(check) = check.map(str::trim).filter(|c| !c.is_empty() && t.builtin) else { return false };
    if t.environment.test.iter().any(|c| c == check) {
        return true;
    }
    t.environment.test.push(check.into());
    let fine = config::validate(t).is_empty();
    if !fine {
        t.environment.test.pop();
    }
    fine
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        for (file, body) in files {
            let path = tmp.path().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, body).unwrap();
        }
        tmp
    }

    fn commands(files: &[(&str, &str)]) -> (Vec<String>, Vec<String>) {
        let repo = project(files);
        let t = config::template(config::detect_stack(repo.path()), Some(repo.path()));
        assert_eq!(config::validate(&t), Vec::<String>::new(), "{files:?}");
        (t.environment.setup, t.environment.test)
    }

    type Case<'a> = (&'a [(&'a str, &'a str)], &'a [&'a str], &'a [&'a str]);

    #[test]
    fn javascript_projects() {
        let cases: &[Case] = &[
            (&[("package.json", r#"{"scripts":{"test":"node t.js","test:unit":"x","typecheck":"tsc","lint":"eslint"}}"#)], &["npm install"], &["npm run typecheck", "npm run test"]),
            (&[("package.json", r#"{"packageManager":"pnpm@9.1.0","scripts":{"check-types":"tsc","test:unit":"mocha"}}"#)], &["pnpm install --frozen-lockfile"], &["pnpm run check-types", "pnpm run test:unit"]),
            (&[("package.json", r#"{"scripts":{"test":"echo \"Error: no test specified\" && exit 1","build":"vite build","dev":"vite"}}"#), ("package-lock.json", "{}")], &["npm ci"], &["npm run build"]),
            (&[("package.json", r#"{"scripts":{"dev":"vite"}}"#)], &["npm install"], &[]),
            (&[("package.json", r#"{"scripts":{"build":"tsc && vite build"},"devDependencies":{"typescript":"5"}}"#), ("tsconfig.json", "{}")], &["npm install"], &["npm run build"]),
            (&[("package.json", r#"{"devDependencies":{"typescript":"5","vitest":"3"}}"#), ("tsconfig.json", "{}"), ("yarn.lock", "")], &["yarn install --frozen-lockfile"], &["yarn tsc --noEmit", "yarn vitest run --passWithNoTests"]),
            (&[("package.json", r#"{"devDependencies":{"jest":"29","@playwright/test":"1"}}"#)], &["npm install"], &["npx --no-install jest --ci --passWithNoTests"]),
            (&[("package.json", "{}"), ("bun.lock", ""), ("src/a.spec.tsx", "")], &["bun install"], &["bun test"]),
            (&[("package.json", "{}"), ("bun.lock", ""), ("node_modules/x/a.test.js", ""), ("dist/a.test.js", "")], &["bun install"], &[]),
            (&[("package.json", r#"{"workspaces":["p/*"],"scripts":{"test":"turbo test"}}"#), ("web/package.json", r#"{"scripts":{"test":"x"}}"#)], &["npm install"], &["npm run test"]),
        ];
        for (files, setup, test) in cases {
            assert_eq!(commands(files), (config_strings(setup), config_strings(test)), "{files:?}");
        }
    }

    fn config_strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_watching_test_script_runs_once() {
        for (runner, script, want) in [
            ("npm", "vitest", Some("npm run test -- --run")),
            ("bun", "vitest --coverage", Some("bun run test --run")),
            ("pnpm", "vitest run", Some("pnpm run test")),
            ("pnpm", "vitest --watch", Some("pnpm exec vitest run")),
            ("yarn", "vitest && eslint .", Some("yarn vitest run")),
            ("npm", "jest --watch", Some("npm run test -- --watch=false --watchAll=false")),
            ("npm", "react-scripts test", Some("npm run test -- --watchAll=false")),
            ("npm", "ng test", Some("npm run test -- --watch=false")),
            ("npm", "node --test", Some("npm run test")),
            ("npm", "mocha --watch", None),
        ] {
            assert_eq!(once(runner, "test", script).as_deref(), want, "{script}");
        }
    }

    #[test]
    fn other_languages_and_mixed_repositories() {
        let test_py = ("tests/test_a.py", "import unittest\n");
        let cases: &[Case] = &[
            (&[("requirements.txt", "flask\npytest\n"), test_py], &[], &["python -m pytest"]),
            (&[("setup.py", ""), test_py], &[], &["python -m unittest discover -s tests"]),
            (&[("setup.py", ""), test_py, ("tests/__init__.py", "")], &[], &["python -m unittest"]),
            (&[("pyproject.toml", "[project]"), ("tests/test_a.py", "import pytest\n"), ("uv.lock", "")], &[], &["uv run pytest"]),
            (&[("pyproject.toml", "[tool.pytest.ini_options]"), test_py, ("poetry.lock", "")], &["poetry install --no-interaction"], &["poetry run pytest"]),
            (&[("pyproject.toml", "[tool.pytest.ini_options]")], &[], &[]),
            (&[("go.mod", "module x")], &[], &["go test ./..."]),
            (&[("App.sln", "")], &["dotnet restore"], &["dotnet build --no-restore", "dotnet test --no-build"]),
            (&[("Makefile", "test:\n\ttrue\n")], &[], &["make test"]),
            (&[("Cargo.toml", ""), ("sub/Cargo.toml", "")], &[], &["cargo test"]),
            (
                &[("package.json", r#"{"scripts":{"test":"x"}}"#), ("src-tauri/Cargo.toml", ""), ("tools/package.json", "{}")],
                &["npm install"],
                &["npm run test", "cargo test --manifest-path src-tauri/Cargo.toml"],
            ),
            (
                &[("frontend/package.json", r#"{"scripts":{"test":"x"}}"#), ("backend/go.mod", ""), ("odd name/go.mod", ""), ("a&b/go.mod", ""), ("node_modules/go.mod", "")],
                &["cd frontend && npm install"],
                &["cd backend && go test ./...", "cd frontend && npm run test"],
            ),
            (&[("api/App.csproj", "")], &["dotnet restore api/App.csproj"], &["dotnet build api/App.csproj --no-restore", "dotnet test api/App.csproj --no-build"]),
        ];
        for (files, setup, test) in cases {
            assert_eq!(commands(files), (config_strings(setup), config_strings(test)), "{files:?}");
        }
        let (wrapper, command) = if cfg!(windows) { ("gradlew.bat", ".\\gradlew.bat test") } else { ("gradlew", "./gradlew test") };
        assert_eq!(commands(&[("build.gradle", ""), (wrapper, "")]).1, [command]);
        assert_eq!(commands(&[("pom.xml", "")]).1, ["mvn -B test"]);
    }

    #[test]
    fn orbit_itself() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let t = config::template(config::detect_stack(repo), Some(repo));
        assert_eq!(t.environment.setup, ["bun install"]);
        assert_eq!(t.environment.test, ["bunx tsc --noEmit", "bun test", "cargo test --manifest-path src-tauri/Cargo.toml"]);
        assert_eq!(t.environment.timeout_seconds, TAURI_SECONDS);
        assert_eq!(t.limits.max_minutes, Some(TAURI_MINUTES));
        assert!(!notes(&t, repo, false).is_empty());
    }

    #[test]
    fn an_explicit_template_keeps_to_its_language() {
        let repo = project(&[("package.json", r#"{"scripts":{"test":"x"}}"#), ("src-tauri/Cargo.toml", "")]);
        let rust = config::template(Stack::Rust, Some(repo.path()));
        assert_eq!(rust.environment.test, ["cargo test --manifest-path src-tauri/Cargo.toml"]);
        assert_eq!(config::template(Stack::Python, Some(repo.path())).environment.test, ["python -m pytest"]);
    }

    #[test]
    fn nothing_found_says_so_and_the_check_command_is_added() {
        let repo = project(&[("README.md", "")]);
        let mut t = config::template(Stack::Generic, Some(repo.path()));
        assert_eq!(notes(&t, repo.path(), false), [NOTHING]);
        add_check(&mut t, Some(" make check "));
        add_check(&mut t, Some("make check"));
        add_check(&mut t, Some("rm -rf /"));
        add_check(&mut t, Some("  "));
        assert_eq!(t.environment.test, ["make check"]);
        t.builtin = false;
        add_check(&mut t, Some("make other"));
        assert_eq!(t.environment.test, ["make check"]);
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        let outside = project(&[("package.json", r#"{"scripts":{"test":"x"}}"#), ("Cargo.toml", "")]);
        let repo = project(&[]);
        std::os::unix::fs::symlink(outside.path(), repo.path().join("linked")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("package.json"), repo.path().join("package.json")).unwrap();
        assert!(for_stack(repo.path(), config::detect_stack(repo.path())).unwrap().test.is_empty());
    }
}
