//! The Toolbox model: defaults, validation, the YAML format of the spec, stack templates, and which
//! toolbox applies to a project. Nothing here runs anything.
//!
//! The one file read from a project, `.toolbox/config.yaml`, is data from the repository: it is never
//! followed through a link, is size-capped, and its commands need approval before they run.
use crate::agent::AgentKind;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use regex::Regex;
use std::io::Read;
use std::sync::LazyLock;
use std::path::{Component, Path};

/// Largest YAML document accepted, from a file or from the import box.
pub const MAX_YAML_BYTES: usize = 64 * 1024;
/// The toolbox id of a project's own `.toolbox/config.yaml`.
pub const PROJECT_ID: &str = "project";
pub const PROJECT_FILE: &str = ".toolbox/config.yaml";
const BUILTIN: &str = "builtin:";
const MAX_LANES: usize = 16;
const MAX_TEXT: usize = 8000;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Nit,
    Low,
    Medium,
    High,
    Critical,
}

impl Severity {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "nit" => Some(Self::Nit),
            "low" => Some(Self::Low),
            "medium" => Some(Self::Medium),
            "high" => Some(Self::High),
            "critical" => Some(Self::Critical),
            _ => None,
        }
    }
}

/// Findings strictly above this block success.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StopThreshold {
    None,
    Nit,
    Low,
    Medium,
}

