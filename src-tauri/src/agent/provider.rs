//! The agents Orbit can run, and what each of them is. One entry per agent: names, program, sign-in
//! commands, how it is driven and which of Orbit's features it takes part in. Code that needs to know
//! something about "the agent" asks its entry here instead of comparing kinds.

use super::AgentKind;
use serde::Serialize;

/// How sure Orbit can be that a limit holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Control {
    /// Held by a sandbox, a tool allowlist or Orbit itself.
    Enforced,
    /// The agent says it keeps to it, and Orbit has no proof. Never good enough for a read-only role.
    Promise,
    Unavailable,
}

/// How Orbit talks to the program.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Connection {
    /// `claude -p` with stream-json both ways (claude.rs).
    ClaudeStream,
    /// `codex app-server` (codex.rs).
    CodexAppServer,
    /// The Agent Client Protocol (acp.rs).
    Acp {
        /// What starts the program as an ACP agent.
        args: &'static [&'static str],
        /// Sign-in methods that need no person, best first: a saved sign-in, or a key when its variable is set.
        quiet_auth: &'static [(&'static str, Option<&'static str>)],
        /// The session mode in which it asks before it acts.
        ask_mode: Option<&'static str>,
    },
}

/// What Orbit can do with an agent. A feature the agent can't take part in is refused in the backend
/// and hidden or explained in the window.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// Read-only roles, reviews and plan-only messages.
    pub read_only: Control,
    /// Risky calls held for the user's answer.
    pub approvals: Control,
    /// How full the plan's usage windows are.
    pub plan_limits: Control,
    /// Loads skill packs itself. Otherwise a skill is expanded into the message.
    pub plugins: bool,
    /// Can be given folders outside its worktree.
    pub extra_folders: bool,
    /// Agent Toolbox stages and reviewers.
    pub toolbox: bool,
    /// Parts of a split task.
    pub split_tasks: bool,
    /// `local:<name>` models through Ollama.
    pub local_models: bool,
    /// Workspaces on an SSH host or in a container.
    pub remote: bool,
}

pub struct Provider {
    pub kind: AgentKind,
    /// Stored in the database and settings. Never change one.
    pub id: &'static str,
    /// Short name, for chips and menus.
    pub label: &'static str,
    /// The product's full name.
    pub name: &'static str,
    /// Whose program it is, for "this isn't the right one" messages.
    pub owner: &'static str,
    /// The program's name on PATH.
    pub bin: &'static str,
    /// Its official npm package, as path parts. Empty when there is none.
    pub package: &'static [&'static str],
    /// Recognises the program's `--version` output.
    pub version_ok: fn(&str) -> bool,
    /// Extra check on where it was found, for a program whose name others use too.
    pub path_ok: fn(&std::path::Path) -> bool,
    /// Where its installer puts it, below the user's folder.
    pub folders: &'static [&'static str],
    /// Where to read how to install it.
    pub install_url: &'static str,
    /// Environment variables that make it bill a key instead of the plan it is signed in to.
    pub key_vars: &'static [&'static str],
    /// Offered until the user turns it off. False for one the user has to turn on.
    pub on_by_default: bool,
    /// Something the user should know before using it, shown in Settings.
    pub caution: Option<&'static str>,
    /// How to install it, after "`x` is not installed or not on PATH".
    pub install: &'static str,
    /// Arguments of the program's own sign-in, and the same as one line to run by hand.
    pub login_args: &'static str,
    pub login_command: &'static str,
    pub connection: Connection,
    pub can: Capabilities,
}

static PROVIDERS: [Provider; AgentKind::ALL.len()] = [
    Provider {
        kind: AgentKind::Claude,
        id: "claude",
        label: "Claude",
        name: "Claude Code",
        owner: "Anthropic's Claude Code",
        bin: "claude",
        package: &["@anthropic-ai", "claude-code"],
        version_ok: super::process::claude_version_ok,
        path_ok: |_| true,
        folders: &[],
        install_url: "https://claude.com/claude-code",
        key_vars: &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
        on_by_default: true,
        caution: None,
        install: "install Claude Code from claude.com/claude-code",
        login_args: "auth login",
        login_command: "claude auth login",
        connection: Connection::ClaudeStream,
        can: Capabilities {
            read_only: Control::Enforced,
            approvals: Control::Enforced,
            plan_limits: Control::Enforced,
            plugins: true,
            extra_folders: true,
            toolbox: true,
            split_tasks: true,
            local_models: true,
            remote: true,
        },
    },
    Provider {
        kind: AgentKind::Codex,
        id: "codex",
        label: "Codex",
        name: "Codex",
        owner: "OpenAI's Codex",
        bin: "codex",
        package: &["@openai", "codex"],
        version_ok: super::process::codex_version_ok,
        path_ok: |_| true,
        folders: &[],
        install_url: "https://developers.openai.com/codex/cli",
        key_vars: &["OPENAI_API_KEY", "CODEX_API_KEY"],
        on_by_default: true,
        caution: None,
        install: "install the Codex CLI (npm i -g @openai/codex)",
        login_args: "login",
        login_command: "codex login",
        connection: Connection::CodexAppServer,
        can: Capabilities {
            read_only: Control::Enforced,
            approvals: Control::Enforced,
            plan_limits: Control::Enforced,
            plugins: false,
            extra_folders: false,
            toolbox: true,
            split_tasks: true,
            local_models: true,
            remote: true,
        },
    },
    Provider {
        kind: AgentKind::Antigravity,
        id: "antigravity",
        label: "Antigravity",
        name: "Antigravity",
        owner: "Google's Antigravity",
        bin: "agy",
        package: &[],
        version_ok: plain_version,
        path_ok: |_| true,
        folders: &["AppData/Local/agy/bin"],
        install_url: "https://antigravity.google/docs/cli/install",
        key_vars: &["GEMINI_API_KEY"],
        on_by_default: true,
        caution: None,
        install: "install the Antigravity CLI from antigravity.google/docs/cli/install",
        login_args: "login",
        login_command: "agy login",
        connection: Connection::Acp { args: &["acp"], quiet_auth: &[], ask_mode: Some("default") },
        can: ACP,
    },
    Provider {
        kind: AgentKind::Grok,
        id: "grok",
        label: "Grok",
        name: "Grok Build",
        owner: "SpaceXSI's Grok Build",
        bin: "grok",
        package: &[],
        version_ok: plain_version,
        path_ok: grok_path,
        folders: &[".grok/bin"],
        install_url: "https://docs.grok.com/build/overview",
        key_vars: &["XAI_API_KEY"],
        on_by_default: false,
        caution: Some("SpaceXSI's terms bar using Grok to build products that compete with SpaceXSI. Check that your work is allowed before you turn it on."),
        install: "install Grok Build from docs.grok.com/build/overview",
        login_args: "login",
        login_command: "grok login",
        connection: Connection::Acp {
            args: &["agent", "stdio"],
            quiet_auth: &[("cached_token", None), ("xai.api_key", Some("XAI_API_KEY"))],
            ask_mode: None,
        },
        can: ACP,
    },
];

