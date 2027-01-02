//! Agent model discovery. Catalog failures are logged and cached as usable fallbacks.
use super::{process, AgentKind};
use anyhow::{anyhow, Context};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, process::Stdio, sync::OnceLock, time::Duration};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader, Lines};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    pub is_default: bool,
    /// Levels this model takes. Empty means it has no effort setting.
    pub efforts: Vec<String>,
    /// One line about the model, when the agent gives one.
    pub description: String,
    pub default_effort: Option<String>,
}

/// Every level either agent knows. Anything else is refused.
pub const EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
/// What a model is assumed to take when its agent could not be asked.
const COMMON_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

/// A model ID that is safe to pass to a CLI.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256 && !id.starts_with('-') && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-[]:/@".contains(c))
}

/// As `valid_id`, for a given agent. ACP sends the id as data and never on a command line, and agents
/// use display names as ids ("Gemini 3 Pro (High)").
pub fn valid_for(agent: AgentKind, id: &str) -> bool {
    match agent.provider().connection {
        super::provider::Connection::Acp { .. } => !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control),
        _ => valid_id(id),
    }
}

pub fn valid_effort(effort: &str) -> bool {
    EFFORTS.contains(&effort)
}

/// The level to send, or None for the model's own default. A level the model does not list is not
/// sent. A model the catalog does not know (typed by hand, or not loaded yet) gets what was asked.
fn supported_effort(catalog: Option<&[ModelInfo]>, model: Option<&str>, effort: Option<&str>) -> Option<String> {
    let effort = effort.filter(|e| valid_effort(e))?;
    if model.and_then(super::local_model).is_some() {
        return None;
    }
    let known = catalog.and_then(|c| c.iter().find(|m| model.map_or(m.is_default, |id| m.id == id)));
    known.is_none_or(|m| m.efforts.iter().any(|e| e == effort)).then(|| effort.to_string())
}

/// The model's own default, for a chat set back to it (an effort of ""). Codex keeps the last level a
/// thread was given, so there the default has to be named; Claude takes the level per process.
fn restored_default(catalog: Option<&[ModelInfo]>, model: Option<&str>) -> Option<String> {
    catalog?.iter().find(|m| model.map_or(m.is_default, |id| m.id == id))?.default_effort.clone().filter(|e| valid_effort(e))
}

/// `supported_effort` against whatever catalog is loaded now. Never waits for discovery.
pub fn effort_to_send(agent: AgentKind, model: Option<&str>, effort: Option<&str>) -> Option<String> {
    let cache = cache(agent).try_lock().ok();
    if effort == Some("") && matches!(agent, AgentKind::Codex) {
        return restored_default(cache.as_ref().and_then(|c| c.as_deref()), model);
    }
    supported_effort(cache.as_ref().and_then(|c| c.as_deref()), model, effort)
}

pub fn fallback(agent: AgentKind) -> Vec<ModelInfo> {
    let entries: &[(&str, &str)] = match agent {
        // For a CLI too old to report its catalog: the aliases it takes.
        AgentKind::Claude => &[("opus", "Opus"), ("fable", "Fable"), ("sonnet", "Sonnet"), ("haiku", "Haiku")],
        AgentKind::Codex => &[
            ("gpt-6.1-sol", "gpt-6.1-sol"), ("gpt-6-astra", "gpt-6-astra"),
            ("gpt-6-sol", "gpt-6-sol"), ("gpt-6-luna", "gpt-6-luna"), ("gpt-5.6-sol", "gpt-5.6-sol"),
        ],
        // Only the agent knows which models the account has. Without them a chat uses its default.
        _ => &[],
    };
    entries.iter().map(|(id, label)| ModelInfo {
        id: (*id).into(), label: (*label).into(), is_default: false,
        efforts: COMMON_EFFORTS.iter().map(|e| e.to_string()).collect(),
        description: String::new(), default_effort: None,
    }).collect()
}

