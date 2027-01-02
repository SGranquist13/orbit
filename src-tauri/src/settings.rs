//! Typed app settings, persisted as one JSON blob under the `settings` table key `app_settings`.
//! The pre-existing standalone keys (`branch_prefix`, `disabled_packs`, `pinned_skills`) keep working:
//! packs and pins are still read from their own keys, and a legacy `branch_prefix` seeds the blob
//! the first time the blob has no prefix of its own.

use crate::agent::AgentKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const KEY: &str = "app_settings";
pub const LEGACY_BRANCH_PREFIX_KEY: &str = "branch_prefix";

pub const PERMISSION_MODES: &[&str] = &["bypassPermissions", "acceptEdits"];
pub const SANDBOXES: &[&str] = &["danger-full-access", "workspace-write"];
pub const MERGE_METHODS: &[&str] = &["squash", "merge", "rebase"];
pub const SUGGESTION_MODELS: &[&str] = &["haiku", "sonnet"];
pub const CHECKS_MODES: &[&str] = &["off", "warn", "block"];
pub const SYNC_MODES: &[&str] = &["off", "suggest", "auto"];
pub const MEMORY_SUGGEST_MODES: &[&str] = &["off", "suggest", "auto"];
pub const COMMIT_MESSAGES: &[&str] = &["prompt", "model"];
pub const LOCAL_PROVIDERS: &[&str] = &["ollama", "openai"];
pub const DEFAULT_OLLAMA_URL: &str = "http://localhost:11434";
pub const DEFAULT_OPENAI_URL: &str = "http://localhost:1234";
pub const SIMPLIFY_MODELS: &[&str] = &["haiku", "sonnet", "opus"];