impl StopThreshold {
    pub fn blocks(self, severity: Severity) -> bool {
        match self {
            Self::None => true,
            Self::Nit => severity > Severity::Nit,
            Self::Low => severity > Severity::Low,
            Self::Medium => severity > Severity::Medium,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReReview {
    Targeted,
    Full,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum OnFailure {
    Pause,
    WipBranch,
    Rollback,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HandoffAction {
    DraftPr,
    CommitLocal,
    FixRemaining,
    FollowUp,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub include_files: Vec<String>,
    pub exclude_globs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stage {
    pub agent: AgentKind,
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    pub instructions: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub setup: Vec<String>,
    pub test: Vec<String>,
    pub teardown: Vec<String>,
    pub timeout_seconds: u64,
    pub retry_failed_once: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Lane {
    pub id: String,
    pub enabled: bool,
    pub prompt: String,
    pub agent: Option<AgentKind>,
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub stop_threshold: StopThreshold,
    pub max_iterations: u32,
    pub re_review: ReReview,
    pub max_tokens: Option<u64>,
    pub max_minutes: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    pub actions: Vec<HandoffAction>,
    pub conventional_commits: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Toolbox {
    pub id: String,
    pub name: String,
    pub version: u32,
    pub builtin: bool,
    pub guidance: String,
    pub context: Context,
    pub planner: Stage,
    pub implementer: Stage,
    /// The implementer also gets the connectors of the user's own Claude setup, not only Orbit's MCP
    /// servers. Left out when off, so approvals of earlier toolboxes still hold.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub use_connected_apps: bool,
    pub environment: Environment,
    pub lanes: Vec<Lane>,
    #[serde(rename = "loop")]
    pub limits: Limits,
    pub on_failure: OnFailure,
    pub handoff: Handoff,
    pub command_denylist: Vec<String>,
}

/// What the user changed for one run only, over the toolbox it starts from.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOptions {
    pub stop_threshold: StopThreshold,
    pub max_iterations: u32,
    pub max_tokens: Option<u64>,
    pub max_minutes: Option<u32>,
    /// The lanes to run, by id. The rest stay in the run, switched off.
    pub lanes: Vec<String>,
    /// One more reviewer, in the user's own words. Empty for none.
    pub extra_check: String,
    pub planner: StageAgent,
    pub implementer: StageAgent,
    #[serde(default)]
    pub use_connected_apps: bool,
    pub test: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StageAgent {
    pub agent: AgentKind,
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

impl RunOptions {
    /// The result still goes through `validate`.
    pub fn apply(self, t: &mut Toolbox) {
        t.limits.stop_threshold = self.stop_threshold;
        t.limits.max_iterations = self.max_iterations;
        t.limits.max_tokens = self.max_tokens;
        t.limits.max_minutes = self.max_minutes;
        for lane in &mut t.lanes {
            lane.enabled = self.lanes.contains(&lane.id);
        }
        if !self.extra_check.trim().is_empty() {
            t.lanes.retain(|l| l.id != "your_check");
            t.lanes.push(Lane { id: "your_check".into(), enabled: true, prompt: self.extra_check.trim().into(), agent: None, model: None, effort: None });
        }
        (t.planner.agent, t.planner.model, t.planner.effort) = (self.planner.agent, self.planner.model, self.planner.effort);
        (t.implementer.agent, t.implementer.model, t.implementer.effort) = (self.implementer.agent, self.implementer.model, self.implementer.effort);
        t.use_connected_apps = self.use_connected_apps;
        t.environment.test = self.test;
    }
}

/// The spec's eight lanes. The first four here are on by default: more lanes by more passes costs a lot.
const LANES: [(&str, bool, &str); 8] = [
    ("correctness", true, "Check logic, null and bounds safety, concurrency, state invariants and edge cases."),
    ("security", true, "Audit for injection, authentication and authorisation flaws, open redirects, SSRF and secret exposure."),
    ("test_coverage", true, "Check that tests cover the happy path, regressions and key edge cases, and are not brittle."),
    ("codebase_standards", true, "Check the repository's conventions, registration patterns and formatting consistency."),
    ("architecture", false, "Check layer boundaries, dependency direction, modularity and coupling."),
    ("performance", false, "Look for unnecessary allocations, N+1 queries and blocking calls in async code."),
    ("maintainability", false, "Check readability, naming, duplication, dead code and complexity."),
    ("error_handling", false, "Check exception boundaries, retry and fallback safety and actionable logging."),
];

fn default_prompt(lane: &str) -> Option<&'static str> {
    LANES.iter().find(|l| l.0 == lane).map(|l| l.2)
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Every built-in template before stack-specific settings.
fn base(id: &str, name: &str) -> Toolbox {
    let stage = |instructions: &str| Stage { agent: AgentKind::Claude, model: None, effort: None, instructions: instructions.into() };
    Toolbox {
        id: format!("{BUILTIN}{id}"),
        name: name.into(),
        version: 1,
        builtin: true,
        guidance: String::new(),
        context: Context { include_files: strings(&["AGENTS.md", "README.md"]), exclude_globs: strings(&["**/node_modules/**"]) },
        planner: stage("Read the relevant code and list the affected files, the approach, the risks and how to test it."),
        implementer: stage("Implement the approved plan cleanly, with no unrelated changes."),
        use_connected_apps: false,
        environment: Environment { setup: vec![], test: vec![], teardown: vec![], timeout_seconds: 300, retry_failed_once: true },
        lanes: LANES.iter().map(|(id, on, prompt)| Lane { id: id.to_string(), enabled: *on, prompt: prompt.to_string(), agent: None, model: None, effort: None }).collect(),
        limits: Limits { stop_threshold: StopThreshold::Low, max_iterations: 3, re_review: ReReview::Targeted, max_tokens: Some(750_000), max_minutes: Some(30) },
        on_failure: OnFailure::Pause,
        handoff: Handoff {
            actions: vec![HandoffAction::DraftPr, HandoffAction::CommitLocal, HandoffAction::FixRemaining, HandoffAction::FollowUp],
            conventional_commits: true,
        },
        command_denylist: strings(&["git push --force", "rm -rf /"]),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stack {
    Dotnet,
    TypeScript,
    Rust,
    Python,
    Generic,
}

/// Reads file names only, at the repository root and one folder down for .NET projects.
pub fn detect_stack(repo: &Path) -> Stack {
    let is_dotnet = |p: &Path| p.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e, "sln" | "slnx" | "csproj"));
    let entries = |dir: &Path| std::fs::read_dir(dir).into_iter().flatten().flatten().take(500).map(|e| (e.path(), e.file_type().ok())).collect::<Vec<_>>();
    for (path, kind) in entries(repo) {
        if is_dotnet(&path) || (kind.is_some_and(|k| k.is_dir()) && entries(&path).iter().any(|(p, _)| is_dotnet(p))) {
            return Stack::Dotnet;
        }
    }
    if repo.join("package.json").is_file() {
        Stack::TypeScript
    } else if repo.join("Cargo.toml").is_file() {
        Stack::Rust
    } else if ["pyproject.toml", "requirements.txt", "setup.py", "pytest.ini"].iter().any(|f| repo.join(f).is_file()) {
        Stack::Python
    } else {
        Stack::Generic
    }
}

/// The template for `stack`. With `repo`, the commands follow what `detect` finds in it.
pub fn template(stack: Stack, repo: Option<&Path>) -> Toolbox {
    let mut t = match stack {
        Stack::Dotnet => {
            let mut t = base("dotnet", ".NET / C#");
            t.environment.setup = strings(&["dotnet restore"]);
            t.environment.test = strings(&["dotnet build --no-restore", "dotnet test --no-build"]);
            t.context.exclude_globs = strings(&["**/bin/**", "**/obj/**"]);
            t
        }
        Stack::TypeScript => {
            let mut t = base("typescript", "TypeScript / JavaScript");
            t.environment.setup = strings(&["npm install"]);
            t.environment.test = strings(&["npm test"]);
            t.context.exclude_globs = strings(&["**/node_modules/**", "**/dist/**", "**/build/**"]);
            t
        }
        Stack::Rust => {
            let mut t = base("rust", "Rust");
            t.environment.test = strings(&["cargo test"]);
            t.environment.timeout_seconds = 900;
            t.context.exclude_globs = strings(&["**/target/**"]);
            t
        }
        Stack::Python => {
            // No setup: installing could change the machine's own Python.
            let mut t = base("python", "Python");
            t.environment.test = strings(&["python -m pytest"]);
            t.context.exclude_globs = strings(&["**/.venv/**", "**/__pycache__/**"]);
            t
        }
        Stack::Generic => base("generic", "Generic"),
    };
    if let Some(repo) = repo {
        super::detect::apply(&mut t, stack, repo);
    }
    t
}

/// The built-in templates, in the order the library lists them.
pub fn templates() -> Vec<Toolbox> {
    [Stack::Dotnet, Stack::TypeScript, Stack::Rust, Stack::Python, Stack::Generic].into_iter().map(|s| template(s, None)).collect()
}

/// A built-in by id, with its commands adjusted to `repo`.
pub fn builtin(id: &str, repo: Option<&Path>) -> Option<Toolbox> {
    let stack = [Stack::Dotnet, Stack::TypeScript, Stack::Rust, Stack::Python, Stack::Generic].into_iter().find(|s| template(*s, None).id == id)?;
    Some(template(stack, repo))
}

pub fn is_builtin_id(id: &str) -> bool {
    id.starts_with(BUILTIN)
}

/// Every command a toolbox would run, in the order shown to the user.
pub fn commands(t: &Toolbox) -> Vec<String> {
    let e = &t.environment;
    e.setup.iter().chain(&e.test).chain(&e.teardown).cloned().collect()
}

/// What an approval covers: the whole toolbox, since its guidance, instructions, lanes and limits
/// steer the run as much as its commands do.
pub fn commands_hash(t: &Toolbox) -> String {
    let body = serde_json::to_vec(t).unwrap_or_default();
    format!("{:x}", Sha256::digest(body))
}

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// A guard against typos only: the same command can be written many other ways. Project trust, command
/// approval and the agent access settings are the boundary.
pub fn denied<'a>(command: &str, denylist: &'a [String]) -> Option<&'a str> {
    let command = squash(command);
    let edge = |c: Option<char>| c.is_none_or(|c| c.is_whitespace() || ";&|()\"'".contains(c));
    denylist.iter().map(String::as_str).find(|entry| {
        let needle = squash(entry);
        !needle.is_empty()
            && command.match_indices(&needle).any(|(i, m)| edge(command[..i].chars().next_back()) && edge(command[i + m.len()..].chars().next()))
    })
}

pub(super) fn safe_relative(path: &str) -> bool {
    let p = Path::new(path);
    !path.trim().is_empty() && !path.contains(':') && !path.starts_with(['/', '\\']) && !path.split(['/', '\\']).any(|c| c == "..") && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// Everything wrong with a toolbox, in words a user can act on. Empty means it can be used.
pub fn validate(t: &Toolbox) -> Vec<String> {
    let mut out = vec![];
    if t.name.trim().is_empty() {
        out.push("Give the toolbox a name.".into());
    } else if t.name.chars().count() > 100 {
        out.push("Keep the name to 100 characters.".into());
    }
    if t.version != 1 {
        out.push(format!("Version {} is not supported; use 1.", t.version));
    }
    if t.guidance.len() > MAX_TEXT || t.planner.instructions.len() > MAX_TEXT || t.implementer.instructions.len() > MAX_TEXT {
        out.push(format!("Keep guidance and instructions under {MAX_TEXT} characters each."));
    }
    for file in &t.context.include_files {
        if !safe_relative(file) {
            out.push(format!("Included file \"{file}\" must be a path inside the project, without \"..\"."));
        }
    }
    if crate::setup::matcher(Path::new("."), &t.context.exclude_globs).is_err() {
        out.push("Exclude patterns must be valid single-line globs that do not start with \"!\".".into());
    }
    let e = &t.environment;
    for (what, list) in [("Setup", &e.setup), ("Test", &e.test), ("Teardown", &e.teardown)] {
        if list.len() > 20 {
            out.push(format!("{what}: use at most 20 commands."));
        }
        for command in list {
            if let Some((at, c)) = hidden(command) {
                out.push(format!("{what}: a command has a hidden character, U+{:04X} at position {at}, so it may not run as it reads. Delete that character.", u32::from(c)));
            } else if command.trim().is_empty() {
                out.push(format!("{what}: remove the empty command."));
            } else if command.contains(['\n', '\r', '\0']) || command.len() > 2000 {
                out.push(format!("{what}: each command must be one line of at most 2000 characters. Put longer scripts in a file."));
            } else if let Some(entry) = denied(command, &t.command_denylist) {
                out.push(format!("{what}: \"{command}\" is on the denylist (\"{entry}\")."));
            }
        }
    }
    if !(1..=3600).contains(&e.timeout_seconds) {
        out.push("The command timeout must be between 1 and 3600 seconds.".into());
    }
    if t.lanes.len() > MAX_LANES {
        out.push(format!("Use at most {MAX_LANES} review lanes."));
    }
    let mut seen = std::collections::HashSet::new();
    for lane in &t.lanes {
        if lane.id.is_empty() || lane.id.len() > 40 || !lane.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-') {
            out.push(format!("Lane id \"{}\" must use lower-case letters, digits, \"_\" or \"-\".", lane.id));
        }
        if !seen.insert(&lane.id) {
            out.push(format!("Two lanes are called \"{}\".", lane.id));
        }
        if lane.enabled && lane.prompt.trim().is_empty() {
            out.push(format!("Lane \"{}\" is on but has no prompt.", lane.id));
        }
        if lane.prompt.len() > MAX_TEXT {
            out.push(format!("Lane \"{}\": keep the prompt under {MAX_TEXT} characters.", lane.id));
        }
    }
    if e.test.is_empty() && !t.lanes.iter().any(|l| l.enabled) {
        out.push("Turn on at least one review lane or add a test command, or nothing would check the work.".into());
    }
    let l = &t.limits;
    if !(1..=20).contains(&l.max_iterations) {
        out.push("Maximum iterations must be between 1 and 20.".into());
    }
    if l.max_tokens.is_some_and(|n| n < 1000) {
        out.push("The token budget must be at least 1000, or empty for no limit.".into());
    }
    if l.max_minutes.is_some_and(|n| !(1..=1440).contains(&n)) {
        out.push("The time budget must be between 1 and 1440 minutes, or empty for no limit.".into());
    }
    out
}

/// The first character that draws nothing or reorders what is around it, with its place counted from
/// one: a command holding one can read as something else than what runs. Emoji and scripts that need
/// joiners keep theirs. The window marks the same ones (`lib/toolbox/visible.ts`); both are tested
/// against `lib/toolbox/hidden-cases.json`.
pub fn hidden(text: &str) -> Option<(usize, char)> {
    static EMOJI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{Extended_Pictographic}$").unwrap());
    static JOINING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[[\p{scx=Arabic}\p{scx=Syriac}\p{scx=Nko}\p{scx=Devanagari}\p{scx=Bengali}\p{scx=Gurmukhi}\p{scx=Gujarati}\p{scx=Oriya}\p{scx=Tamil}\p{scx=Telugu}\p{scx=Kannada}\p{scx=Malayalam}\p{scx=Sinhala}\p{scx=Myanmar}\p{scx=Khmer}]&&[\p{L}\p{M}]]$").unwrap()
    });
    let chars: Vec<char> = text.chars().collect();
    let is = |set: &Regex, c: Option<char>| c.is_some_and(|c| set.is_match(c.encode_utf8(&mut [0; 4])));
    let found = chars.iter().enumerate().find(|&(i, &c)| {
        let (before, after) = (i.checked_sub(1).map(|j| chars[j]), chars.get(i + 1).copied());
        match c {
            '\u{fe0f}' => !(is(&EMOJI, before) || before.is_some_and(|b| b.is_ascii_digit() || b == '#' || b == '*') && after == Some('\u{20e3}')),
            '\u{200c}' | '\u{200d}' => {
                let emoji = c == '\u{200d}' && is(&EMOJI, after) && (is(&EMOJI, before) || matches!(before, Some('\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}')));
                !(emoji || is(&JOINING, before) && is(&JOINING, after))
            }
            _ => matches!(c,
                '\0'..='\u{8}' | '\u{b}'..='\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}'..='\u{9f}'
                | '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}'
                | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{2800}'
                | '\u{3164}' | '\u{fe00}'..='\u{fe0e}' | '\u{feff}' | '\u{ffa0}' | '\u{fff9}'..='\u{fffb}'
                | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}'),
        }
    });
    found.map(|(i, &c)| (i + 1, c))
}

// ---- YAML ----

/// Walks a parsed document, noting keys nothing reads and values of the wrong kind.
#[derive(Default)]
struct Reader {
    warnings: Vec<String>,
    errors: Vec<String>,
}

impl Reader {
    fn section(&mut self, map: &mut Map<String, Value>, key: &str) -> Option<Map<String, Value>> {
        match map.remove(key) {
            None | Some(Value::Null) => None,
            Some(Value::Object(m)) => Some(m),
            Some(_) => {
                self.errors.push(format!("{key}: expected a section of keys."));
                None
            }
        }
    }

    fn done(&mut self, map: Map<String, Value>, at: &str) {
        for key in map.keys() {
            self.warnings.push(format!("Unknown key \"{at}{key}\" was ignored."));
        }
    }

    fn take<T>(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, want: &str, into: &mut T, read: impl FnOnce(Value) -> Option<T>) {
        match map.remove(key) {
            None | Some(Value::Null) => {}
            Some(v) => match read(v) {
                Some(v) => *into = v,
                None => self.errors.push(format!("{at}{key}: expected {want}.")),
            },
        }
    }

    fn text(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut String) {
        self.take(map, key, at, "text", into, |v| v.as_str().map(String::from));
    }

    fn optional_text(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut Option<String>) {
        self.take(map, key, at, "text", into, |v| v.as_str().map(|s| (!s.trim().is_empty()).then(|| s.to_string())));
    }

    fn flag(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut bool) {
        self.take(map, key, at, "true or false", into, |v| v.as_bool());
    }

    fn number(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut u64) {
        self.take(map, key, at, "a whole number", into, |v| v.as_u64());
    }

    /// A limit that may be switched off: absent keeps the default, `null` removes it.
    fn cap(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut Option<u64>) {
        match map.remove(key) {
            None => {}
            Some(Value::Null) => *into = None,
            Some(v) => match v.as_u64() {
                Some(n) => *into = Some(n),
                None => self.errors.push(format!("{at}{key}: expected a whole number, or nothing for no limit.")),
            },
        }
    }

    fn list(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut Vec<String>) {
        self.take(map, key, at, "a list of text", into, |v| v.as_array()?.iter().map(|i| i.as_str().map(String::from)).collect());
    }

    fn word<T: Copy>(&mut self, map: &mut Map<String, Value>, key: &str, at: &str, into: &mut T, words: &[(&str, T)]) {
        let want = format!("one of {}", words.iter().map(|w| w.0).collect::<Vec<_>>().join(", "));
        self.take(map, key, at, &want, into, |v| words.iter().find(|w| v.as_str() == Some(w.0)).map(|w| w.1));
    }

    fn agent(&mut self, map: &mut Map<String, Value>, at: &str) -> Option<AgentKind> {
        let mut agent = None;
        self.take(map, "agent", at, "claude or codex", &mut agent, |v| v.as_str().and_then(AgentKind::parse).filter(|k| k.provider().can.toolbox).map(Some));
        agent
    }

    fn effort(&mut self, map: &mut Map<String, Value>, at: &str, into: &mut Option<String>) {
        self.take(map, "effort", at, "low, medium, high, xhigh or max", into, |v| {
            v.as_str().filter(|e| crate::agent::models::valid_effort(e)).map(|e| Some(e.to_string()))
        });
    }

    fn stage(&mut self, root: &mut Map<String, Value>, key: &str, into: &mut Stage) {
        let Some(mut m) = self.section(root, key) else { return };
        let at = format!("{key}.");
        if let Some(agent) = self.agent(&mut m, &at) {
            into.agent = agent;
        }
        self.optional_text(&mut m, "model", &at, &mut into.model);
        // The spec's example names stand for "whatever the agent uses by default".
        if into.model.as_deref().is_some_and(|m| m == "default-reasoning" || m == "default-coder") {
            into.model = None;
        }
        self.effort(&mut m, &at, &mut into.effort);
        self.text(&mut m, "instructions", &at, &mut into.instructions);
        self.done(m, &at);
    }
}

const ACTIONS: [(&str, HandoffAction); 4] = [
    ("create_draft_pr", HandoffAction::DraftPr),
    ("commit_local", HandoffAction::CommitLocal),
    ("fix_remaining_low_nits", HandoffAction::FixRemaining),
    ("follow_up", HandoffAction::FollowUp),
];
const THRESHOLDS: [(&str, StopThreshold); 4] = [("none", StopThreshold::None), ("nit", StopThreshold::Nit), ("low", StopThreshold::Low), ("medium", StopThreshold::Medium)];
const SCOPES: [(&str, ReReview); 2] = [("targeted", ReReview::Targeted), ("full", ReReview::Full)];
const FAILURES: [(&str, OnFailure); 3] = [("pause", OnFailure::Pause), ("wip_branch", OnFailure::WipBranch), ("rollback", OnFailure::Rollback)];

fn word_of<T: PartialEq>(words: &[(&'static str, T)], value: &T) -> &'static str {
    words.iter().find(|w| w.1 == *value).map(|w| w.0).unwrap_or_default()
}

/// Reads the spec's snake_case format. Returns the toolbox (without an id) and what was ignored.
/// The result still has to pass [`validate`].
pub fn parse_yaml(text: &str) -> Result<(Toolbox, Vec<String>), String> {
    if text.len() > MAX_YAML_BYTES {
        return Err(format!("The file is larger than {} KB.", MAX_YAML_BYTES / 1024));
    }
    let doc: Value = serde_saphyr::from_str(text).map_err(|e| format!("This is not valid YAML: {e}"))?;
    let Value::Object(mut root) = doc else { return Err("This is not a toolbox: expected keys such as \"name\" and \"review_lanes\".".into()) };
    let mut r = Reader::default();
    let mut t = base("generic", "");
    (t.id, t.builtin) = (String::new(), false);

    r.text(&mut root, "name", "", &mut t.name);
    let mut version = 1u64;
    r.number(&mut root, "version", "", &mut version);
    t.version = u32::try_from(version).unwrap_or(u32::MAX);
    r.text(&mut root, "global_guidance", "", &mut t.guidance);
    if let Some(mut m) = r.section(&mut root, "context") {
        r.list(&mut m, "include_files", "context.", &mut t.context.include_files);
        r.list(&mut m, "exclude_globs", "context.", &mut t.context.exclude_globs);
        r.done(m, "context.");
    }
    r.stage(&mut root, "planner", &mut t.planner);
    r.stage(&mut root, "implementer", &mut t.implementer);
    r.flag(&mut root, "use_connected_apps", "", &mut t.use_connected_apps);
    if let Some(mut m) = r.section(&mut root, "environment") {
        let e = &mut t.environment;
        r.list(&mut m, "setup_commands", "environment.", &mut e.setup);
        r.list(&mut m, "test_commands", "environment.", &mut e.test);
        r.list(&mut m, "teardown_commands", "environment.", &mut e.teardown);
        r.number(&mut m, "timeout_seconds", "environment.", &mut e.timeout_seconds);
        r.flag(&mut m, "retry_failed_tests_once", "environment.", &mut e.retry_failed_once);
        r.done(m, "environment.");
    }
    match root.remove("review_lanes") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) => {
            t.lanes.clear();
            for (i, item) in items.into_iter().enumerate() {
                let at = format!("review_lanes[{i}].");
                let Value::Object(mut m) = item else {
                    r.errors.push(format!("review_lanes[{i}]: expected a lane with an id."));
                    continue;
                };
                let mut lane = Lane { id: String::new(), enabled: true, prompt: String::new(), agent: None, model: None, effort: None };
                r.text(&mut m, "id", &at, &mut lane.id);
                r.flag(&mut m, "enabled", &at, &mut lane.enabled);
                r.text(&mut m, "prompt", &at, &mut lane.prompt);
                if lane.prompt.is_empty() {
                    lane.prompt = default_prompt(&lane.id).unwrap_or_default().into();
                }
                lane.agent = r.agent(&mut m, &at);
                r.optional_text(&mut m, "model", &at, &mut lane.model);
                r.effort(&mut m, &at, &mut lane.effort);
                r.done(m, &at);
                t.lanes.push(lane);
            }
        }
        Some(_) => r.errors.push("review_lanes: expected a list of lanes.".into()),
    }
    if let Some(mut m) = r.section(&mut root, "loop") {
        let l = &mut t.limits;
        r.word(&mut m, "stop_threshold", "loop.", &mut l.stop_threshold, &THRESHOLDS);
        let mut iterations = u64::from(l.max_iterations);
        r.number(&mut m, "max_iterations", "loop.", &mut iterations);
        l.max_iterations = u32::try_from(iterations).unwrap_or(u32::MAX);
        r.word(&mut m, "re_review_scope", "loop.", &mut l.re_review, &SCOPES);
        r.cap(&mut m, "max_tokens_budget", "loop.", &mut l.max_tokens);
        let mut minutes = l.max_minutes.map(u64::from);
        r.cap(&mut m, "max_wall_time_minutes", "loop.", &mut minutes);
        l.max_minutes = minutes.map(|n| u32::try_from(n).unwrap_or(u32::MAX));
        r.done(m, "loop.");
    }
    if let Some(mut m) = r.section(&mut root, "escape_hatch") {
        r.word(&mut m, "on_failure", "escape_hatch.", &mut t.on_failure, &FAILURES);
        if m.remove("wip_branch_prefix").is_some() {
            r.warnings.push("\"escape_hatch.wip_branch_prefix\" was ignored: work-in-progress branches are always toolbox/wip-<run>.".into());
        }
        r.done(m, "escape_hatch.");
    }
    if let Some(mut m) = r.section(&mut root, "git") {
        for key in ["use_worktree", "on_dirty_tree"] {
            if m.remove(key).is_some() {
                r.warnings.push(format!("\"git.{key}\" was ignored: every run works in its own worktree and never touches your checkout."));
            }
        }
        r.done(m, "git.");
    }
    if let Some(mut m) = r.section(&mut root, "handoff") {
        match m.remove("actions") {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) => {
                t.handoff.actions.clear();
                for item in items {
                    let name = item.as_str().unwrap_or_default();
                    let name = if name == "custom_follow_up" { "follow_up" } else { name };
                    match ACTIONS.iter().find(|a| a.0 == name) {
                        Some(a) => t.handoff.actions.push(a.1),
                        None => r.errors.push(format!("handoff.actions: unknown action {item}.")),
                    }
                }
            }
            Some(_) => r.errors.push("handoff.actions: expected a list.".into()),
        }
        r.word(&mut m, "commit_format", "handoff.", &mut t.handoff.conventional_commits, &[("conventional", true), ("plain", false)]);
        r.done(m, "handoff.");
    }
    if let Some(mut m) = r.section(&mut root, "security") {
        r.list(&mut m, "command_denylist", "security.", &mut t.command_denylist);
        if m.remove("mask_env_secrets").is_some_and(|v| v == Value::Bool(false)) {
            r.warnings.push("\"security.mask_env_secrets: false\" was ignored: secrets are always masked.".into());
        }
        r.done(m, "security.");
    }
    r.done(root, "");
    if r.errors.is_empty() {
        Ok((t, r.warnings))
    } else {
        Err(r.errors.join("\n"))
    }
}

#[derive(Serialize)]
struct YamlStage<'a> {
    agent: AgentKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    effort: Option<&'a str>,
    instructions: &'a str,
}

#[derive(Serialize)]
struct YamlLane<'a> {
    id: &'a str,
    enabled: bool,
    prompt: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<AgentKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    effort: Option<&'a str>,
}

/// The same toolbox in the spec's format; [`parse_yaml`] reads it back unchanged.
pub fn to_yaml(t: &Toolbox) -> Result<String, String> {
    #[derive(Serialize)]
    struct Ctx<'a> {
        include_files: &'a [String],
        exclude_globs: &'a [String],
    }
    #[derive(Serialize)]
    struct Env<'a> {
        setup_commands: &'a [String],
        test_commands: &'a [String],
        teardown_commands: &'a [String],
        timeout_seconds: u64,
        retry_failed_tests_once: bool,
    }
    #[derive(Serialize)]
    struct Loop {
        stop_threshold: &'static str,
        max_iterations: u32,
        re_review_scope: &'static str,
        max_tokens_budget: Option<u64>,
        max_wall_time_minutes: Option<u32>,
    }
    #[derive(Serialize)]
    struct Escape {
        on_failure: &'static str,
    }
    #[derive(Serialize)]
    struct Hand {
        actions: Vec<&'static str>,
        commit_format: &'static str,
    }
    #[derive(Serialize)]
    struct Security<'a> {
        command_denylist: &'a [String],
    }
    #[derive(Serialize)]
    struct Doc<'a> {
        name: &'a str,
        version: u32,
        global_guidance: &'a str,
        context: Ctx<'a>,
        planner: YamlStage<'a>,
        implementer: YamlStage<'a>,
        use_connected_apps: bool,
        environment: Env<'a>,
        review_lanes: Vec<YamlLane<'a>>,
        #[serde(rename = "loop")]
        limits: Loop,
        escape_hatch: Escape,
        handoff: Hand,
        security: Security<'a>,
    }
    let stage = |s: &'_ Stage| (s.agent, s.model.clone(), s.effort.clone(), s.instructions.clone());
    let (planner, implementer) = (stage(&t.planner), stage(&t.implementer));
    let doc = Doc {
        name: &t.name,
        version: t.version,
        global_guidance: &t.guidance,
        context: Ctx { include_files: &t.context.include_files, exclude_globs: &t.context.exclude_globs },
        planner: YamlStage { agent: planner.0, model: planner.1.as_deref(), effort: planner.2.as_deref(), instructions: &planner.3 },
        implementer: YamlStage { agent: implementer.0, model: implementer.1.as_deref(), effort: implementer.2.as_deref(), instructions: &implementer.3 },
        use_connected_apps: t.use_connected_apps,
        environment: Env {
            setup_commands: &t.environment.setup,
            test_commands: &t.environment.test,
            teardown_commands: &t.environment.teardown,
            timeout_seconds: t.environment.timeout_seconds,
            retry_failed_tests_once: t.environment.retry_failed_once,
        },
        review_lanes: t.lanes.iter().map(|l| YamlLane { id: &l.id, enabled: l.enabled, prompt: &l.prompt, agent: l.agent, model: l.model.as_deref(), effort: l.effort.as_deref() }).collect(),
        limits: Loop {
            stop_threshold: word_of(&THRESHOLDS, &t.limits.stop_threshold),
            max_iterations: t.limits.max_iterations,
            re_review_scope: word_of(&SCOPES, &t.limits.re_review),
            max_tokens_budget: t.limits.max_tokens,
            max_wall_time_minutes: t.limits.max_minutes,
        },
        escape_hatch: Escape { on_failure: word_of(&FAILURES, &t.on_failure) },
        handoff: Hand {
            actions: t.handoff.actions.iter().map(|a| word_of(&ACTIONS, a)).collect(),
            commit_format: if t.handoff.conventional_commits { "conventional" } else { "plain" },
        },
        security: Security { command_denylist: &t.command_denylist },
    };
    serde_saphyr::to_string(&doc).map_err(|e| format!("Could not write YAML: {e}"))
}