/// What any agent can do over ACP alone. It decides itself what to ask about, and nothing holds it to
/// reading, so Orbit offers it no read-only role. Toolbox, splitting and remote need more than chat.
const ACP: Capabilities = Capabilities {
    read_only: Control::Unavailable,
    approvals: Control::Promise,
    plan_limits: Control::Unavailable,
    plugins: false,
    extra_folders: false,
    toolbox: false,
    split_tasks: false,
    local_models: false,
    remote: false,
};

/// A program that prints its version and little else, such as `1.5.18`.
fn plain_version(out: &str) -> bool {
    out.lines().map(str::trim).find(|l| !l.is_empty()).is_some_and(|l| crate::maintenance::parse_version(l).is_some())
}

/// Other command line tools are called `grok` too, so only the folders of its own installer count.
fn grok_path(path: &std::path::Path) -> bool {
    let Some(dir) = path.parent() else { return false };
    dir.ends_with(".grok/bin") || std::env::var_os("GROK_HOME").is_some_and(|home| !home.is_empty() && dir == std::path::Path::new(&home).join("bin"))
}

impl AgentKind {
    pub fn provider(self) -> &'static Provider {
        &PROVIDERS[self as usize]
    }

    /// The name used in the database, settings and the window.
    pub fn id(self) -> &'static str {
        self.provider().id
    }

    /// Whether it can take a role that must not change anything.
    pub fn can_be_read_only(self) -> bool {
        self.provider().can.read_only == Control::Enforced
    }

    pub fn parse(s: &str) -> Option<Self> {
        PROVIDERS.iter().find(|p| p.id == s).map(|p| p.kind)
    }
}

/// Why a read-only role or a plan-only message can't go to this agent.
pub fn not_read_only(kind: AgentKind) -> String {
    format!("Orbit can't hold {} to read-only, so it doesn't run read-only roles or Plan first with it. Choose another agent.", kind.provider().name)
}

/// The agent whose program is called `bin`.
pub fn by_bin(bin: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|p| p.bin == bin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_kind_has_its_own_entry_under_the_name_it_is_saved_by() {
        for kind in AgentKind::ALL {
            let p = kind.provider();
            assert_eq!(p.kind, kind, "entries are in the order of AgentKind::ALL");
            assert_eq!(AgentKind::parse(p.id), Some(kind));
            assert_eq!(serde_json::to_value(kind).unwrap(), p.id, "the saved and the serialized name are the same");
            assert_eq!(by_bin(p.bin).unwrap().kind, kind);
            assert_eq!(p.login_command, format!("{} {}", p.bin, p.login_args));
        }
        assert_eq!(AgentKind::parse("nope"), None);
    }

    #[test]
    fn an_agent_orbit_cannot_hold_back_is_never_offered_for_reading_only() {
        for kind in AgentKind::ALL {
            if matches!(kind.provider().connection, Connection::Acp { .. }) {
                assert!(!kind.can_be_read_only() && kind.provider().can.approvals != Control::Enforced, "{kind:?}");
            }
        }
    }

    #[test]
    fn another_program_called_grok_is_not_taken_for_grok_build() {
        assert!(grok_path(std::path::Path::new("/home/me/.grok/bin/grok")));
        assert!(!grok_path(std::path::Path::new("/home/me/AppData/Roaming/npm/grok.cmd")));
        assert!(!AgentKind::Grok.provider().on_by_default);
    }

    #[test]
    fn a_bare_version_is_recognised_and_other_output_is_not() {
        for ok in ["1.5.18", "1.5.18\n", "\nagy 1.5.18 (abc)"] {
            assert!(plain_version(ok), "{ok}");
        }
        for no in ["", "command not found", "usage: agy [options]"] {
            assert!(!plain_version(no), "{no}");
        }
    }
}