/// What the user chose for one agent, by its id. Claude and Codex keep their older fields of their own
/// for everything but `enabled`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentPrefs {
    /// None = the agent's own default (provider.rs).
    pub enabled: Option<bool>,
    pub model: String,
    /// "" = the model's own default.
    pub effort: String,
    pub extra_models: Vec<String>,
    /// "" = as Claude and Codex have it; `full` | `limited` for this agent alone.
    pub access: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub agent_prefs: std::collections::BTreeMap<String, AgentPrefs>,
    pub allow_automation_full_access: bool,
    pub access_pending: bool,
    pub weekly_digest: bool,
    pub weekly_digest_day: u8,
    pub weekly_digest_time: String,
    pub mcp_server: bool,
    pub mcp_server_port: u16,
    pub model_postmortem: String,
    pub model_digest: String,
    pub voice_model: String,
    pub voice_device: String,
    pub voice_auto_send: bool,
    pub voice_silence_ms: u32,
    pub voice_read_aloud: String,
    pub voice_tts_voice: String,
    pub voice_tts_engine: String,
    pub voice_kokoro_voice: String,
    pub voice_barge_in: bool,
    pub voice_min_speech_ms: u32,
    pub voice_tts_rate: f64,
    pub model_voice_tidy: String,
    pub editor_font_size: u32,
    pub editor_tab_size: u32,
    #[serde(default)]
    pub keybindings: std::collections::BTreeMap<String, Vec<String>>,
    pub editor_word_wrap: bool,
    pub editor_autosave: String,
    pub editor_follow_agent: bool,
    pub editor_live_typing: String,
    pub terminal_shell: String,
    /// Detected editor id or custom argv with an optional {path}; None selects the first detected.
    pub editor_command: Option<String>,
    // general
    pub branch_prefix: String,
    pub default_agent: String,
    pub default_model_claude: String,
    pub default_model_codex: String,
    /// "" = the model's own default.
    pub default_effort_claude: String,
    pub default_effort_codex: String,
    /// Profile id pre-selected in New workspace; empty = no role (opt-in).
    pub default_profile: String,
    pub notifications: bool,
    pub notify_only_unfocused: bool,
    // agents
    pub claude_permission_mode: String,
    pub codex_sandbox: String,
    /// `off` keeps today's unattended behaviour; `rules` pauses risky actions for your answer (approvals.rs).
    pub approvals_mode: String,
    pub approval_rules: Vec<crate::approvals::Rule>,
    /// Minutes before an unanswered approval is denied; 0 = wait until you answer.
    pub approval_timeout_minutes: u32,
    pub extra_models_claude: Vec<String>,
    pub extra_models_codex: Vec<String>,
    // github
    pub review_on_ship: String,
    pub review_model: String,
    pub review_max_findings: u32,
    pub merge_method: String,
    pub delete_branch_on_merge: bool,
    /// off | suggest | auto: what to do when reviewers leave new comments on the workspace's PR.
    pub auto_address_comments: String,
    // updates (updates.rs)
    /// Ask GitHub for a newer signed release at startup and daily. Builds without a key ignore it.
    pub update_checks: bool,
    // inbox
    pub ai_suggestions: bool,
    /// Claude model behind every task set to "default" (kept under its old key for the stored blob).
    pub suggestion_model: String,
    // live preview
    pub preview_reload_on_turn: bool,
    pub preview_screenshots: String,
    pub preview_settle_ms: u32,
    // git handling (trunk.rs)
    /// Commit the worktree after each agent turn as a `wip:` save point.
    pub save_commits: bool,
    /// Squash Orbit's unpushed `wip:` commits before Ship.
    pub squash_wip: bool,
    /// How a save point is worded: prompt (from the user's message) | model (written from the diff by `Task::CommitMessage`).
    pub commit_messages: String,
    /// off | warn (inbox only, Ship proceeds) | block (Ship refused, "Ship anyway" in the inbox).
    pub checks_mode: String,
    pub turn_checks: String,
    pub turn_check_retries: u8,
    /// Per-run limit for a check (and for the dependency install before it); the process tree is killed after.
    pub check_timeout_minutes: u32,
    pub setup_timeout_minutes: u32,
    /// Install JS dependencies in a worktree that has a package.json but no node_modules before checking.
    pub install_before_checks: bool,
    /// off | suggest (record how far behind, inbox only) | auto (rebase idle, clean workspaces).
    pub sync_mode: String,
    pub sync_interval_minutes: u32,
    /// Inbox "stale" thresholds; 0 disables that test.
    pub stale_days: u32,
    pub stale_behind: u32,
    pub archive_on_merge: bool,
    pub delete_local_branch: bool,
    // local models (llm.rs). Task values: "default" | "off" | "local:<model>".
    pub local_provider: String,
    /// Empty = the provider's default URL.
    pub local_url: String,
    pub local_api_key: String,
    /// Server origin the saved key was entered for. Set by `patched` only; never sent out.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub local_api_key_origin: String,
    pub local_timeout_secs: u64,
    /// The model "Use local for all utility tasks" assigns.
    pub local_default_model: String,
    pub model_suggestions: String,
    pub model_workspace_name: String,
    pub model_improve_prompt: String,
    pub model_commit_message: String,
    pub model_routine_summary: String,
    pub model_pr_description: String,
    #[serde(alias = "modelTeammateReport")]
    pub model_turn_report: String,
    pub model_orchestrate_plan: String,
    pub orchestrator_agents: String,
    pub orchestrator_limit_share: u8,
    pub orchestrator_claude_model: String,
    pub orchestrator_codex_model: String,
    pub orchestrator_part_turns: u32,
    pub orchestrator_cross_review: bool,
    pub orchestrator_review_rounds: u32,
    pub orchestrator_review_claude_model: String,
    pub orchestrator_review_codex_model: String,
    pub orchestrator_fallback: bool,
    pub handoff_brief: bool,
    pub handoff_suggest_at: u8,
    pub model_handoff_brief: String,
    pub memory_enabled: bool,
    pub memory_suggest: String,
    pub model_memory_suggest: String,
    pub model_goal_judge: String,
    pub model_stack_plan: String,
    pub model_release_notes: String,
    pub stack_suggest_lines: u32,
    pub model_pair_review: String,
    pub pair_default: bool,
    pub pair_max_per_turn: u32,
    pub pair_workspaces: std::collections::HashMap<String, bool>,
    pub test_globs: Vec<String>,
    pub goal_default_turns: u32,
    pub goal_default_minutes: u32,
    /// Experimental: offer "Local: <model>" in the New Workspace model picker.
    pub local_agents: bool,
    // simplify (simplify.rs)
    /// Model for the read-only find pass (always run through Claude): haiku | sonnet | opus.
    pub simplify_model: String,
    pub simplify_max_candidates: u32,
    /// Show "Apply all low-risk" in the Simplify panel.
    pub simplify_low_risk_button: bool,
    // mobile bridge
    pub remote_enabled: bool,
    pub remote_port: u16,
    pub remote_push: bool,
    // integrations (linear.rs, slack.rs); the tokens themselves never live in this blob
    /// Team key (ENG) the Linear issue list is filtered to; empty = every team.
    pub linear_default_team: String,
    /// Linear team key or project name (lowercase) -> Orbit repo id or name.
    pub linear_repo_map: std::collections::BTreeMap<String, String>,
    /// Comment on the Linear issue when the workspace's PR opens.
    pub linear_report_back: bool,
    /// Move the Linear issue to the team's completed state when the PR merges.
    pub linear_auto_complete: bool,
    pub slack_enabled: bool,
    /// Channel ids Slack may start work from; `dm` allows direct messages.
    pub slack_channels: Vec<String>,
    /// Slack user ids allowed to give orders; empty = anyone in an allowed channel.
    pub slack_users: Vec<String>,
    // routines
    pub routine_concurrency: u32,
    /// Tasks waiting for you at which Orbit stops starting work by itself (tasks.rs); 0 = no limit.
    pub attention_limit: u32,
    // backlog (backlog.rs)
    /// Start the top backlog item by itself when the fleet is idle.
    pub backlog_auto_start: bool,
    /// Minutes without a message from you before the backlog may start something (5-240).
    pub backlog_idle_minutes: u32,
    /// Backlog workspaces running at once (1-4).
    pub backlog_concurrency: u32,
    pub review_diff_layout: String,
    pub review_context_lines: u32,
    pub review_wrap_lines: bool,
    pub review_queue_sources: Vec<String>,
    pub review_mark_viewed_on_next: bool,
    pub review_hide_whitespace: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            allow_automation_full_access: false,
            access_pending: false,
            weekly_digest: false,
            weekly_digest_day: 1,
            weekly_digest_time: "09:00".into(),
            mcp_server: false,
            mcp_server_port: 4399,
            model_postmortem: "default".into(),
            model_digest: "off".into(),
            voice_model: "base.en".into(),
            voice_device: String::new(),
            voice_auto_send: false,
            voice_silence_ms: 1500,
            voice_read_aloud: "handsfree".into(),
            voice_tts_voice: String::new(),
            voice_tts_engine: "kokoro".into(),
            voice_kokoro_voice: "af_heart".into(),
            voice_barge_in: true,
            voice_min_speech_ms: 400,
            voice_tts_rate: 1.0,
            model_voice_tidy: "off".into(),
            editor_font_size: 13,
            editor_tab_size: 2,
            keybindings: Default::default(),
            editor_word_wrap: false,
            editor_autosave: "off".into(),
            editor_follow_agent: true,
            editor_live_typing: "stream".into(),
            terminal_shell: String::new(),
            editor_command: None,
            branch_prefix: default_branch_prefix(),
            default_agent: "claude".into(),
            agent_prefs: Default::default(),
            default_model_claude: String::new(),
            default_model_codex: String::new(),
            default_effort_claude: String::new(),
            default_effort_codex: String::new(),
            default_profile: String::new(),
            notifications: true,
            notify_only_unfocused: true,
            claude_permission_mode: "bypassPermissions".into(),
            codex_sandbox: "danger-full-access".into(),
            approvals_mode: "off".into(),
            approval_rules: crate::approvals::default_rules(),
            approval_timeout_minutes: 0,
            extra_models_claude: vec![],
            extra_models_codex: vec![],
            review_on_ship: "off".into(),
            review_model: "sonnet".into(),
            review_max_findings: 8,
            merge_method: "squash".into(),
            delete_branch_on_merge: false,
            auto_address_comments: "suggest".into(),
            update_checks: false,
            ai_suggestions: true,
            suggestion_model: "haiku".into(),
            preview_reload_on_turn: true,
            preview_screenshots: "changed".into(),
            preview_settle_ms: 1500,
            save_commits: true,
            squash_wip: true,
            commit_messages: "prompt".into(),
            checks_mode: "block".into(),
            turn_checks: "off".into(),
            turn_check_retries: 2,
            check_timeout_minutes: 10,
            setup_timeout_minutes: 10,
            install_before_checks: true,
            sync_mode: "auto".into(),
            sync_interval_minutes: 10,
            stale_days: 3,
            stale_behind: 20,
            archive_on_merge: true,
            delete_local_branch: true,
            local_provider: "ollama".into(),
            local_url: String::new(),
            local_api_key: String::new(),
            local_api_key_origin: String::new(),
            local_timeout_secs: 60,
            local_default_model: String::new(),
            model_suggestions: "default".into(),
            // Names were never model-generated before, so this stays off until the user opts in.
            model_workspace_name: "off".into(),
            model_improve_prompt: "default".into(),
            model_commit_message: "default".into(),
            model_routine_summary: "default".into(),
            model_pr_description: "default".into(),
            model_turn_report: "default".into(),
            model_orchestrate_plan: "default".into(),
            orchestrator_agents: "both".into(),
            orchestrator_limit_share: 85,
            orchestrator_claude_model: "sonnet".into(),
            orchestrator_codex_model: "gpt-6.1-sol".into(),
            orchestrator_part_turns: 8,
            orchestrator_cross_review: true,
            orchestrator_review_rounds: 1,
            orchestrator_review_claude_model: "sonnet".into(),
            orchestrator_review_codex_model: "gpt-6.1-terra".into(),
            orchestrator_fallback: true,
            handoff_brief: true,
            handoff_suggest_at: 80,
            model_handoff_brief: "default".into(),
            memory_enabled: true,
            memory_suggest: "suggest".into(),
            model_memory_suggest: "default".into(),
            model_goal_judge: "default".into(),
            model_stack_plan: "default".into(),
            model_release_notes: "off".into(),
            stack_suggest_lines: 400,
            model_pair_review: "default".into(),
            pair_default: false,
            pair_max_per_turn: 4,
            pair_workspaces: Default::default(),
            test_globs: ["**/*test*", "**/*spec*", "**/tests/**", "**/__tests__/**", "**/test/**"].map(String::from).to_vec(),
            goal_default_turns: 20,
            goal_default_minutes: 120,
            local_agents: false,
            simplify_model: "sonnet".into(),
            simplify_max_candidates: 12,
            simplify_low_risk_button: true,
            remote_enabled: false,
            remote_port: crate::remote::server::DEFAULT_PORT,
            remote_push: true,
            linear_default_team: String::new(),
            linear_repo_map: Default::default(),
            linear_report_back: true,
            linear_auto_complete: false,
            slack_enabled: false,
            slack_channels: vec![],
            slack_users: vec![],
            routine_concurrency: 2,
            attention_limit: 5,
            backlog_auto_start: false,
            backlog_idle_minutes: 20,
            backlog_concurrency: 1,
            review_diff_layout: "unified".into(),
            review_context_lines: 3,
            review_wrap_lines: false,
            review_queue_sources: vec!["requested".into(), "mine".into()],
            review_mark_viewed_on_next: false,
            review_hide_whitespace: false,
        }
    }
}