// ---- reading from a project ----

/// Reads a text file of the project at `path` (inside `root`): a regular file, reached through no
/// link that leaves the project, and no larger than `cap`. `Ok(None)` when there is no such file.
pub fn read_capped(root: &Path, path: &Path, cap: usize) -> Result<Option<String>, String> {
    let shown = path.strip_prefix(root).unwrap_or(path).display().to_string();
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(None),
        Err(e) => return Err(format!("Could not read {shown}: {e}")),
    };
    if meta.file_type().is_symlink() {
        return Err(format!("{shown} is a link, so Orbit will not read it."));
    }
    if !meta.is_file() {
        return Err(format!("{shown} is not a file."));
    }
    let (real_root, real) = (dunce::canonicalize(root), dunce::canonicalize(path));
    let inside = matches!((&real_root, &real), (Ok(r), Ok(p)) if p.starts_with(r));
    if !inside {
        return Err(format!("{shown} leads outside the project, so Orbit will not read it."));
    }
    let mut bytes = vec![];
    std::fs::File::open(path)
        .and_then(|f| f.take(cap as u64 + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("Could not read {shown}: {e}"))?;
    if bytes.len() > cap {
        return Err(format!("{shown} is larger than {} KB.", cap / 1024));
    }
    String::from_utf8(bytes).map(Some).map_err(|_| format!("{shown} is not UTF-8 text."))
}

