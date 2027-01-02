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
];

impl AgentKind {
    pub fn provider(self) -> &'static Provider {
        &PROVIDERS[self as usize]
    }

    /// The name used in the database, settings and the window.
    pub fn id(self) -> &'static str {
        self.provider().id
    }

    pub fn parse(s: &str) -> Option<Self> {
        PROVIDERS.iter().find(|p| p.id == s).map(|p| p.kind)
    }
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
}