/// Pure normalization of a ModelListResponse result (not the JSON-RPC envelope).
pub fn parse_model_list(json: &Value) -> Vec<ModelInfo> {
    let Some(data) = json["data"].as_array() else { return vec![] };
    let mut seen = HashSet::new();
    data.iter().filter_map(|m| {
        if m["hidden"] == true { return None; }
        let id = m["id"].as_str().filter(|id| !id.trim().is_empty())?;
        if !seen.insert(id) { return None; }
        let label = m["displayName"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or(id);
        let efforts = m["supportedReasoningEfforts"].as_array().into_iter().flatten()
            .filter_map(|e| e["reasoningEffort"].as_str().map(str::to_owned)).collect();
        let description = m["description"].as_str().unwrap_or_default().to_string();
        let default_effort = m["defaultReasoningEffort"].as_str().map(str::to_owned);
        Some(ModelInfo { id: id.into(), label: label.into(), is_default: m["isDefault"] == true, efforts, description, default_effort })
    }).collect()
}

/// The `models` of Claude Code's `initialize` control response. Its `default` entry is not a model
/// of its own: it says which of the others a chat with no model set gets.
pub fn parse_claude_models(response: &Value) -> Vec<ModelInfo> {
    let Some(data) = response["models"].as_array() else { return vec![] };
    let default = data.iter().find(|m| m["value"] == "default").and_then(|m| m["resolvedModel"].as_str());
    let mut seen = HashSet::new();
    let mut defaulted = false;
    data.iter().filter_map(|m| {
        let id = m["value"].as_str().filter(|id| *id != "default" && valid_id(id))?;
        if !seen.insert(id) { return None; }
        let name = m["displayName"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or(id);
        // "Opus 5.6 · For complex work · $4/$20 per Mtok": the version, then the line about it.
        let mut parts = m["description"].as_str().unwrap_or_default().split(" · ").map(str::trim);
        let first = parts.next().unwrap_or_default();
        let (label, about) = if first.starts_with(name) { (first, parts.next()) } else { (name, Some(first)) };
        let description = about.filter(|a| !a.starts_with('$')).unwrap_or_default().to_string();
        let efforts = m["supportedEffortLevels"].as_array().filter(|_| m["supportsEffort"] == true).into_iter().flatten()
            .filter_map(|e| e.as_str().filter(|e| valid_effort(e)).map(str::to_owned)).collect();
        let is_default = !defaulted && default.is_some() && m["resolvedModel"].as_str() == default;
        defaulted |= is_default;
        Some(ModelInfo { id: id.into(), label: label.into(), is_default, efforts, description, default_effort: None })
    }).collect()
}

fn cache(agent: AgentKind) -> &'static Mutex<Option<Vec<ModelInfo>>> {
    static CACHE: OnceLock<[Mutex<Option<Vec<ModelInfo>>>; AgentKind::ALL.len()]> = OnceLock::new();
    &CACHE.get_or_init(|| AgentKind::ALL.map(|_| Mutex::new(None)))[agent as usize]
}

pub async fn list(agent: AgentKind, refresh: bool) -> Vec<ModelInfo> {
    // Serialize refreshes and initial loads for this agent; the other agent stays independent.
    let mut cache = cache(agent).lock().await;
    if !refresh {
        if let Some(models) = cache.as_ref() { return models.clone(); }
    }
    let found = match agent {
        AgentKind::Claude => tokio::time::timeout(Duration::from_secs(20), discover_claude()).await,
        AgentKind::Codex => tokio::time::timeout(Duration::from_secs(10), discover_codex()).await,
        _ => tokio::time::timeout(Duration::from_secs(30), discover_acp(agent)).await,
    };
    let models = match found {
        Ok(Ok(models)) => models,
        result => {
            eprintln!("[orbit] {agent:?} model list failed; using the built-in one: {result:?}");
            fallback(agent)
        }
    };
    *cache = Some(models.clone());
    models
}

/// The models an ACP agent offers in a session, with the effort levels it has for the current one.
pub fn parse_acp_models(options: &Value) -> Vec<ModelInfo> {
    let Some(option) = super::acp::config_option(options, "model") else { return vec![] };
    let levels = super::acp::config_option(options, "thought_level");
    let efforts: Vec<String> = EFFORTS.iter().filter(|e| levels.is_some_and(|l| super::acp::effort_value(l, e).is_some())).map(|e| e.to_string()).collect();
    super::acp::choices(option).into_iter().filter(|c| !c.0.chars().any(char::is_control) && c.0.len() <= 256).map(|(id, label, description)| ModelInfo {
        is_default: option["currentValue"] == id.as_str(), id, label, efforts: efforts.clone(), description, default_effort: None,
    }).collect()
}

/// Takes the model list a chat was just given, unless one is already known.
pub fn learn(agent: AgentKind, options: &Value) {
    let models = parse_acp_models(options);
    if models.is_empty() { return; }
    if let Ok(mut cache) = cache(agent).try_lock() {
        if cache.as_ref().is_none_or(Vec::is_empty) { *cache = Some(models); }
    }
}

/// Opens a session in an empty folder to read its model list. No message is ever sent.
async fn discover_acp(agent: AgentKind) -> anyhow::Result<Vec<ModelInfo>> {
    let provider = agent.provider();
    tokio::task::spawn_blocking(move || process::resolve(provider.bin)).await??;
    let dir = std::env::temp_dir().join(format!("orbit-models-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&dir)?;
    let result = probe_acp(provider, &dir).await;
    let _ = std::fs::remove_dir_all(&dir);
    result
}

async fn probe_acp(provider: &'static super::provider::Provider, dir: &std::path::Path) -> anyhow::Result<Vec<ModelInfo>> {
    let mut command = process::command(provider.bin, &super::acp::args_of(provider), dir)?;
    command.stderr(Stdio::null());
    let (mut child, tree) = process::spawn_tree(&mut command)?;
    let mut stdin = child.stdin.take().context("agent stdin")?;
    let mut lines = BufReader::new(child.stdout.take().context("agent stdout")?).lines();
    let talk = async {
        let hello = request(&mut stdin, &mut lines, 1, "initialize", super::acp::initialize_params(), true).await?;
        if let Some(method) = super::acp::quiet_auth(provider, &hello["authMethods"]) {
            request(&mut stdin, &mut lines, 2, "authenticate", json!({ "methodId": method, "_meta": { "headless": true } }), true).await?;
        }
        let session = request(&mut stdin, &mut lines, 3, "session/new", json!({ "cwd": dir.display().to_string(), "mcpServers": [] }), true).await?;
        if !hello["agentCapabilities"]["sessionCapabilities"]["close"].is_null() {
            let _ = request(&mut stdin, &mut lines, 4, "session/close", json!({ "sessionId": session["sessionId"] }), true).await;
        }
        Ok::<_, anyhow::Error>(parse_acp_models(&session["configOptions"]))
    };
    let result = talk.await;
    drop(stdin);
    let _ = child.kill().await;
    drop(tree);
    result
}

async fn request<W: AsyncWrite + Unpin, R: AsyncBufRead + Unpin>(stdin: &mut W, lines: &mut Lines<R>, id: u64, method: &str, params: Value, acp: bool) -> anyhow::Result<Value> {
    let mut message = json!({ "id": id, "method": method, "params": params });
    // Codex's protocol leaves this out; ACP wants it.
    if acp { message["jsonrpc"] = json!("2.0"); }
    stdin.write_all(format!("{message}\n").as_bytes()).await?;
    stdin.flush().await?;
    while let Some(line) = lines.next_line().await? {
        let message: Value = serde_json::from_str(&line).context("invalid app-server JSON")?;
        if message["id"] != id || message.get("method").is_some() { continue; }
        if let Some(error) = message.get("error") { return Err(anyhow!("{method}: {error}")); }
        return message.get("result").cloned().context("missing JSON-RPC result");
    }
    Err(anyhow!("app-server exited during {method}"))
}

async fn discover_codex() -> anyhow::Result<Vec<ModelInfo>> {
    // Identity probes are synchronous; keep them off the async executor and inside the timeout.
    tokio::task::spawn_blocking(|| process::resolve("codex")).await??;
    let mut command = process::command("codex", &["app-server".into()], &std::env::temp_dir())?;
    command.stderr(Stdio::null());
    // command() enables kill_on_drop, windowless spawning and host env scrubbing.
    let mut child = process::spawn(&mut command)?;
    let mut stdin = child.stdin.take().context("app-server stdin")?;
    let mut lines = BufReader::new(child.stdout.take().context("app-server stdout")?).lines();
    let result = read_catalog(&mut stdin, &mut lines).await;
    // No workspace/thread is created. Reap this short-lived child on success and protocol errors.
    drop(stdin);
    let _ = child.kill().await;
    result
}

/// Claude Code answers `initialize` with its live model list and no API call. No message is ever
/// sent. It runs in an empty folder of its own with no project hooks, MCP servers or skills.
const CLAUDE_PROBE: &[&str] = &[
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--no-session-persistence", "--setting-sources", "local", "--strict-mcp-config", "--disable-slash-commands",
];

/// A model the user set for Claude Code itself is what a chat with none gets. One that isn't in the
/// list leaves the default unnamed, which beats naming the wrong model.
fn own_default(models: &mut [ModelInfo], own: Option<&str>) {
    let Some(own) = own.filter(|m| !m.is_empty() && *m != "default") else { return };
    for m in models { m.is_default = m.id == own; }
}

async fn discover_claude() -> anyhow::Result<Vec<ModelInfo>> {
    tokio::task::spawn_blocking(|| process::resolve("claude")).await??;
    let dir = std::env::temp_dir().join(format!("orbit-models-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&dir)?;
    let result = probe_claude(&dir).await;
    let _ = std::fs::remove_dir_all(&dir);
    let mut models = result?;
    // The probe leaves out the user's settings, and with them their hooks, so read the one that matters.
    let home = std::env::var_os("CLAUDE_CONFIG_DIR").map(Into::into).or_else(|| dirs::home_dir().map(|h| h.join(".claude")));
    let own = std::env::var("ANTHROPIC_MODEL").ok().filter(|m| !m.is_empty()).or_else(|| {
        let settings: Value = serde_json::from_str(&std::fs::read_to_string(home?.join("settings.json")).ok()?).ok()?;
        settings["model"].as_str().map(str::to_owned)
    });
    own_default(&mut models, own.as_deref());
    Ok(models)
}

async fn probe_claude(dir: &std::path::Path) -> anyhow::Result<Vec<ModelInfo>> {
    let args: Vec<String> = CLAUDE_PROBE.iter().map(|s| s.to_string()).collect();
    let mut command = process::command("claude", &args, dir)?;
    command.env(crate::simplify::NO_CONNECTORS.0, crate::simplify::NO_CONNECTORS.1).stderr(Stdio::null());
    let mut child = process::spawn(&mut command)?;
    let mut stdin = child.stdin.take().context("claude stdin")?;
    let mut lines = BufReader::new(child.stdout.take().context("claude stdout")?).lines();
    let result = read_claude_catalog(&mut stdin, &mut lines).await;
    drop(stdin);
    let _ = child.kill().await;
    result
}

async fn read_claude_catalog<W: AsyncWrite + Unpin, R: AsyncBufRead + Unpin>(stdin: &mut W, lines: &mut Lines<R>) -> anyhow::Result<Vec<ModelInfo>> {
    let ask = json!({ "type": "control_request", "request_id": "1", "request": { "subtype": "initialize" } });
    stdin.write_all(format!("{ask}\n").as_bytes()).await?;
    stdin.flush().await?;
    while let Some(line) = lines.next_line().await? {
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        if message["type"] != "control_response" || message["response"]["request_id"] != "1" { continue; }
        let models = parse_claude_models(&message["response"]["response"]);
        if models.is_empty() { return Err(anyhow!("claude reported no models")); }
        return Ok(models);
    }
    Err(anyhow!("claude exited before reporting its models"))
}

async fn read_catalog<W: AsyncWrite + Unpin, R: AsyncBufRead + Unpin>(stdin: &mut W, lines: &mut Lines<R>) -> anyhow::Result<Vec<ModelInfo>> {
    request(stdin, lines, 1, "initialize", json!({
        "clientInfo": { "name": "orbit", "title": "Orbit", "version": env!("CARGO_PKG_VERSION") },
        "capabilities": null,
    }), false).await?;
    stdin.write_all(b"{\"method\":\"initialized\"}\n").await?;
    let mut cursor: Option<String> = None;
    let mut cursors = HashSet::new();
    let mut models = vec![];
    let mut seen = HashSet::new();
    let mut id = 2;
    loop {
        let page = request(stdin, lines, id, "model/list", json!({
            "cursor": cursor, "limit": 100, "includeHidden": false,
        }), false).await?;
        if !page["data"].is_array() { return Err(anyhow!("model/list missing data array")); }
        models.extend(parse_model_list(&page).into_iter().filter(|m| seen.insert(m.id.clone())));
        cursor = match &page["nextCursor"] {
            Value::Null => None,
            Value::String(s) => Some(s.clone()),
            _ => return Err(anyhow!("invalid model/list nextCursor")),
        };
        let Some(next) = cursor.as_ref() else { break };
        if !cursors.insert(next.clone()) { return Err(anyhow!("model/list repeated cursor")); }
        id += 1;
    }
    if models.is_empty() { return Err(anyhow!("model/list returned no visible models")); }
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorded_catalog() {
        let fixture: Value = serde_json::from_str(include_str!("../../tests/fixtures/codex-model-list.json")).unwrap();
        let models = parse_model_list(&fixture);
        assert!(!models.is_empty());
        for model in &models {
            let raw = fixture["data"].as_array().unwrap().iter().find(|m| m["id"] == model.id).unwrap();
            assert_eq!(model.label, raw["displayName"].as_str().unwrap());
            assert_eq!(model.is_default, raw["isDefault"] == true);
            assert_ne!(raw["hidden"], true);
            assert_eq!(model.efforts, raw["supportedReasoningEfforts"].as_array().unwrap().iter()
                .map(|e| e["reasoningEffort"].as_str().unwrap().to_owned()).collect::<Vec<_>>());
        }
        assert_eq!(models.len(), fixture["data"].as_array().unwrap().iter().filter(|m| m["hidden"] != true).count());
    }

    #[test]
    fn hides_deduplicates_and_handles_missing_optional_metadata() {
        let models = parse_model_list(&json!({ "data": [
            { "id": "hidden", "hidden": true }, { "id": "" }, {},
            { "id": "visible", "displayName": "Friendly", "isDefault": true,
              "supportedReasoningEfforts": [{ "reasoningEffort": "high" }] },
            { "id": "visible" }, { "id": "minimal" },
        ] }));
        assert_eq!(models, vec![
            ModelInfo { id: "visible".into(), label: "Friendly".into(), is_default: true, efforts: vec!["high".into()], description: String::new(), default_effort: None },
            ModelInfo { id: "minimal".into(), label: "minimal".into(), is_default: false, efforts: vec![], description: String::new(), default_effort: None },
        ]);
        assert!(parse_model_list(&json!({ "error": "bad" })).is_empty());
        assert_eq!(serde_json::to_value(&models[0]).unwrap()["isDefault"], true);
    }

    #[tokio::test]
    async fn claude_catalog() {
        let line = include_str!("../../tests/fixtures/claude_initialize.json");
        let replies = format!("not json\n{{\"type\":\"system\"}}\n{}\n", line.trim());
        let models = read_claude_catalog(&mut tokio::io::sink(), &mut BufReader::new(replies.as_bytes()).lines()).await.unwrap();
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["opus", "fable", "sonnet", "haiku"]);
        assert_eq!(models.iter().map(|m| m.label.as_str()).collect::<Vec<_>>(), ["Opus 5.6", "Fable 5.2", "Sonnet 5.6", "Haiku 5.5"]);
        assert_eq!(models[0].description, "For complex work and everyday tasks");
        assert_eq!(models.iter().map(|m| m.is_default).collect::<Vec<_>>(), [true, false, false, false]);
        assert_eq!(models[1].efforts, ["low", "medium", "high", "xhigh", "max"]);
        assert!(parse_claude_models(&json!({ "models": [{ "value": "--x" }, { "value": "default" }] })).is_empty());
        assert!(read_claude_catalog(&mut tokio::io::sink(), &mut BufReader::new(&b""[..]).lines()).await.is_err());
    }

    #[test]
    fn effort_is_only_sent_where_the_model_takes_it() {
        let mut models = fallback(AgentKind::Claude);
        models[0].is_default = true;
        models[3].efforts.clear();
        let send = |model, effort| supported_effort(Some(&models), model, Some(effort));
        assert_eq!(send(None, "high").as_deref(), Some("high"));
        assert_eq!(send(Some("opus"), "max").as_deref(), Some("max"));
        assert_eq!(send(Some("haiku"), "high"), None);
        assert_eq!(send(Some("opus"), "ultra"), None);
        assert_eq!(send(Some("claude-opus-5-5"), "low").as_deref(), Some("low"));
        assert_eq!(send(Some("local:qwen3:8b"), "low"), None);
        assert_eq!(send(Some("opus"), "--x"), None);
        assert_eq!(supported_effort(Some(&models), Some("opus"), None), None);
        assert_eq!(supported_effort(None, Some("haiku"), Some("high")).as_deref(), Some("high"));
    }

    #[test]
    fn defaults_the_user_changed() {
        let mut models = fallback(AgentKind::Claude);
        models[0].is_default = true;
        let named = |m: &[ModelInfo]| m.iter().filter(|m| m.is_default).map(|m| m.id.clone()).collect::<Vec<_>>();
        own_default(&mut models, Some("default"));
        assert_eq!(named(&models), ["opus"]);
        own_default(&mut models, Some("sonnet"));
        assert_eq!(named(&models), ["sonnet"]);
        own_default(&mut models, Some("claude-opus-5-5"));
        assert!(named(&models).is_empty());
        // Set back to the default: Codex is told the level by name.
        let mut models = fallback(AgentKind::Codex);
        models[1].default_effort = Some("low".into());
        assert_eq!(restored_default(Some(&models), Some(&models[1].id)).as_deref(), Some("low"));
        assert_eq!(restored_default(None, Some("x")), None);
    }

    #[test]
    fn acp_models_come_from_the_session_with_their_own_names() {
        let options = json!([
            { "id": "m", "category": "model", "currentValue": "b (High)", "options": [{ "group": "g", "name": "G", "options": [{ "value": "a", "name": "A" }, { "value": "b (High)", "name": "B" }] }] },
            { "id": "t", "category": "thought_level", "options": [{ "value": "low", "name": "Low" }, { "value": "extra", "name": "Extra" }] },
        ]);
        let models = parse_acp_models(&options);
        assert_eq!(models.iter().map(|m| (m.id.as_str(), m.is_default)).collect::<Vec<_>>(), [("a", false), ("b (High)", true)]);
        assert_eq!(models[0].efforts, ["low", "xhigh"]);
        assert!(valid_for(AgentKind::Antigravity, "b (High)") && !valid_for(AgentKind::Claude, "b (High)") && !valid_for(AgentKind::Antigravity, " "));
        assert!(parse_acp_models(&Value::Null).is_empty());
    }

    #[test]
    fn model_ids() {
        for ok in ["opus", "claude-opus-5-5", "opus[1m]", "local:qwen3:8b", "hf.co/a/b_c", "claude-opus-5-5@20261001"] { assert!(valid_id(ok), "{ok}"); }
        for bad in ["", "-x", "--model", "a b", "a;b", "a&b", "a\"b", "a\nb", "é"] { assert!(!valid_id(bad), "{bad}"); }
    }

    #[tokio::test]
    async fn paginates_and_ignores_notifications() {
        let (client, server) = tokio::io::duplex(16_384);
        let (reader, mut writer) = tokio::io::split(client);
        let server = tokio::spawn(async move {
            let (reader, mut writer) = tokio::io::split(server);
            let mut lines = BufReader::new(reader).lines();
            let init: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(init["method"], "initialize");
            writer.write_all(b"{\"id\":1,\"result\":{}}\n").await.unwrap();
            let initialized: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(initialized["method"], "initialized");
            for (id, cursor, data, next) in [
                (2, Value::Null, json!([{ "id": "first" }, { "id": "hidden", "hidden": true }]), json!("page-2")),
                (3, json!("page-2"), json!([{ "id": "first" }, { "id": "second" }]), Value::Null),
            ] {
                let req: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
                assert_eq!(req["method"], "model/list");
                assert_eq!(req["params"]["cursor"], cursor);
                assert_eq!(req["params"]["includeHidden"], false);
                writer.write_all(b"{\"method\":\"notification\",\"params\":{}}\n").await.unwrap();
                let response = json!({ "id": id, "result": { "data": data, "nextCursor": next } });
                writer.write_all(format!("{response}\n").as_bytes()).await.unwrap();
            }
        });
        let models = read_catalog(&mut writer, &mut BufReader::new(reader).lines()).await.unwrap();
        server.await.unwrap();
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["first", "second"]);
    }

    #[tokio::test]
    async fn invalid_empty_and_repeated_cursor_catalogs_fail() {
        for pages in [
            vec![json!({ "data": [], "nextCursor": null })],
            vec![json!({ "data": "invalid", "nextCursor": null })],
            vec![json!({ "data": [{ "id": "hidden", "hidden": true }], "nextCursor": null })],
            vec![json!({ "data": [{ "id": "one" }], "nextCursor": 7 })],
            vec![json!({ "data": [{ "id": "one" }], "nextCursor": "same" }),
                 json!({ "data": [{ "id": "two" }], "nextCursor": "same" })],
        ] {
            let mut responses = "{\"id\":1,\"result\":{}}\n".to_string();
            for (i, page) in pages.into_iter().enumerate() {
                responses.push_str(&format!("{}\n", json!({ "id": i + 2, "result": page })));
            }
            let mut writer = tokio::io::sink();
            let mut lines = BufReader::new(responses.as_bytes()).lines();
            assert!(read_catalog(&mut writer, &mut lines).await.is_err());
        }
    }

    #[tokio::test]
    async fn rpc_errors_and_early_exit_fail_instead_of_hanging() {
        for response in ["{\"id\":2,\"error\":{\"message\":\"unavailable\"}}\n", ""] {
            let mut writer = tokio::io::sink();
            let mut lines = BufReader::new(response.as_bytes()).lines();
            assert!(request(&mut writer, &mut lines, 2, "model/list", json!({}), false).await.is_err());
        }
    }

    #[tokio::test]
    #[ignore] // Opt-in: local authenticated Codex CLI, no inference turn.
    async fn live_codex_catalog() {
        let models = tokio::time::timeout(Duration::from_secs(10), discover_codex()).await.unwrap().unwrap();
        assert!(!models.is_empty());
    }
}