/// `<username>/`, or empty when the OS user name is unusable.
pub fn default_branch_prefix() -> String {
    let user = std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default();
    let user = crate::git::slugify(&user);
    if user == "task" { String::new() } else { format!("{user}/") }
}

/// Keeps a prefix a valid ref fragment: path-ish characters only, ending in `/` unless empty.
pub fn normalize_prefix(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_') { c } else { '-' })
        .collect();
    let cleaned = cleaned.trim_matches(|c| c == '/' || c == '-').to_string();
    let cleaned = cleaned.split('/').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("/");
    if cleaned.is_empty() { String::new() } else { format!("{cleaned}/") }
}

/// Trims whitespace and trailing slashes, drops a trailing `/v1` (callers add their own path),
/// and uses `default` when nothing is left.
pub fn normalize_url(raw: &str, default: &str) -> String {
    let mut u = raw.trim().trim_end_matches('/').to_string();
    if let Some(stripped) = u.strip_suffix("/v1") {
        u = stripped.trim_end_matches('/').to_string();
    }
    if u.is_empty() {
        default.to_string()
    } else if !u.contains("://") {
        format!("http://{u}")
    } else {
        u
    }
}

fn normalize_models(list: &[String]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for m in list {
        let m = m.trim().to_string();
        if !m.is_empty() && !m.contains(char::is_whitespace) && !out.contains(&m) {
            out.push(m);
        }
    }
    out
}

fn check(field: &str, value: &str, allowed: &[&str]) -> Result<(), String> {
    if allowed.contains(&value) {
        Ok(())
    } else {
        Err(format!("invalid {field} \"{value}\" (expected one of: {})", allowed.join(", ")))
    }
}

/// A per-task model value: "default", "off" or "local:<model>".
fn check_task_model(field: &str, value: &str, allow_off: bool) -> Result<(), String> {
    let ok = value == "default"
        || (allow_off && value == "off")
        || value.strip_prefix("local:").is_some_and(|m| !m.trim().is_empty() && m.trim() == m);
    if ok {
        Ok(())
    } else {
        Err(format!("invalid {field} \"{value}\" (expected default{}, or local:<model>)", if allow_off { ", off" } else { "" }))
    }
}

/// Mirrored in `src/lib/ipc.ts` (`LOCAL_KEY_SERVER_CHANGED`); the UI matches on it.
pub const KEY_SERVER_CHANGED: &str = "Re-enter or remove the saved API key before changing the server.";

/// The only shape of `Settings` that may leave the backend: saved keys are write-only.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    #[serde(flatten)]
    settings: Settings,
    /// Derived; never stored.
    local_api_key_set: bool,
}

impl Settings {
    /// Call this for every `Settings` sent to the webview or anywhere else outside the backend.
    pub fn public(&self) -> PublicSettings {
        let mut settings = self.clone();
        let local_api_key_set = !std::mem::take(&mut settings.local_api_key).is_empty();
        settings.local_api_key_origin.clear();
        PublicSettings { settings, local_api_key_set }
    }

    /// The provider's URL without a trailing slash (or `/v1`), falling back to its default.
    /// Scheme, host and port the OpenAI-compatible key would go to. Under Ollama the URL field
    /// belongs to Ollama and no key is sent, so that is the provider default.
    fn key_origin(&self) -> String {
        let url = if self.local_provider == "openai" { self.local_base_url() } else { DEFAULT_OPENAI_URL.into() };
        match reqwest::Url::parse(&url).map(|u| u.origin()) {
            Ok(origin) if origin.is_tuple() => origin.ascii_serialization(),
            _ => url,
        }
    }

    pub fn local_base_url(&self) -> String {
        let default = if self.local_provider == "openai" { DEFAULT_OPENAI_URL } else { DEFAULT_OLLAMA_URL };
        normalize_url(&self.local_url, default)
    }

    /// The Ollama server's URL: the configured one when Ollama is the selected provider, else the default.
    pub fn ollama_url(&self) -> String {
        if self.local_provider == "ollama" { self.local_base_url() } else { DEFAULT_OLLAMA_URL.to_string() }
    }