/// The project's own toolbox. `Ok(None)` when it has none; `Err` says why it cannot be used.
pub fn project_toolbox(repo: &Path) -> Result<Option<(Toolbox, Vec<String>)>, String> {
    let Some(text) = read_capped(repo, &repo.join(PROJECT_FILE), MAX_YAML_BYTES)? else { return Ok(None) };
    let (mut t, warnings) = parse_yaml(&text).map_err(|e| format!("{PROJECT_FILE}: {e}"))?;
    t.id = PROJECT_ID.into();
    if t.name.trim().is_empty() {
        t.name = "Project toolbox".into();
    }
    let problems = validate(&t);
    if !problems.is_empty() {
        return Err(format!("{PROJECT_FILE}: {}", problems.join(" ")));
    }
    Ok(Some((t, warnings)))
}

// ---- resolution ----

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Override,
    Project,
    Binding,
    Template,
}

/// The toolbox to use and where it came from. A `problem` means it must not be run.
pub struct Found {
    pub toolbox: Toolbox,
    pub source: Source,
    pub problem: Option<String>,
    /// What the project's file says that was not used.
    pub warnings: Vec<String>,
}

fn found(toolbox: Toolbox, source: Source, problem: Option<String>) -> Found {
    Found { toolbox, source, problem, warnings: vec![] }
}

/// Override, then the project's file, then the user's binding, then the template for the stack.
/// `saved` looks up one of the user's toolboxes. A problem means the toolbox returned must not be run.
pub fn resolve(repo: &Path, override_id: Option<&str>, bound_id: Option<&str>, saved: impl Fn(&str) -> Option<Toolbox>) -> Found {
    let fallback = || template(detect_stack(repo), Some(repo));
    let by_id = |id: &str| builtin(id, Some(repo)).or_else(|| saved(id));
    if let Some(id) = override_id.filter(|id| !id.is_empty() && *id != PROJECT_ID) {
        return match by_id(id) {
            Some(t) => found(t, Source::Override, None),
            None => found(fallback(), Source::Template, Some("That toolbox no longer exists. Choose another.".into())),
        };
    }
    match project_toolbox(repo) {
        Ok(Some((t, warnings))) => return Found { toolbox: t, source: Source::Project, problem: None, warnings },
        Ok(None) if override_id == Some(PROJECT_ID) => return found(fallback(), Source::Template, Some(format!("This project has no {PROJECT_FILE}."))),
        Ok(None) => {}
        // A broken project file is not silently replaced by something else.
        Err(problem) => return found(fallback(), Source::Project, Some(problem)),
    }
    if let Some(t) = bound_id.and_then(by_id) {
        return found(t, Source::Binding, None);
    }
    found(fallback(), Source::Template, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_with_a_hidden_character_is_refused() {
        for c in ['\u{202e}', '\u{200b}', '\u{2066}', '\u{e0041}', '\u{7}'] {
            let mut t = templates().remove(0);
            t.environment.test = vec![format!("make {c}test")];
            let problems = validate(&t);
            assert!(problems.iter().any(|p| p.contains("hidden character")), "{c:?}: {problems:?}");
        }
    }

    #[test]
    fn hidden_characters_are_the_ones_the_window_marks() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../../src/lib/toolbox/hidden-cases.json")).unwrap();
        for case in cases {
            let found = hidden(case["text"].as_str().unwrap()).map(|(at, c)| format!("U+{:04X}@{at}", u32::from(c)));
            assert_eq!(found.as_deref(), case["hidden"].as_str(), "{}", case["name"]);
        }
    }

    #[test]
    fn every_template_is_valid_and_the_default_lanes_are_four_of_eight() {
        for t in templates() {
            assert_eq!(validate(&t), Vec::<String>::new(), "{}", t.name);
            let on: Vec<&str> = t.lanes.iter().filter(|l| l.enabled).map(|l| l.id.as_str()).collect();
            assert_eq!(on, ["correctness", "security", "test_coverage", "codebase_standards"]);
            assert_eq!(t.lanes.len(), 8);
        }
    }

    #[test]
    fn yaml_round_trips_every_field() {
        let mut t = template(Stack::Dotnet, None);
        (t.id, t.builtin) = (String::new(), false);
        t.name = "Strict: \"quoted\" # not a comment".into();
        t.guidance = "Line one.\n\nLine two: [with] {brackets}\n".into();
        t.planner = Stage { agent: AgentKind::Codex, model: Some("gpt-x".into()), effort: Some("high".into()), instructions: "true".into() };
        t.environment.teardown = vec!["docker compose down".into()];
        t.environment.retry_failed_once = false;
        t.lanes[0].agent = Some(AgentKind::Codex);
        t.lanes[0].model = Some("m".into());
        t.limits = Limits { stop_threshold: StopThreshold::None, max_iterations: 3, re_review: ReReview::Full, max_tokens: None, max_minutes: None };
        t.on_failure = OnFailure::WipBranch;
        t.use_connected_apps = true;
        t.handoff = Handoff { actions: vec![HandoffAction::CommitLocal], conventional_commits: false };
        let text = to_yaml(&t).unwrap();
        let (back, warnings) = parse_yaml(&text).unwrap();
        assert_eq!(warnings, Vec::<String>::new(), "{text}");
        assert_eq!(back, t, "{text}");
        for key in ["global_guidance", "setup_commands", "retry_failed_tests_once", "review_lanes", "max_wall_time_minutes", "on_failure: wip_branch"] {
            assert!(text.contains(key), "{key} missing from {text}");
        }
    }

    #[test]
    fn a_toolbox_saved_before_connected_apps_loads_with_them_off() {
        let t = template(Stack::Rust, None);
        let saved = serde_json::to_value(&t).unwrap();
        assert!(saved.get("useConnectedApps").is_none(), "unchanged while off, so earlier command approvals still hold");
        assert_eq!(serde_json::from_value::<Toolbox>(saved).unwrap(), t);
    }

    const SPEC: &str = r#"
name: "dotnet-agent-toolbox"
version: 1
global_guidance: "Follow Clean Architecture."
context:
  include_files: ["AGENTS.md", "README.md"]
  exclude_globs: ["**/bin/**"]
planner: { model: "default-reasoning", instructions: "Sweep." }
implementer: { model: "default-coder", instructions: "Implement." }
environment:
  setup_commands: ["dotnet restore"]
  test_commands: ["dotnet test"]
  teardown_commands: []
  timeout_seconds: 300
  retry_failed_tests_once: true
review_lanes:
  - id: architecture
    enabled: true
  - id: security
    enabled: false
    prompt: "Audit."
    colour: red
loop: { stop_threshold: "low", max_iterations: 5, re_review_scope: "targeted", max_tokens_budget: 250000, max_wall_time_minutes: 30 }
escape_hatch: { on_failure: "pause", wip_branch_prefix: "toolbox/wip/" }
git: { use_worktree: false, on_dirty_tree: "prompt" }
handoff:
  actions: [create_draft_pr, commit_local, fix_remaining_low_nits]
  commit_format: "conventional"
security:
  command_denylist: ["git push --force", "rm -rf /"]
  mask_env_secrets: true
extra: 1
"#;

    #[test]
    fn the_specs_example_is_read_and_what_it_cannot_use_is_reported() {
        let (t, warnings) = parse_yaml(SPEC).unwrap();
        assert_eq!(validate(&t), Vec::<String>::new());
        assert_eq!((t.planner.model.clone(), t.limits.max_tokens, t.lanes.len()), (None, Some(250_000), 2));
        assert!(t.lanes[0].prompt.contains("boundaries"), "a known lane gets its built-in prompt");
        for part in ["review_lanes[1].colour", "\"extra\"", "git.use_worktree", "git.on_dirty_tree", "wip_branch_prefix"] {
            assert!(warnings.iter().any(|w| w.contains(part)), "{part}: {warnings:?}");
        }
        assert_eq!(warnings.len(), 5, "{warnings:?}");
    }

    #[test]
    fn options_for_one_run_change_only_what_they_name() {
        let base = templates().remove(0);
        let mut t = base.clone();
        let options: RunOptions = serde_json::from_value(serde_json::json!({
            "stopThreshold": "medium", "maxIterations": 1, "maxTokens": null, "maxMinutes": 10, "lanes": ["performance"],
            "extraCheck": " Check the wording. ", "planner": { "agent": "codex", "model": null }, "implementer": { "agent": "claude", "model": "haiku" },
            "test": ["make test"], "useConnectedApps": true,
        }))
        .unwrap();
        options.apply(&mut t);
        assert_eq!((t.limits.max_iterations, t.limits.max_tokens, t.limits.max_minutes), (1, None, Some(10)));
        let on: Vec<_> = t.lanes.iter().filter(|l| l.enabled).map(|l| (l.id.as_str(), l.prompt.starts_with("Check the wording."))).collect();
        assert_eq!(on, [("performance", false), ("your_check", true)]);
        assert_eq!((t.planner.agent, t.implementer.model.as_deref(), &t.environment.test[..]), (AgentKind::Codex, Some("haiku"), &["make test".to_string()][..]));
        assert!(t.use_connected_apps && !base.use_connected_apps);
        assert_eq!((&t.guidance, &t.implementer.instructions, &t.environment.setup, t.on_failure), (&base.guidance, &base.implementer.instructions, &base.environment.setup, base.on_failure));
        assert_eq!(validate(&t), Vec::<String>::new());
    }

    #[test]
    fn the_documented_example_is_valid_and_fully_used() {
        let (t, warnings) = parse_yaml(include_str!("../../../docs/toolbox-example.yaml")).unwrap();
        assert_eq!((warnings, validate(&t)), (vec![], vec![]));
        assert_eq!((t.lanes.len(), t.lanes.iter().filter(|l| l.enabled).count(), t.handoff.actions.len()), (9, 8, 4));
        assert!(t.lanes.iter().all(|l| !l.prompt.is_empty()));
    }

    #[test]
    fn bad_config_says_what_and_where() {
        for (yaml, want) in [
            ("name: [", "not valid YAML"),
            ("- a", "not a toolbox"),
            ("loop: 3", "loop: expected a section"),
            ("loop: { stop_threshold: high }", "loop.stop_threshold: expected one of none, nit, low, medium"),
            ("environment: { test_commands: npm test }", "environment.test_commands: expected a list of text"),
            ("planner: { agent: gemini }", "planner.agent: expected claude or codex"),
            ("handoff: { actions: [merge] }", "unknown action"),
        ] {
            let error = parse_yaml(yaml).unwrap_err();
            assert!(error.contains(want), "{yaml}: {error}");
        }
        assert!(parse_yaml(&"#".repeat(MAX_YAML_BYTES + 1)).unwrap_err().contains("larger"));
        let bomb = "a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]\ne: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d]\nf: &f [*e,*e,*e,*e,*e,*e,*e,*e,*e]\ng: &g [*f,*f,*f,*f,*f,*f,*f,*f,*f]\nh: &h [*g,*g,*g,*g,*g,*g,*g,*g,*g]\n";
        assert!(parse_yaml(bomb).is_err(), "alias expansion is bounded");

        let mut t = template(Stack::Generic, None);
        t.name = " ".into();
        t.environment.test = vec!["echo ok && git  push  --force".into(), "".into(), "a\nb".into()];
        t.environment.timeout_seconds = 0;
        t.lanes.push(Lane { id: "Bad Id".into(), enabled: true, prompt: "".into(), agent: None, model: None, effort: None });
        t.lanes.push(t.lanes[0].clone());
        t.limits.max_iterations = 0;
        t.context.include_files = vec!["../secrets".into()];
        let problems = validate(&t).join("\n");
        for want in ["name", "denylist", "empty command", "one line", "timeout", "Bad Id", "no prompt", "Two lanes", "iterations", "without \"..\""] {
            assert!(problems.contains(want), "{want}: {problems}");
        }
    }

    #[test]
    fn the_denylist_matches_whole_commands_only() {
        let list = strings(&["rm -rf /", "git push --force"]);
        for bad in ["rm -rf /", "cd x && RM  -rf /", "git push --force origin main", "sh -c 'rm -rf /'"] {
            assert!(denied(bad, &list).is_some(), "{bad}");
        }
        for fine in ["rm -rf /tmp/build", "git push --force-with-lease", "confirm -rf /"] {
            assert!(denied(fine, &list).is_none(), "{fine}");
        }
    }

    #[test]
    fn templates_follow_the_stack() {
        let tmp = tempfile::tempdir().unwrap();
        let at = |name: &str, files: &[(&str, &str)]| {
            let dir = tmp.path().join(name);
            for (file, body) in files {
                let path = dir.join(file);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, body).unwrap();
            }
            std::fs::create_dir_all(&dir).unwrap();
            dir
        };
        assert_eq!(detect_stack(&at("a", &[("src/App.csproj", "")])), Stack::Dotnet);
        assert_eq!(detect_stack(&at("b", &[("App.sln", "")])), Stack::Dotnet);
        assert_eq!(detect_stack(&at("c", &[("Cargo.toml", "")])), Stack::Rust);
        assert_eq!(detect_stack(&at("d", &[("pyproject.toml", "")])), Stack::Python);
        assert_eq!(detect_stack(&at("e", &[])), Stack::Generic);
        let js = at("f", &[("package.json", r#"{"scripts":{"test":"x","typecheck":"y"}}"#), ("bun.lock", ""), ("Cargo.toml", "")]);
        let t = template(detect_stack(&js), Some(&js));
        assert_eq!((t.id.as_str(), t.environment.setup, t.environment.test), ("builtin:typescript", strings(&["bun install"]), strings(&["bun run typecheck", "bun run test", "cargo test"])));
    }

    #[test]
    fn precedence_is_override_project_binding_template() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path();
        let mut mine = template(Stack::Generic, None);
        (mine.id, mine.builtin, mine.name) = ("u1".into(), false, "Mine".into());
        let saved = |id: &str| (id == "u1").then(|| mine.clone());
        let pick = |over: Option<&str>, bound: Option<&str>| {
            let found = resolve(repo, over, bound, saved);
            (found.toolbox.id, found.source, found.problem)
        };
        assert_eq!(pick(None, None), ("builtin:generic".into(), Source::Template, None));
        assert_eq!(pick(None, Some("u1")), ("u1".into(), Source::Binding, None));
        assert_eq!(pick(None, Some("gone")).1, Source::Template);
        std::fs::create_dir(repo.join(".toolbox")).unwrap();
        std::fs::write(repo.join(PROJECT_FILE), "name: Theirs\n").unwrap();
        assert_eq!(pick(None, Some("u1")), ("project".into(), Source::Project, None));
        assert_eq!(pick(Some("u1"), None), ("u1".into(), Source::Override, None));
        assert!(pick(Some("gone"), None).2.unwrap().contains("no longer exists"));
        std::fs::write(repo.join(PROJECT_FILE), "loop: { max_iterations: 99 }\n").unwrap();
        let (_, source, problem) = pick(None, Some("u1"));
        assert!(source == Source::Project && problem.unwrap().contains("Maximum iterations"));
    }

    #[test]
    fn the_project_file_is_capped() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join(".toolbox")).unwrap();
        std::fs::write(tmp.path().join(PROJECT_FILE), "#".repeat(MAX_YAML_BYTES + 1)).unwrap();
        assert!(project_toolbox(tmp.path()).unwrap_err().contains("larger than 64 KB"));
    }

    #[cfg(unix)]
    #[test]
    fn the_project_file_is_not_read_through_links() {
        let tmp = tempfile::tempdir().unwrap();
        let (repo, outside) = (tmp.path().join("repo"), tmp.path().join("outside"));
        std::fs::create_dir_all(repo.join(".toolbox")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("config.yaml"), "name: Secret\n").unwrap();
        std::os::unix::fs::symlink(outside.join("config.yaml"), repo.join(PROJECT_FILE)).unwrap();
        assert!(project_toolbox(&repo).unwrap_err().contains("link"));
        std::fs::remove_dir_all(repo.join(".toolbox")).unwrap();
        std::os::unix::fs::symlink(&outside, repo.join(".toolbox")).unwrap();
        assert!(project_toolbox(&repo).unwrap_err().contains("outside the project"));
    }

    #[test]
    fn the_hash_follows_everything_in_the_toolbox() {
        let mut t = template(Stack::Generic, None);
        t.environment.test = vec!["make test".into()];
        let first = commands_hash(&t);
        assert_eq!(commands_hash(&t.clone()), first);
        let changes: [fn(&mut Toolbox); 4] = [|t| t.guidance.push('x'), |t| t.implementer.instructions.push('x'), |t| t.lanes[1].enabled = false, |t| t.limits.max_iterations += 1];
        for change in changes {
            let mut other = t.clone();
            change(&mut other);
            assert_ne!(commands_hash(&other), first);
        }
        t.environment.setup = std::mem::take(&mut t.environment.test);
        assert_ne!(commands_hash(&t), first);
    }
}