    /// Rejects unknown enum values and tidies free-form fields.
    pub fn validated(mut self) -> Result<Self, String> {
        if !["off", "changed", "always"].contains(&self.preview_screenshots.as_str()) { return Err("invalid previewScreenshots".into()); }
        if self.preview_settle_ms > 30000 { return Err("invalid previewSettleMs (expected 0-30000)".into()); }
        crate::voice::models::lookup(&self.voice_model)?;
        check("voiceReadAloud", &self.voice_read_aloud, &["off", "handsfree", "always"])?;
        check_task_model("modelVoiceTidy", &self.model_voice_tidy, true)?;
        check("voiceTtsEngine", &self.voice_tts_engine, &["kokoro", "system"])?;
        check("voiceKokoroVoice", &self.voice_kokoro_voice, crate::voice::models::KOKORO_VOICES)?;
        if !(100..=2000).contains(&self.voice_min_speech_ms) {
            return Err("invalid voiceMinSpeechMs (expected 100-2000)".into());
        }
        if !(500..=5000).contains(&self.voice_silence_ms) {
            return Err("invalid voiceSilenceMs (expected 500-5000)".into());
        }
        if !(0.5..=2.0).contains(&self.voice_tts_rate) {
            return Err("invalid voiceTtsRate (expected 0.5-2.0)".into());
        }
        if self.keybindings.len() > 500 || self.keybindings.values().flatten().any(|key| key.chars().count() > 64) {
            return Err("keybindings exceeds size limit".into());
        }
        check("claudePermissionMode", &self.claude_permission_mode, PERMISSION_MODES)?;
        check("codexSandbox", &self.codex_sandbox, SANDBOXES)?;
        check("approvalsMode", &self.approvals_mode, &["off", "rules"])?;
        if self.approval_timeout_minutes > 1440 {
            return Err(format!("invalid approvalTimeoutMinutes {} (expected 0-1440)", self.approval_timeout_minutes));
        }
        self.approval_rules = crate::approvals::normalize_rules(std::mem::take(&mut self.approval_rules))?;
        check("mergeMethod", &self.merge_method, MERGE_METHODS)?;
        check("autoAddressComments", &self.auto_address_comments, &["off", "suggest", "auto"])?;
        check("suggestionModel", &self.suggestion_model, SUGGESTION_MODELS)?;
        check("defaultAgent", &self.default_agent, &AgentKind::ALL.map(AgentKind::id))?;
        for prefs in self.agent_prefs.values_mut() {
            check("agentPrefs.access", &prefs.access, &["", "full", "limited"])?;
            prefs.model = prefs.model.trim().to_string();
            prefs.extra_models = normalize_models(&prefs.extra_models);
            if !crate::agent::models::valid_effort(&prefs.effort) { prefs.effort.clear(); }
        }
        check("turnChecks", &self.turn_checks, &["off", "report", "fix"])?;
        if self.turn_check_retries > 5 { return Err("invalid turnCheckRetries (expected 0-5)".into()); }
        check("checksMode", &self.checks_mode, CHECKS_MODES)?;
        check("syncMode", &self.sync_mode, SYNC_MODES)?;
        check("commitMessages", &self.commit_messages, COMMIT_MESSAGES)?;
        if !(1..=1440).contains(&self.sync_interval_minutes) {
            return Err(format!("invalid syncIntervalMinutes {} (expected 1-1440)", self.sync_interval_minutes));
        }
        check("localProvider", &self.local_provider, LOCAL_PROVIDERS)?;
        // Suggestions, workspace names and voice tidy are optional; required tasks fall back to Claude.
        check_task_model("modelSuggestions", &self.model_suggestions, true)?;
        check_task_model("modelWorkspaceName", &self.model_workspace_name, true)?;
        check_task_model("modelImprovePrompt", &self.model_improve_prompt, true)?;
        check_task_model("modelCommitMessage", &self.model_commit_message, false)?;
        check_task_model("modelRoutineSummary", &self.model_routine_summary, false)?;
        check_task_model("modelPrDescription", &self.model_pr_description, false)?;
        check_task_model("modelTurnReport", &self.model_turn_report, false)?;
        check_task_model("modelOrchestratePlan", &self.model_orchestrate_plan, false)?;
        check("orchestratorAgents", &self.orchestrator_agents, &["both", "claude", "codex"])?;
        if !(1..=100).contains(&self.orchestrator_limit_share) || !(1..=100).contains(&self.orchestrator_part_turns) {
            return Err("Invalid orchestrator limit share or part turns (expected 1-100)".into());
        }
        if self.orchestrator_review_rounds > 3 { return Err("Invalid orchestrator review rounds (expected 0-3)".into()); }
        if self.orchestrator_review_claude_model.trim().is_empty() || self.orchestrator_review_codex_model.trim().is_empty() { return Err("Orchestrator review models must not be empty".into()); }
        if self.orchestrator_claude_model.trim().is_empty() || self.orchestrator_codex_model.trim().is_empty() {
            return Err("Orchestrator models must not be empty".into());
        }
        check_task_model("modelHandoffBrief", &self.model_handoff_brief, false)?;
        if self.handoff_suggest_at > 100 { return Err("invalid handoffSuggestAt (expected 0-100)".into()); }
        if self.pair_max_per_turn > 20 { return Err("invalid pairMaxPerTurn (expected 0-20)".into()); }
        if self.model_pair_review != "haiku" { check_task_model("modelPairReview", &self.model_pair_review, true)?; }
        check_task_model("modelGoalJudge", &self.model_goal_judge, true)?;
        check_task_model("modelStackPlan", &self.model_stack_plan, false)?;
        check_task_model("modelPostmortem", &self.model_postmortem, true)?;
        check_task_model("modelDigest", &self.model_digest, true)?;
        if self.mcp_server_port == 0 || self.weekly_digest_day > 6 || chrono::NaiveTime::parse_from_str(&self.weekly_digest_time, "%H:%M").is_err() { return Err("Invalid MCP port or weekly digest schedule".into()); }
        check_task_model("modelReleaseNotes", &self.model_release_notes, true)?;
        if !(1..=100_000).contains(&self.stack_suggest_lines) {
            return Err(format!("invalid stackSuggestLines {} (expected 1-100000)", self.stack_suggest_lines));
        }
        crate::setup::matcher(std::path::Path::new("."), &self.test_globs).map_err(|e| format!("Invalid test globs: {e}"))?;
        if self.goal_default_turns == 0 || self.goal_default_minutes == 0 { return Err("Goal defaults must be positive".into()); }
        if self.model_memory_suggest != "haiku" { check_task_model("modelMemorySuggest", &self.model_memory_suggest, true)?; }
        check("memorySuggest", &self.memory_suggest, MEMORY_SUGGEST_MODES)?;
        if !(1..=600).contains(&self.local_timeout_secs) {
            return Err(format!("invalid localTimeoutSecs {} (expected 1-600)", self.local_timeout_secs));
        }
        check("reviewDiffLayout", &self.review_diff_layout, &["unified", "split"])?;
        if self.review_context_lines > 50 {
            return Err("invalid reviewContextLines (expected 0-50)".into());
        }
        let mut sources = Vec::new();
        for source in &self.review_queue_sources {
            check("reviewQueueSources", source, &["requested", "mine", "involves"])?;
            if !sources.contains(source) { sources.push(source.clone()); }
        }
        self.review_queue_sources = sources;
        check("reviewOnShip", &self.review_on_ship, &["off", "draft", "post"])?;
        check("reviewModel", &self.review_model, SIMPLIFY_MODELS)?;
        if !(1..=30).contains(&self.review_max_findings) {
            return Err("invalid reviewMaxFindings (expected 1-30)".into());
        }
        check("simplifyModel", &self.simplify_model, SIMPLIFY_MODELS)?;
        if !(1..=30).contains(&self.simplify_max_candidates) {
            return Err(format!("invalid simplifyMaxCandidates {} (expected 1-30)", self.simplify_max_candidates));
        }
        if !(1..=240).contains(&self.setup_timeout_minutes) {
            return Err(format!("invalid setupTimeoutMinutes {} (expected 1-240)", self.setup_timeout_minutes));
        }
        if !(1..=240).contains(&self.check_timeout_minutes) {
            return Err(format!("invalid checkTimeoutMinutes {} (expected 1-240)", self.check_timeout_minutes));
        }
        if self.remote_port < 1024 {
            return Err(format!("invalid remotePort {} (expected 1024-65535)", self.remote_port));
        }
        if !(1..=8).contains(&self.routine_concurrency) {
            return Err(format!("invalid routineConcurrency {} (expected 1-8)", self.routine_concurrency));
        }
        if self.attention_limit > 50 {
            return Err(format!("invalid attentionLimit {} (expected 0-50)", self.attention_limit));
        }
        if !(5..=240).contains(&self.backlog_idle_minutes) {
            return Err(format!("invalid backlogIdleMinutes {} (expected 5-240)", self.backlog_idle_minutes));
        }
        if !(1..=4).contains(&self.backlog_concurrency) {
            return Err(format!("invalid backlogConcurrency {} (expected 1-4)", self.backlog_concurrency));
        }
        self.linear_default_team = self.linear_default_team.trim().to_ascii_uppercase();
        self.linear_repo_map = std::mem::take(&mut self.linear_repo_map)
            .into_iter()
            .map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string()))
            .filter(|(k, v)| !k.is_empty() && !v.is_empty())
            .collect();
        for list in [&mut self.slack_channels, &mut self.slack_users] {
            let mut seen = std::collections::BTreeSet::new();
            *list = list.iter().map(|x| x.trim().to_string()).filter(|x| !x.is_empty() && seen.insert(x.clone())).collect();
        }
        check("editorAutosave", &self.editor_autosave, &["off", "delay", "focus"])?;
        check("editorLiveTyping", &self.editor_live_typing, &["stream", "instant"])?;
        self.editor_font_size = self.editor_font_size.clamp(9, 28);
        self.editor_tab_size = self.editor_tab_size.clamp(1, 8);
        self.branch_prefix = normalize_prefix(&self.branch_prefix);
        self.extra_models_claude = normalize_models(&self.extra_models_claude);
        self.extra_models_codex = normalize_models(&self.extra_models_codex);
        self.default_model_claude = self.default_model_claude.trim().to_string();
        self.default_model_codex = self.default_model_codex.trim().to_string();
        for effort in [&mut self.default_effort_claude, &mut self.default_effort_codex] {
            if !crate::agent::models::valid_effort(effort) {
                effort.clear();
            }
        }
        self.local_url = self.local_url.trim().to_string();
        self.local_api_key = self.local_api_key.trim().to_string();
        self.local_default_model = self.local_default_model.trim().to_string();
        Ok(self)
    }

    /// Reads the blob. A value this version can't accept falls back to its default without
    /// resetting the others. Saved agent access that can't be read becomes the careful choice,
    /// never full access. `legacy_prefix` is the old standalone `branch_prefix` key, used only if
    /// the blob doesn't carry a prefix itself.
    pub fn load(blob: Option<&str>, legacy_prefix: Option<&str>) -> Self {
        let value: Value = blob.map_or(Value::Null, |b| serde_json::from_str(b).unwrap_or(Value::Null));
        let mut s = serde_json::from_value::<Settings>(value.clone())
            .ok()
            .and_then(|s| s.validated().ok())
            .unwrap_or_else(|| Self::salvage(blob.is_some(), &value));
        if value.get("branchPrefix").is_none() {
            if let Some(p) = legacy_prefix {
                s.branch_prefix = normalize_prefix(p);
            }
        }
        s
    }

    fn salvage(saved: bool, value: &Value) -> Self {
        let mut s = Settings::default();
        let Some(map) = value.as_object() else {
            if saved {
                s.careful_access();
            }
            return s;
        };
        let mut lost_access = false;
        for (key, v) in map {
            let Ok(mut base) = serde_json::to_value(&s) else { break };
            base[key.as_str()] = v.clone();
            match serde_json::from_value::<Settings>(base).ok().and_then(|n| n.validated().ok()) {
                Some(next) => s = next,
                None => lost_access |= matches!(key.as_str(), "claudePermissionMode" | "codexSandbox" | "approvalsMode" | "approvalRules" | "agentPrefs"),
            }
        }
        if lost_access {
            s.careful_access();
        }
        s
    }

    /// The model a new chat with `agent` gets when none was chosen. None leaves it to the agent.
    pub fn default_model(&self, agent: &str) -> Option<String> {
        let model = match AgentKind::parse(agent)? {
            AgentKind::Claude => &self.default_model_claude,
            AgentKind::Codex => &self.default_model_codex,
            _ => &self.agent_prefs.get(agent)?.model,
        };
        Some(model.clone()).filter(|m| !m.is_empty())
    }

    /// "" = the model's own default.
    pub fn default_effort(&self, agent: AgentKind) -> &str {
        match agent {
            AgentKind::Claude => &self.default_effort_claude,
            AgentKind::Codex => &self.default_effort_codex,
            _ => self.agent_prefs.get(agent.id()).map_or("", |p| &p.effort),
        }
    }

    /// Turned off, an agent starts nothing; its chats stay.
    pub fn agent_enabled(&self, agent: AgentKind) -> bool {
        self.agent_prefs.get(agent.id()).and_then(|p| p.enabled).unwrap_or(agent.provider().on_by_default)
    }

    /// Whether an agent without access settings of its own may do anything. By default only if both
    /// Claude and Codex may, so a limit set for either is never widened by adding another agent.
    pub fn full_access(&self, agent: AgentKind) -> bool {
        match self.agent_prefs.get(agent.id()).map_or("", |p| &p.access) {
            "full" => true,
            "limited" => false,
            _ => self.claude_permission_mode == "bypassPermissions" && self.codex_sandbox == "danger-full-access",
        }
    }

    /// Limited access for every agent, whatever was chosen for one of them.
    pub fn limit_access(&mut self) {
        self.claude_permission_mode = "acceptEdits".into();
        self.codex_sandbox = "workspace-write".into();
        for prefs in self.agent_prefs.values_mut() {
            prefs.access = "limited".into();
        }
    }

    fn careful_access(&mut self) {
        self.limit_access();
        self.approvals_mode = "rules".into();
        self.allow_automation_full_access = false;
    }

    /// Shallow-merges `patch` (camelCase keys) over the current values and validates the result.
    pub fn patched(&self, patch: &Value) -> Result<Self, String> {
        let Some(patch) = patch.as_object() else { return Err("settings patch must be an object".into()) };
        if self.access_pending && patch.get("accessPending") == Some(&Value::Bool(false)) {
            let field = |name: &str| patch.get(name).and_then(Value::as_str);
            if !matches!((field("claudePermissionMode"), field("codexSandbox"), field("approvalsMode")),
                (Some("acceptEdits"), Some("workspace-write"), Some("rules" | "off")) |
                (Some("bypassPermissions"), Some("danger-full-access"), Some("off"))) {
                return Err("Choose an agent access mode".into());
            }
        }
        let mut base = serde_json::to_value(self).map_err(|e| e.to_string())?;
        let map = base.as_object_mut().ok_or("settings did not serialize to an object")?;
        // A whole outbound object sent back carries `localApiKeySet` and a blank key: keep the key.
        // Clearing it is a patch with `localApiKey: ""` and no marker.
        let echoed = patch.contains_key("localApiKeySet");
        for (k, v) in patch {
            if k == "localApiKeyOrigin" || (echoed && k == "localApiKey" && v.as_str() == Some("")) {
                continue;
            }
            map.insert(k.clone(), v.clone());
        }
        let mut next = serde_json::from_value::<Settings>(base).map_err(|e| format!("invalid settings: {e}"))?.validated()?;
        let supplied = patch.get("localApiKey").is_some_and(|v| !(echoed && v.as_str() == Some("")));
        next.local_api_key_origin = if next.local_api_key.is_empty() {
            String::new()
        } else if supplied {
            next.key_origin()
        } else {
            // Keys saved before the origin was recorded belong to the server configured now.
            let bound = if self.local_api_key_origin.is_empty() { self.key_origin() } else { self.local_api_key_origin.clone() };
            if next.local_provider == "openai" && next.key_origin() != bound {
                return Err(KEY_SERVER_CHANGED.into());
            }
            bound
        };
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_local_key_does_not_follow_a_changed_server() {
        let patch = |s: &Settings, p: Value| s.patched(&p);
        let saved = patch(&Settings::default(), json!({ "localProvider": "openai", "localUrl": "http://box:8080", "localApiKey": "settings-secret-value" })).unwrap();
        assert!(serde_json::to_value(saved.public()).unwrap().get("localApiKeyOrigin").is_none());
        for url in ["http://evil:8080", "https://box:8080", "http://box:8081", "", "http://box:8080@evil"] {
            assert_eq!(patch(&saved, json!({ "localUrl": url })).unwrap_err(), KEY_SERVER_CHANGED, "{url}");
        }
        // A blank key echoed with a whole object is not a new entry, and the origin can't be patched.
        let mut echoed = serde_json::to_value(saved.public()).unwrap();
        echoed["localUrl"] = json!("http://evil:8080");
        echoed["localApiKeyOrigin"] = json!("http://evil:8080");
        assert!(patch(&saved, echoed).is_err());
        for url in ["http://box:8080/other/path", "box:8080/v1", "HTTP://BOX:8080/"] {
            assert!(patch(&saved, json!({ "localUrl": url })).is_ok(), "{url}");
        }
        // Re-entered or removed in the same change.
        assert!(patch(&saved, json!({ "localUrl": "http://new:1", "localApiKey": "next" })).is_ok());
        assert!(patch(&saved, json!({ "localUrl": "http://new:1", "localApiKey": "" })).is_ok());
        // A detour through Ollama does not move the binding.
        let ollama = patch(&saved, json!({ "localProvider": "ollama", "localUrl": "http://evil:8080" })).unwrap();
        assert!(patch(&ollama, json!({ "localProvider": "openai" })).is_err());
        assert!(patch(&ollama, json!({ "localProvider": "openai", "localUrl": "http://box:8080" })).is_ok());
        // Saved before origins were recorded; the empty URL is the provider default.
        let old = Settings { local_provider: "openai".into(), local_api_key: "k".into(), ..Default::default() };
        assert!(patch(&old, json!({ "localUrl": "http://localhost:1234/v1" })).is_ok());
        assert!(patch(&old, json!({ "localUrl": "http://evil" })).is_err());
    }

    #[test]
    fn the_local_api_key_is_write_only() {
        let saved = Settings::default().patched(&json!({ "localApiKey": "settings-secret-value" })).unwrap();
        let out = serde_json::to_value(saved.public()).unwrap();
        assert!(!out.to_string().contains("settings-secret-value"), "secret serialised");
        assert_eq!(out["localApiKey"], "");
        assert_eq!(out["localApiKeySet"], true);
        assert_eq!(serde_json::to_value(Settings::default().public()).unwrap()["localApiKeySet"], false);
        // Unmentioned, echoed back and replaced.
        let kept = saved.patched(&json!({ "notifications": false })).unwrap();
        assert_eq!(kept.local_api_key, "settings-secret-value");
        assert_eq!(saved.patched(&out).unwrap().local_api_key, "settings-secret-value");
        assert_eq!(saved.patched(&json!({ "localApiKey": "next" })).unwrap().local_api_key, "next");
        let cleared = saved.patched(&json!({ "localApiKey": "" })).unwrap();
        assert_eq!(cleared.local_api_key, "");
        // The derived flag is never stored.
        assert!(!serde_json::to_string(&saved.patched(&out).unwrap()).unwrap().contains("localApiKeySet"));
    }
    use serde_json::json;

    #[test]
    fn turn_check_settings_are_opt_in_and_bounded() {
        let d = Settings::default();
        assert_eq!((d.turn_checks.as_str(), d.turn_check_retries), ("off", 2));
        for mode in ["off", "report", "fix"] {
            for retries in [0, 5] { assert!(d.patched(&json!({"turnChecks": mode, "turnCheckRetries": retries})).is_ok()); }
        }
        assert!(d.patched(&json!({"turnChecks": "auto"})).is_err());
        assert!(d.patched(&json!({"turnCheckRetries": 6})).is_err());
        assert!(d.patched(&json!({"turnCheckRetries": -1})).is_err());
    }

    #[test]
    fn handoff_defaults_and_validation() {
        let s = Settings::load(None, None);
        assert!(s.handoff_brief);
        assert_eq!(s.handoff_suggest_at, 80);
        assert_eq!(s.model_handoff_brief, "default");
        assert!(s.patched(&json!({"handoffSuggestAt": 101})).is_err());
        assert!(s.patched(&json!({"modelHandoffBrief": "off"})).is_err());
        assert_eq!(s.patched(&json!({"handoffSuggestAt": 0, "handoffBrief": false})).unwrap().handoff_suggest_at, 0);
    }

    #[test]
    fn voice_settings_patch() {
        let d = Settings::default();
        assert_eq!(d.voice_model, "base.en");
        assert_eq!(d.model_voice_tidy, "off");
        assert_eq!(d.voice_silence_ms, 1500);
        assert_eq!(d.voice_tts_engine, "kokoro");
        assert_eq!(d.voice_kokoro_voice, "af_heart");
        assert!(d.voice_barge_in);
        assert_eq!(d.voice_min_speech_ms, 400);
        assert!(!d.voice_auto_send);
        assert_eq!(d.voice_read_aloud, "handsfree");
        assert_eq!(d.voice_tts_rate, 1.0);
        let s = d
            .patched(&json!({"voiceModel":"tiny.en", "voiceDevice":"Mic", "voiceAutoSend":true,
            "voiceSilenceMs":500, "voiceReadAloud":"always", "voiceTtsVoice":"Voice",
            "voiceTtsEngine":"system", "voiceKokoroVoice":"bm_george", "voiceBargeIn":false,
            "voiceMinSpeechMs":100, "voiceTtsRate":2.0, "modelVoiceTidy":"local:small"}))
            .unwrap();
        assert_eq!(s.voice_tts_engine, "system");
        assert_eq!(s.voice_kokoro_voice, "bm_george");
        assert!(!s.voice_barge_in);
        assert_eq!(s.voice_min_speech_ms, 100);
        assert_eq!(s.voice_device, "Mic");
        assert_eq!(s.voice_tts_voice, "Voice");
        assert!(s.voice_auto_send);
        for patch in [
            json!({"voiceModel":"kokoro"}),
            json!({"voiceTtsEngine":"bad"}),
            json!({"voiceKokoroVoice":"zz"}),
            json!({"voiceMinSpeechMs":99}),
            json!({"voiceMinSpeechMs":2001}),
            json!({"voiceModel":"bad"}),
            json!({"voiceSilenceMs":499}),
            json!({"voiceSilenceMs":5001}),
            json!({"voiceReadAloud":"bad"}),
            json!({"voiceTtsRate":0.49}),
            json!({"voiceTtsRate":2.01}),
            json!({"modelVoiceTidy":"local:"}),
        ] {
            assert!(d.patched(&patch).is_err(), "{patch}");
        }
        assert!(d
            .patched(&json!({"voiceMinSpeechMs":2000,"voiceSilenceMs":5000,"voiceTtsRate":0.5,"modelVoiceTidy":"default"}))
            .is_ok());
    }

    #[test]
    fn defaults_match_previous_hardcoded_behaviour() {
        let s = Settings::default();
        assert_eq!(s.claude_permission_mode, "bypassPermissions");
        assert_eq!(s.codex_sandbox, "danger-full-access");
        assert_eq!(s.merge_method, "squash");
        assert!(s.notifications && s.notify_only_unfocused && s.ai_suggestions && !s.delete_branch_on_merge);
        assert_eq!(s.suggestion_model, "haiku");
        assert_eq!(s.default_agent, "claude");
        assert_eq!(s.review_diff_layout, "unified");
        assert_eq!(s.review_context_lines, 3);
        assert!(!s.review_wrap_lines && !s.review_mark_viewed_on_next && !s.review_hide_whitespace);
        assert_eq!(s.review_queue_sources, ["requested", "mine"]);
        // An empty blob deserializes to the same defaults.
        assert_eq!(Settings::load(Some("{}"), None), s);
        assert_eq!(Settings::load(None, None), s);
        // Something was saved but can't be read: don't guess full access.
        let unreadable = Settings::load(Some("garbage"), None);
        assert_eq!((unreadable.claude_permission_mode.as_str(), unreadable.codex_sandbox.as_str(), unreadable.approvals_mode.as_str()), ("acceptEdits", "workspace-write", "rules"));
    }

    #[test]
    fn patch_merges_and_keeps_other_fields() {
        let s = Settings::default().patched(&json!({ "mergeMethod": "rebase", "notifications": false })).unwrap();
        assert_eq!(s.merge_method, "rebase");
        assert!(!s.notifications);
        assert_eq!(s.codex_sandbox, "danger-full-access");
        let s = s.patched(&json!({ "extraModelsClaude": [" opus-x ", "opus-x", "", "a b"] })).unwrap();
        assert_eq!(s.extra_models_claude, ["opus-x"]);
        assert_eq!(s.merge_method, "rebase");
    }

    #[test]
    fn validation_rejects_bad_enums_and_types() {
        let d = Settings::default();
        assert!(d.patched(&json!({ "claudePermissionMode": "yolo" })).is_err());
        assert!(d.patched(&json!({ "codexSandbox": "read-only" })).is_err());
        assert!(d.patched(&json!({ "mergeMethod": "fast-forward" })).is_err());
        assert!(d.patched(&json!({ "suggestionModel": "opus" })).is_err());
        assert!(d.patched(&json!({ "defaultAgent": "gemini" })).is_err());
        assert!(d.patched(&json!({ "notifications": "yes" })).is_err());
        assert!(d.patched(&json!("nope")).is_err());
        assert!(d.patched(&json!({ "remotePort": 80 })).is_err());
        assert!(d.patched(&json!({ "remotePort": 70000 })).is_err());
        assert_eq!(d.patched(&json!({ "remotePort": 50000, "remoteEnabled": true })).unwrap().remote_port, 50000);
        assert!(!d.remote_enabled && d.remote_push && d.remote_port == 47821);
        // Unknown keys are ignored rather than stored.
        assert!(d.patched(&json!({ "bogus": 1 })).is_ok());
    }

    #[test]
    fn git_settings_defaults_and_validation() {
        let d = Settings::default();
        assert!(d.save_commits && d.squash_wip && d.archive_on_merge && d.delete_local_branch);
        assert_eq!((d.checks_mode.as_str(), d.sync_mode.as_str()), ("block", "auto"));
        assert_eq!((d.sync_interval_minutes, d.stale_days, d.stale_behind), (10, 3, 20));
        let s = d.patched(&json!({ "checksMode": "warn", "syncMode": "suggest", "staleDays": 0 })).unwrap();
        assert_eq!((s.checks_mode.as_str(), s.sync_mode.as_str(), s.stale_days), ("warn", "suggest", 0));
        assert!(d.patched(&json!({ "checksMode": "maybe" })).is_err());
        assert!(d.patched(&json!({ "syncMode": "always" })).is_err());
        assert_eq!(d.commit_messages, "prompt");
        assert_eq!(d.patched(&json!({ "commitMessages": "model" })).unwrap().commit_messages, "model");
        assert!(d.patched(&json!({ "commitMessages": "ai" })).is_err());
        assert!(d.patched(&json!({ "syncIntervalMinutes": 0 })).is_err());
        assert_eq!((d.check_timeout_minutes, d.install_before_checks), (10, true));
        assert!(d.patched(&json!({ "checkTimeoutMinutes": 0 })).is_err());
        assert_eq!(d.patched(&json!({ "checkTimeoutMinutes": 30, "installBeforeChecks": false })).unwrap().check_timeout_minutes, 30);
        assert!(d.patched(&json!({ "staleBehind": -1 })).is_err());
    }

    #[test]
    fn local_model_settings_validate() {
        let d = Settings::default();
        assert_eq!((d.model_workspace_name.as_str(), d.model_suggestions.as_str()), ("off", "default"));
        let s = d.patched(&json!({ "modelCommitMessage": "local:llama3.2:3b", "modelSuggestions": "off" })).unwrap();
        assert_eq!(s.model_commit_message, "local:llama3.2:3b");
        // Required tasks can't be switched off; garbage and empty model names are rejected.
        assert!(d.patched(&json!({ "modelCommitMessage": "off" })).is_err());
        assert!(d.patched(&json!({ "modelRoutineSummary": "local:" })).is_err());
        assert!(d.patched(&json!({ "modelPrDescription": "haiku" })).is_err());
        assert_eq!(d.patched(&json!({ "modelTurnReport": "local:llama3.2:3b" })).unwrap().model_turn_report, "local:llama3.2:3b");
        assert!(d.patched(&json!({ "modelTurnReport": "haiku" })).is_err());
        assert!(d.patched(&json!({ "localProvider": "vllm" })).is_err());
        assert!(d.patched(&json!({ "localTimeoutSecs": 0 })).is_err());
    }

    #[test]
    fn stack_settings_defaults_and_validation() {
        let d = Settings::load(None, None);
        assert_eq!((d.model_stack_plan.as_str(), d.stack_suggest_lines), ("default", 400));
        assert_eq!(d.patched(&json!({ "stackSuggestLines": 800, "modelStackPlan": "local:llama3.2:3b" })).unwrap().stack_suggest_lines, 800);
        assert!(d.patched(&json!({ "stackSuggestLines": 0 })).is_err());
        assert!(d.patched(&json!({ "modelStackPlan": "off" })).is_err());
        assert_eq!(d.model_release_notes, "off");
        assert_eq!(d.patched(&json!({ "modelReleaseNotes": "default" })).unwrap().model_release_notes, "default");
    }

    #[test]
    fn memory_settings_defaults_and_validation() {
        let d = Settings::load(None, None);
        assert!(d.memory_enabled);
        assert_eq!(d.memory_suggest, "suggest");
        assert_eq!(d.model_memory_suggest, "default");
        assert_eq!(d.patched(&json!({"modelMemorySuggest":"haiku"})).unwrap().model_memory_suggest, "haiku");
        let s = d.patched(&json!({"memoryEnabled":false,"memorySuggest":"auto","modelMemorySuggest":"off"})).unwrap();
        assert!(!s.memory_enabled);
        assert_eq!(s.memory_suggest, "auto");
        assert!(d.patched(&json!({"memorySuggest":"invalid"})).is_err());
        assert!(d.patched(&json!({"modelMemorySuggest":"local:"})).is_err());
    }

    #[test]
    fn local_url_is_normalized() {
        assert_eq!(normalize_url("", DEFAULT_OLLAMA_URL), "http://localhost:11434");
        assert_eq!(normalize_url(" http://box:1234/v1/ ", DEFAULT_OPENAI_URL), "http://box:1234");
        assert_eq!(normalize_url("box:8080", DEFAULT_OPENAI_URL), "http://box:8080");
        let s = Settings { local_provider: "openai".into(), ..Default::default() };
        assert_eq!(s.local_base_url(), "http://localhost:1234");
    }

    #[test]
    fn review_settings_defaults_and_validation() {
        let d = Settings::load(Some("{}"), None);
        for patch in [json!({"reviewDiffLayout":"bad"}), json!({"reviewContextLines":51}), json!({"reviewQueueSources":["bad"]})] {
            assert!(d.patched(&patch).is_err());
        }
        let s = d.patched(&json!({"reviewDiffLayout":"split", "reviewContextLines":0, "reviewQueueSources":["mine","mine","involves"]})).unwrap();
        assert_eq!(s.review_queue_sources, ["mine", "involves"]);
        assert_eq!((d.review_on_ship.as_str(), d.review_model.as_str(), d.review_max_findings), ("off", "sonnet", 8));
        for mode in ["off", "draft", "post"] {
            let s = d.patched(&json!({"reviewOnShip": mode, "reviewModel": "haiku", "reviewMaxFindings": 3})).unwrap();
            assert_eq!((s.review_on_ship.as_str(), s.review_model.as_str(), s.review_max_findings), (mode, "haiku", 3));
        }
        for patch in [json!({"reviewOnShip":"auto"}), json!({"reviewModel":"bad"}), json!({"reviewMaxFindings":0}), json!({"reviewMaxFindings":31})] {
            assert!(d.patched(&patch).is_err());
        }
    }

    #[test]
    fn simplify_settings_defaults_and_validation() {
        let d = Settings::default();
        assert_eq!((d.simplify_model.as_str(), d.simplify_max_candidates, d.simplify_low_risk_button), ("sonnet", 12, true));
        let s = d.patched(&json!({ "simplifyModel": "opus", "simplifyMaxCandidates": 5, "simplifyLowRiskButton": false })).unwrap();
        assert_eq!((s.simplify_model.as_str(), s.simplify_max_candidates, s.simplify_low_risk_button), ("opus", 5, false));
        assert!(d.patched(&json!({ "simplifyModel": "gpt" })).is_err());
        assert!(d.patched(&json!({ "simplifyMaxCandidates": 0 })).is_err());
        assert!(d.patched(&json!({ "simplifyMaxCandidates": 31 })).is_err());
    }

    #[test]
    fn editor_settings_defaults_clamps_and_enums() {
        let d = Settings::load(Some("{}"), None);
        assert_eq!((d.editor_font_size, d.editor_tab_size), (13, 2));
        assert!(!d.editor_word_wrap && d.editor_follow_agent);
        assert_eq!(d.editor_autosave, "off");
        assert_eq!(d.editor_live_typing, "stream");
        assert!(d.terminal_shell.is_empty());
        assert_eq!(d.editor_command, None);
        assert_eq!(d.patched(&json!({"editorCommand": "cursor"})).unwrap().editor_command.as_deref(), Some("cursor"));
        assert_eq!(d.patched(&json!({"editorCommand": null})).unwrap().editor_command, None);
        let s = d.patched(&json!({"editorFontSize": 100, "editorTabSize": 0, "editorAutosave": "delay", "terminalShell": "pwsh.exe -NoLogo"})).unwrap();
        assert_eq!((s.editor_font_size, s.editor_tab_size), (28, 1));
        assert_eq!(s.terminal_shell, "pwsh.exe -NoLogo");
        assert!(d.patched(&json!({"editorAutosave": "focus"})).is_ok());
        assert!(d.patched(&json!({"editorAutosave": "always"})).is_err());
        let s = d.patched(&json!({"editorFontSize": 0, "editorTabSize": 100})).unwrap();
        assert_eq!((s.editor_font_size, s.editor_tab_size), (9, 8));
    }

    #[test]
    fn attention_limit_defaults_to_five_and_can_be_off() {
        let d = Settings::default();
        assert_eq!(d.attention_limit, 5);
        assert_eq!(d.patched(&json!({"attentionLimit": 0})).unwrap().attention_limit, 0);
        assert!(d.patched(&json!({"attentionLimit": 51})).is_err());
    }

    #[test]
    fn backlog_settings_defaults_and_validation() {
        let d = Settings::default();
        assert_eq!((d.backlog_auto_start, d.backlog_idle_minutes, d.backlog_concurrency), (false, 20, 1));
        let s = d.patched(&json!({"backlogAutoStart": true, "backlogIdleMinutes": 45, "backlogConcurrency": 2})).unwrap();
        assert_eq!((s.backlog_auto_start, s.backlog_idle_minutes, s.backlog_concurrency), (true, 45, 2));
        for bad in [json!({"backlogIdleMinutes": 4}), json!({"backlogIdleMinutes": 241}), json!({"backlogConcurrency": 0}), json!({"backlogConcurrency": 5})] {
            assert!(d.patched(&bad).is_err());
        }
    }

    #[test]
    fn integration_settings_defaults_and_normalizing() {
        let d = Settings::default();
        assert!(d.linear_report_back && !d.linear_auto_complete && !d.slack_enabled);
        let s = d
            .patched(&json!({ "linearDefaultTeam": " eng ", "linearRepoMap": { " Web ": "orbit", "": "x", "api": " " }, "slackChannels": [" C1 ", "C1", "", "dm"] }))
            .unwrap();
        assert_eq!(s.linear_default_team, "ENG");
        assert_eq!(s.linear_repo_map.get("web").map(String::as_str), Some("orbit"));
        assert_eq!(s.linear_repo_map.len(), 1);
        assert_eq!(s.slack_channels, vec!["C1".to_string(), "dm".to_string()]);
    }

    #[test]
    fn one_unreadable_value_keeps_the_rest_and_never_widens_access() {
        let kept = Settings::load(Some(r#"{"claudePermissionMode":"acceptEdits","codexSandbox":"workspace-write","voiceModel":"gone","mergeMethod":"rebase","staleDays":"x"}"#), None);
        assert_eq!((kept.claude_permission_mode.as_str(), kept.codex_sandbox.as_str(), kept.merge_method.as_str()), ("acceptEdits", "workspace-write", "rebase"));
        assert_eq!((kept.voice_model.as_str(), kept.stale_days), ("base.en", 3));
        let lost = Settings::load(Some(r#"{"claudePermissionMode":"plan","notifications":false}"#), None);
        assert_eq!((lost.claude_permission_mode.as_str(), lost.approvals_mode.as_str(), lost.notifications), ("acceptEdits", "rules", false));
    }

    #[test]
    fn prefix_is_normalized() {
        assert_eq!(normalize_prefix("you"), "you/");
        assert_eq!(normalize_prefix(" feat/ "), "feat/");
        assert_eq!(normalize_prefix("a b//c"), "a-b/c/");
        assert_eq!(normalize_prefix("  "), "");
        assert_eq!(normalize_prefix("/"), "");
    }

    #[test]
    fn legacy_branch_prefix_is_honoured_until_blob_has_one() {
        let s = Settings::load(None, Some("old/"));
        assert_eq!(s.branch_prefix, "old/");
        // Blob without a prefix still falls back to the legacy key, other fields intact.
        let s = Settings::load(Some(r#"{"mergeMethod":"merge"}"#), Some("old/"));
        assert_eq!((s.branch_prefix.as_str(), s.merge_method.as_str()), ("old/", "merge"));
        // Once the blob has its own prefix (even empty), the legacy key is ignored.
        let s = Settings::load(Some(r#"{"branchPrefix":""}"#), Some("old/"));
        assert_eq!(s.branch_prefix, "");
    }
    #[test]
    fn insights_settings_defaults_and_validation() {
        let s = Settings::default();
        assert!(!s.weekly_digest && !s.mcp_server);
        assert_eq!((s.weekly_digest_day, s.weekly_digest_time.as_str(), s.mcp_server_port), (1,"09:00",4399));
        assert_eq!((s.model_postmortem.as_str(),s.model_digest.as_str()),("default","off"));
        for patch in [json!({"mcpServerPort":0}),json!({"weeklyDigestDay":7}),json!({"weeklyDigestTime":"25:00"}),json!({"modelPostmortem":"invalid"}),json!({"modelDigest":"invalid"})] {assert!(s.patched(&patch).is_err(),"{patch}");}
        assert!(s.patched(&json!({"modelPostmortem":"off","modelDigest":"local:test","weeklyDigest":true,"mcpServer":true})).is_ok());
        let empty:Settings=serde_json::from_str("{}").unwrap();assert_eq!(empty,s);
    }

    #[test]
    fn update_checks_are_opt_in_and_off_for_saved_settings() {
        assert!(!Settings::default().update_checks);
        assert!(!Settings::load(None, None).update_checks);
        assert!(!Settings::load(Some(r#"{"mergeMethod":"merge"}"#), None).update_checks);
        let on = Settings::default().patched(&json!({"updateChecks": true})).unwrap();
        assert!(on.update_checks && serde_json::to_string(&on).unwrap().contains("\"updateChecks\":true"));
    }
}
