//! Slack intake over Socket Mode (no public URL needed). A bot token posts, an app-level token opens the
//! WebSocket. "@Orbit in <repo> fix the flaky login test" (or a DM) starts a workspace; the thread maps to
//! it in `slack_threads`, later messages of the same person in the thread continue it, and when a turn
//! ends the summary (and PR link) is posted back. Everything that decides something (parsing, the
//! allowlist, which envelopes matter, chunking, report text) is pure and tested.

use crate::db::Repo;
use crate::{err, AppState, NewWorkspaceArgs};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use crate::AppHandle;
use tokio_tungstenite::tungstenite::Message;

const API: &str = "https://slack.com/api";

/// Test hook (e2e harness only): `ORBIT_TEST_SLACK_API_URL` replaces the Web API base, and when it is set a
/// plain `ws://` socket URL from `apps.connections.open` is accepted so a local fake can stand in for Slack.
fn api_base() -> String {
    test_api_url().unwrap_or_else(|| API.to_string())
}

fn test_api_url() -> Option<String> {
    // Never in a release build: the bot token goes wherever this points.
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var("ORBIT_TEST_SLACK_API_URL").ok().map(|u| u.trim().trim_end_matches('/').to_string()).filter(|u| !u.is_empty())
}
/// Slack accepts far more, but long messages are unreadable in a thread.
const CHUNK: usize = 3000;
const REPORT_CHARS: usize = 600;

// ---------------------------------------------------------------- pure

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Policy {
    pub bot_user: String,
    pub channels: Vec<String>,
    pub users: Vec<String>,
}

impl Policy {
    /// Channel ids in the allowlist, plus `dm` for direct messages; an empty user list means anyone in them.
    pub fn allows(&self, channel: &str, user: &str, is_dm: bool) -> bool {
        let channel_ok = self.channels.iter().any(|c| c == channel) || (is_dm && self.channels.iter().any(|c| c.eq_ignore_ascii_case("dm")));
        channel_ok && (self.users.is_empty() || self.users.iter().any(|u| u == user))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Mention,
    Dm,
    /// A message in a channel thread that does not mention the bot (only meaningful for known threads).
    Reply,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Incoming {
    pub kind: Kind,
    pub channel: String,
    pub user: String,
    pub ts: String,
    pub thread_ts: Option<String>,
    pub text: String,
}

impl Incoming {
    /// The thread this message belongs to: its parent, or itself when it starts one.
    pub fn root(&self) -> &str {
        self.thread_ts.as_deref().unwrap_or(&self.ts)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Handled {
    /// Must be sent back on the socket straight away (Slack redelivers unacknowledged envelopes).
    pub ack: Option<Value>,
    /// Slack asked us to reconnect.
    pub reconnect: bool,
    pub connected: bool,
    pub incoming: Option<Incoming>,
}

/// What to do with one Socket Mode envelope.
pub fn handle_envelope(env: &Value, policy: &Policy) -> Handled {
    let mut out = Handled { ack: None, reconnect: false, connected: false, incoming: None };
    match env["type"].as_str().unwrap_or_default() {
        "hello" => out.connected = true,
        "disconnect" => out.reconnect = true,
        _ => {
            if let Some(id) = env["envelope_id"].as_str() {
                out.ack = Some(json!({ "envelope_id": id }));
            }
            if env["type"] == "events_api" {
                out.incoming = incoming_of(&env["payload"]["event"], policy);
            }
        }
    }
    out
}

fn incoming_of(ev: &Value, policy: &Policy) -> Option<Incoming> {
    let text_of = |k: &str| ev[k].as_str().unwrap_or_default().to_string();
    let (channel, user, ts, text) = (text_of("channel"), text_of("user"), text_of("ts"), text_of("text"));
    if channel.is_empty() || user.is_empty() || ts.is_empty() || user == policy.bot_user || !ev["bot_id"].is_null() {
        return None;
    }
    let thread_ts = ev["thread_ts"].as_str().filter(|t| *t != ts).map(String::from);
    let mentions_bot = !policy.bot_user.is_empty() && text.contains(&format!("<@{}>", policy.bot_user));
    let kind = match ev["type"].as_str()? {
        "app_mention" => Kind::Mention,
        "message" => {
            // Edits, joins, deletions and the like carry a subtype; only plain messages are instructions.
            if !ev["subtype"].is_null() {
                return None;
            }
            if ev["channel_type"] == "im" {
                Kind::Dm
            } else if thread_ts.is_some() && !mentions_bot {
                // A mention in the same message also arrives as app_mention; handle it once.
                Kind::Reply
            } else {
                return None;
            }
        }
        _ => return None,
    };
    policy.allows(&channel, &user, kind == Kind::Dm).then_some(Incoming { kind, channel, user, ts, thread_ts, text })
}

/// Slack's message markup as plain text: entities, `<url|label>`, `<#C1|name>`, `<!here>`.
pub fn unescape(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let Some(end) = rest[start..].find('>') else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        };
        let inner = &rest[start + 1..start + end];
        match inner.split_once('|') {
            Some((_, label)) if !label.is_empty() => {
                if inner.starts_with('#') {
                    out.push('#');
                }
                out.push_str(label);
            }
            _ if inner.starts_with('!') => out.push_str(&format!("@{}", inner.trim_start_matches('!'))),
            _ => out.push_str(inner),
        }
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    out.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

/// The message with the bot's own mention removed and Slack markup flattened.
pub fn clean_text(raw: &str, bot_user: &str) -> String {
    let stripped = if bot_user.is_empty() { raw.to_string() } else { raw.replace(&format!("<@{bot_user}>"), "") };
    unescape(&stripped).trim().to_string()
}

#[derive(Debug, PartialEq, Eq)]
pub struct Command {
    pub repo: Option<String>,
    pub task: String,
}

/// `in orbit fix the flaky test` / `in the orbit repo: fix ...` -> repo hint + task. Anything else is all task.
pub fn parse_command(text: &str) -> Command {
    let text = text.trim();
    let words: Vec<&str> = text.split_whitespace().collect();
    let tidy = |w: &str| w.trim_matches(|c: char| c == '`' || c == ':' || c == ',' || c == '"' || c == '\'').to_string();
    if words.len() >= 3 && words[0].eq_ignore_ascii_case("in") {
        let mut i = 1;
        if words[i].eq_ignore_ascii_case("the") && words.len() > 3 {
            i += 1;
        }
        let repo = tidy(words[i]);
        i += 1;
        if i < words.len() && (words[i].eq_ignore_ascii_case("repo") || words[i].eq_ignore_ascii_case("repository")) && words.len() > i + 1 {
            i += 1;
        }
        let rest = words[i..].join(" ");
        let rest = rest.trim_start_matches([':', ',', '-']).trim().to_string();
        if !repo.is_empty() && !rest.is_empty() {
            return Command { repo: Some(repo), task: rest };
        }
    }
    Command { repo: None, task: text.to_string() }
}

#[derive(Debug, PartialEq, Eq)]
pub enum RepoChoice {
    One(String),
    /// Names to list back to the person.
    Ambiguous(Vec<String>),
    NoRepos,
}

pub fn choose_repo(hint: Option<&str>, repos: &[Repo]) -> RepoChoice {
    if repos.is_empty() {
        return RepoChoice::NoRepos;
    }
    let names = |list: &[&Repo]| list.iter().map(|r| r.name.clone()).collect::<Vec<_>>();
    let all: Vec<&Repo> = repos.iter().collect();
    let Some(hint) = hint.map(str::trim).filter(|h| !h.is_empty()) else {
        return if repos.len() == 1 { RepoChoice::One(repos[0].id.clone()) } else { RepoChoice::Ambiguous(names(&all)) };
    };
    let h = hint.to_lowercase();
    if let Some(r) = repos.iter().find(|r| r.name.to_lowercase() == h || r.id == hint) {
        return RepoChoice::One(r.id.clone());
    }
    let partial: Vec<&Repo> = repos.iter().filter(|r| r.name.to_lowercase().contains(&h)).collect();
    match partial.len() {
        1 => RepoChoice::One(partial[0].id.clone()),
        0 => RepoChoice::Ambiguous(names(&all)),
        _ => RepoChoice::Ambiguous(names(&partial)),
    }
}

pub fn ask_repo(names: &[String], hint: Option<&str>) -> String {
    let lead = match hint {
        Some(h) if !h.is_empty() => format!("I could not tell which repository \"{h}\" is."),
        _ => "Which repository should I work in?".to_string(),
    };
    format!("{lead} Reply in this thread like `in <repo> <task>`. Repositories: {}", names.join(", "))
}

/// Splits `text` into messages of at most `max` characters, preferring line then word boundaries.
pub fn chunk_message(text: &str, max: usize) -> Vec<String> {
    let max = max.max(1);
    let mut out = Vec::new();
    let mut cur = String::new();
    let flush = |cur: &mut String, out: &mut Vec<String>| {
        if !cur.trim().is_empty() {
            out.push(cur.trim_end().to_string());
        }
        cur.clear();
    };
    for line in text.lines() {
        let mut line = line;
        while line.chars().count() > max {
            flush(&mut cur, &mut out);
            let head: String = line.chars().take(max).collect();
            let cut = head.rfind(' ').filter(|i| *i > max / 2).unwrap_or(head.len());
            out.push(head[..cut].trim_end().to_string());
            line = line[cut..].trim_start();
        }
        if cur.chars().count() + line.chars().count() + 1 > max {
            flush(&mut cur, &mut out);
        }
        if !cur.is_empty() {
            cur.push('\n');
        }
        cur.push_str(line);
    }
    flush(&mut cur, &mut out);
    out
}

/// Links to this machine mean nothing in Slack.
pub fn strip_local_links(text: &str) -> String {
    text.split(' ')
        .map(|w| {
            let bare = w.trim_start_matches(['<', '(']);
            let local = ["http://localhost", "https://localhost", "http://127.0.0.1", "https://127.0.0.1", "http://0.0.0.0", "http://[::1]"].iter().any(|p| bare.starts_with(p));
            if local { "(local link removed)" } else { w }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Slack treats `&`, `<` and `>` in message text as markup.
pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// What goes into the thread when a turn ends.
pub fn report_text(summary: &str, pr_url: Option<&str>, failure: Option<&str>) -> String {
    let clip = crate::report::clip;
    let body = match failure {
        Some(f) => format!("That did not work: {}", clip(f, 300)),
        None => clip(summary, REPORT_CHARS),
    };
    let mut text = escape(&strip_local_links(&body));
    if let Some(url) = pr_url.filter(|u| !u.is_empty()) {
        text.push_str(&format!("\nPull request: {url}"));
    }
    text
}

pub fn title_of(task: &str) -> String {
    let line = task.trim().lines().next().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > 48 { format!("{}...", line.chars().take(45).collect::<String>().trim_end()) } else { line }
}

/// Slack redelivers events it thinks were not acknowledged in time; remember the last few.
#[derive(Default)]
pub struct Seen(VecDeque<String>);

impl Seen {
    pub fn first_time(&mut self, key: &str) -> bool {
        if self.0.iter().any(|k| k == key) {
            return false;
        }
        self.0.push_back(key.to_string());
        if self.0.len() > 200 {
            self.0.pop_front();
        }
        true
    }
}

// ---------------------------------------------------------------- web api

#[derive(Debug, Clone)]
pub struct AuthInfo {
    pub user_id: String,
    pub user: String,
    pub team: String,
}

async fn call(token: &str, method: &str, body: Value) -> Result<Value, String> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().map_err(err)?;
    let reply = client
        .post(format!("{}/{method}", api_base()))
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Could not reach Slack: {e}"))?;
    let v: Value = reply.json().await.map_err(|_| "Slack answered with something unexpected".to_string())?;
    if v["ok"].as_bool() == Some(true) { Ok(v) } else { Err(explain(v["error"].as_str().unwrap_or("unknown_error"))) }
}

/// Slack answers with a bare code; say what to do about it.
fn explain(code: &str) -> String {
    let fix = match code {
        "invalid_auth" | "not_authed" | "token_revoked" | "token_expired" | "account_inactive" | "not_allowed_token_type" => "Paste a new token in Settings > Integrations.",
        "missing_scope" => "Add the scopes listed in Settings > Integrations, reinstall the Slack app, then paste its new token.",
        "not_in_channel" | "channel_not_found" | "is_archived" => "Invite the Slack app to that channel.",
        _ => return format!("Slack returned an error: {code}"),
    };
    format!("Slack refused the request ({code}). {fix}")
}

pub async fn auth_test(bot: &str) -> Result<AuthInfo, String> {
    let v = call(bot, "auth.test", json!({})).await?;
    let t = |k: &str| v[k].as_str().unwrap_or_default().to_string();
    Ok(AuthInfo { user_id: t("user_id"), user: t("user"), team: t("team") })
}

async fn try_post(bot: &str, channel: &str, thread_ts: &str, text: &str) -> Result<(), String> {
    for chunk in chunk_message(text, CHUNK) {
        let body = json!({ "channel": channel, "thread_ts": thread_ts, "text": chunk, "unfurl_links": false, "unfurl_media": false });
        call(bot, "chat.postMessage", body).await?;
    }
    Ok(())
}

/// For replies inside Slack, where there is nowhere else to say that posting failed.
async fn post(bot: &str, channel: &str, thread_ts: &str, text: &str) {
    if let Err(e) = try_post(bot, channel, thread_ts, text).await {
        eprintln!("slack: could not post to {channel}: {e}");
    }
}

// ---------------------------------------------------------------- runtime

struct Runtime {
    running: Option<(String, tauri::async_runtime::JoinHandle<()>)>,
    status: String,
}

fn runtime() -> &'static Mutex<Runtime> {
    static RT: OnceLock<Mutex<Runtime>> = OnceLock::new();
    RT.get_or_init(|| Mutex::new(Runtime { running: None, status: "off".into() }))
}

fn set_status(s: impl Into<String>) {
    crate::relock(runtime()).status = s.into();
}

pub fn status() -> String {
    crate::relock(runtime()).status.clone()
}

/// Starts, restarts or stops the Socket Mode client to match Settings and the stored tokens.
pub async fn apply(app: &AppHandle, state: &AppState) {
    use crate::integrations::{get, SLACK_APP_KEY, SLACK_BOT_KEY};
    let enabled = state.settings().slack_enabled;
    let (bot, appt) = (get(state, SLACK_BOT_KEY), get(state, SLACK_APP_KEY));
    let want = match (enabled, bot, appt) {
        (true, Some(b), Some(a)) => Some((b, a)),
        _ => None,
    };
    let mut rt = crate::relock(runtime());
    let key = want.as_ref().map(|(b, a)| format!("{b}|{a}"));
    if rt.running.as_ref().map(|(k, _)| k) == key.as_ref() && (key.is_some() || rt.running.is_none()) {
        if key.is_none() {
            rt.status = if enabled { "error: add both Slack tokens".into() } else { "off".into() };
        }
        return;
    }
    if let Some((_, handle)) = rt.running.take() {
        handle.abort();
    }
    match (want, key) {
        (Some((bot, appt)), Some(key)) => {
            rt.status = "connecting".into();
            let (app, state) = (app.clone(), state.clone());
            rt.running = Some((key, tauri::async_runtime::spawn(run(app, state, bot, appt))));
        }
        _ => rt.status = if enabled { "error: add both Slack tokens".into() } else { "off".into() },
    }
}

async fn run(app: AppHandle, state: AppState, bot: String, appt: String) {
    let mut backoff = 1u64;
    loop {
        set_status("connecting");
        match session(&app, &state, &bot, &appt, &mut backoff).await {
            Ok(()) => {}
            Err(e) => set_status(format!("error: {e}")),
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(60);
    }
}

fn host_of(url: &str) -> Option<(String, u16)> {
    let rest = url.strip_prefix("wss://")?;
    let authority = rest.split(['/', '?']).next()?;
    match authority.split_once(':') {
        Some((h, p)) => Some((h.to_string(), p.parse().ok()?)),
        None => Some((authority.to_string(), 443)),
    }
}

fn tls() -> tokio_rustls::TlsConnector {
    use tokio_rustls::rustls;
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("rustls protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    tokio_rustls::TlsConnector::from(Arc::new(config))
}

/// One connection. Ok = Slack or the network ended it cleanly (reconnect); Err = could not connect.
async fn session(app: &AppHandle, state: &AppState, bot: &str, appt: &str, backoff: &mut u64) -> Result<(), String> {
    let me = auth_test(bot).await?;
    let opened = call(appt, "apps.connections.open", json!({})).await.map_err(|e| format!("apps.connections.open: {e}"))?;
    let url = opened["url"].as_str().ok_or("Slack gave no socket url")?.to_string();
    if url.starts_with("ws://") && test_api_url().is_some() {
        let authority = plain_authority(&url).ok_or("unexpected socket url")?;
        let tcp = tokio::net::TcpStream::connect(authority.as_str()).await.map_err(|e| format!("could not connect: {e}"))?;
        let (ws, _) = tokio_tungstenite::client_async(url.as_str(), tcp).await.map_err(|e| format!("WebSocket failed: {e}"))?;
        return pump(app, state, bot, &me, ws, backoff).await;
    }
    let (host, port) = host_of(&url).ok_or("unexpected socket url")?;
    let tcp = tokio::net::TcpStream::connect((host.as_str(), port)).await.map_err(|e| format!("could not connect: {e}"))?;
    let name = tokio_rustls::rustls::pki_types::ServerName::try_from(host.clone()).map_err(|_| "bad socket host".to_string())?;
    let stream = tls().connect(name, tcp).await.map_err(|e| format!("TLS failed: {e}"))?;
    let (ws, _) = tokio_tungstenite::client_async(url.as_str(), stream).await.map_err(|e| format!("WebSocket failed: {e}"))?;
    pump(app, state, bot, &me, ws, backoff).await
}

/// `host:port` of a plain `ws://` URL (test hook only).
fn plain_authority(url: &str) -> Option<String> {
    let authority = url.strip_prefix("ws://")?.split(['/', '?']).next()?;
    (!authority.is_empty()).then(|| authority.to_string())
}

/// Reads envelopes until the socket ends; shared by the TLS socket and the test hook's plain one.
async fn pump<S>(app: &AppHandle, state: &AppState, bot: &str, me: &AuthInfo, mut ws: tokio_tungstenite::WebSocketStream<S>, backoff: &mut u64) -> Result<(), String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut seen = Seen::default();
    loop {
        let next = tokio::time::timeout(Duration::from_secs(120), ws.next()).await;
        let msg = match next {
            Err(_) => return Ok(()),
            Ok(None) | Ok(Some(Err(_))) => return Ok(()),
            Ok(Some(Ok(m))) => m,
        };
        let text = match msg {
            Message::Text(t) => t.as_str().to_string(),
            Message::Close(_) => return Ok(()),
            _ => continue,
        };
        let Ok(env) = serde_json::from_str::<Value>(&text) else { continue };
        let s = state.settings();
        let policy = Policy { bot_user: me.user_id.clone(), channels: s.slack_channels, users: s.slack_users };
        let handled = handle_envelope(&env, &policy);
        if let Some(ack) = &handled.ack {
            if ws.send(Message::text(ack.to_string())).await.is_err() {
                return Ok(());
            }
        }
        if handled.connected {
            set_status("connected");
            *backoff = 1;
        }
        if handled.reconnect {
            return Ok(());
        }
        if let Some(inc) = handled.incoming {
            if seen.first_time(&format!("{}:{}", inc.channel, inc.ts)) {
                tokio::spawn(process(app.clone(), state.clone(), bot.to_string(), me.user_id.clone(), inc));
            }
        }
    }
}

fn default_model(state: &AppState, agent: &str) -> Option<String> {
    let s = state.settings();
    let m = if agent == "codex" { s.default_model_codex } else { s.default_model_claude };
    (!m.is_empty()).then_some(m)
}

async fn process(app: AppHandle, state: AppState, bot: String, bot_user: String, inc: Incoming) {
    let root = inc.root().to_string();
    let existing = state.db().slack_thread(&inc.channel, &root);
    let existing = existing.ok().flatten();
    let text = clean_text(&inc.text, &bot_user);
    // A thread Orbit already knows continues its workspace, for the person who started it.
    if let Some((ws_id, owner)) = existing {
        if owner != inc.user || text.is_empty() {
            return;
        }
        let ws = state.db().workspace(&ws_id);
        let Ok(ws) = ws else {
            post(&bot, &inc.channel, &root, "That workspace is gone. Start a new task with `in <repo> <task>`.").await;
            return;
        };
        match crate::send_slack(&app, &state, &ws_id, text) {
            Ok(()) => post(&bot, &inc.channel, &root, &format!("Sent to {}.", escape(&ws.name))).await,
            Err(e) => post(&bot, &inc.channel, &root, &format!("Could not send that: {}", escape(&crate::report::clip(&e.to_string(), 200)))).await,
        }
        return;
    }
    if inc.kind == Kind::Reply {
        return;
    }
    let cmd = parse_command(&text);
    if cmd.task.is_empty() {
        post(&bot, &inc.channel, &root, "Tell me what to do, like `in <repo> fix the flaky login test`.").await;
        return;
    }
    let repos = state.db().repos();
    let repos = repos.unwrap_or_default();
    let repo_id = match choose_repo(cmd.repo.as_deref(), &repos) {
        RepoChoice::One(id) => id,
        RepoChoice::NoRepos => return post(&bot, &inc.channel, &root, "Orbit has no repositories yet. Add one in the app first.").await,
        RepoChoice::Ambiguous(names) => return post(&bot, &inc.channel, &root, &ask_repo(&names, cmd.repo.as_deref())).await,
    };
    let settings = state.settings();
    let agent = settings.default_agent.clone();
    let args = NewWorkspaceArgs {
        repo_id, name: title_of(&cmd.task), model: default_model(&state, &agent), agent, issue_number: None, profile: None,
        routine_id: None, branch_prefix: None, start_ref: None, attempt_group: None,
        branch_suffix: None, branch: None, existing_branch: false, effort: None,
    };
    let ws = match crate::create_workspace_inner(&app, &state, args).await {
        Ok(ws) => ws,
        Err(e) => return post(&bot, &inc.channel, &root, &format!("Could not start a workspace: {}", escape(&crate::report::clip(&e, 300)))).await,
    };
    // The mapping first: a quick turn can end before the reply below is out.
    let _ = state.db().slack_thread_add(&inc.channel, &root, &ws.id, &inc.user);
    post(&bot, &inc.channel, &root, &format!("Started {}", escape(&ws.name))).await;
    if let Err(e) = crate::send_slack(&app, &state, &ws.id, cmd.task) {
        post(&bot, &inc.channel, &root, &format!("Could not send the task: {}", escape(&crate::report::clip(&e.to_string(), 200)))).await;
    }
}

/// `on_agent_event` calls this when a turn ends; workspaces not started from Slack are ignored.
pub fn on_turn_finished(app: &AppHandle, state: &AppState, ws_id: &str, is_error: bool, error: Option<&str>, interrupted: bool) {
    let thread = state.db().slack_thread_for_workspace(ws_id);
    let Some((channel, thread_ts)) = thread.ok().flatten() else { return };
    let Some(bot) = crate::integrations::get(state, crate::integrations::SLACK_BOT_KEY) else { return };
    let (app, state, ws_id, error) = (app.clone(), state.clone(), ws_id.to_string(), error.map(String::from));
    tauri::async_runtime::spawn(async move {
        let failure = if interrupted {
            Some("Stopped before finishing. Reply here to continue.".to_string())
        } else if is_error {
            Some(error.unwrap_or_else(|| "The turn failed".into()))
        } else {
            None
        };
        let summary = if failure.is_some() { String::new() } else { summarise(&state, &ws_id).await };
        let ws = state.db().workspace(&ws_id);
        let pr = match ws {
            Ok(ws) if failure.is_none() => tauri::async_runtime::spawn_blocking(move || crate::gh::pr_status(std::path::Path::new(&ws.path), &ws.branch).ok().flatten())
                .await
                .ok()
                .flatten()
                .map(|p| p.url),
            _ => None,
        };
        let text = if let (Some(f), true) = (&failure, interrupted) { escape(f) } else { report_text(&summary, pr.as_deref(), failure.as_deref()) };
        if let Err(e) = try_post(&bot, &channel, &thread_ts, &text).await {
            crate::note_once(&app, &state, &ws_id, format!("Couldn't post the result to the Slack thread. {e}"));
        }
    });
}

/// The agent's last message(s) as a short report, written by the `TurnReport` utility task.
async fn summarise(state: &AppState, ws_id: &str) -> String {
    let events = state.db().events(ws_id).unwrap_or_default();
    let digest = crate::routines::last_assistant_texts(&events, 3);
    let last = digest.last().cloned();
    let prompt = crate::report::report_prompt("Orbit", &digest, &[]);
    let schema = crate::report::report_schema();
    let call = crate::llm::complete_json(state, crate::llm::Task::TurnReport, crate::report::REPORT_SYSTEM, &prompt, &schema);
    let modelled = crate::trunk::bounded(Duration::from_secs(90), call).await.and_then(|v| crate::report::parse_report(&v));
    let report = modelled.unwrap_or_else(|| crate::report::fallback_report(last.as_deref()));
    crate::report::report_text(&report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_token_says_how_to_fix_it() {
        assert!(explain("invalid_auth").contains("Paste a new token in Settings > Integrations"));
        assert!(explain("not_in_channel").contains("Invite"));
        assert_eq!(explain("ratelimited"), "Slack returned an error: ratelimited");
    }

    fn policy() -> Policy {
        Policy { bot_user: "UBOT".into(), channels: vec!["C1".into(), "dm".into()], users: vec![] }
    }

    fn repo(id: &str, name: &str) -> Repo {
        Repo { id: id.into(), name: name.into(), path: format!("/{name}"), base_branch: "main".into(), trusted: true }
    }

    fn event(ev: Value) -> Value {
        json!({ "type": "events_api", "envelope_id": "env-1", "payload": { "event": ev } })
    }

    #[test]
    fn plain_socket_urls_split_into_host_and_port() {
        assert_eq!(plain_authority("ws://127.0.0.1:4555/link?ticket=t"), Some("127.0.0.1:4555".into()));
        assert_eq!(plain_authority("wss://slack.com/link"), None);
        assert_eq!(plain_authority("ws:///x"), None);
    }

    #[test]
    fn allowlist_checks_channel_dm_and_user() {
        let p = policy();
        assert!(p.allows("C1", "U1", false));
        assert!(!p.allows("C2", "U1", false));
        assert!(p.allows("D9", "U1", true));
        assert!(!p.allows("D9", "U1", false), "dm entry only opens direct messages");
        let strict = Policy { users: vec!["U7".into()], ..policy() };
        assert!(strict.allows("C1", "U7", false) && !strict.allows("C1", "U1", false));
        let no_dm = Policy { channels: vec!["C1".into()], ..policy() };
        assert!(!no_dm.allows("D9", "U1", true));
    }

    #[test]
    fn mentions_in_allowed_channels_become_tasks_and_are_acked() {
        let env = event(json!({ "type": "app_mention", "channel": "C1", "user": "U1", "ts": "1.1", "text": "<@UBOT> in web fix it" }));
        let h = handle_envelope(&env, &policy());
        assert_eq!(h.ack, Some(json!({ "envelope_id": "env-1" })));
        let inc = h.incoming.unwrap();
        assert_eq!((inc.kind, inc.channel.as_str(), inc.root()), (Kind::Mention, "C1", "1.1"));
        // Not allowlisted: still acknowledged, never acted on.
        let other = event(json!({ "type": "app_mention", "channel": "C9", "user": "U1", "ts": "1.1", "text": "<@UBOT> x" }));
        let h = handle_envelope(&other, &policy());
        assert!(h.ack.is_some() && h.incoming.is_none());
    }

    #[test]
    fn direct_messages_and_thread_replies() {
        let dm = event(json!({ "type": "message", "channel": "D9", "channel_type": "im", "user": "U1", "ts": "2.2", "text": "fix it" }));
        assert_eq!(handle_envelope(&dm, &policy()).incoming.unwrap().kind, Kind::Dm);
        let reply = event(json!({ "type": "message", "channel": "C1", "channel_type": "channel", "user": "U1", "ts": "3.3", "thread_ts": "1.1", "text": "also add a test" }));
        let inc = handle_envelope(&reply, &policy()).incoming.unwrap();
        assert_eq!((inc.kind, inc.root()), (Kind::Reply, "1.1"));
        // A threaded message that mentions the bot is handled by its app_mention event, not twice.
        let both = event(json!({ "type": "message", "channel": "C1", "channel_type": "channel", "user": "U1", "ts": "3.4", "thread_ts": "1.1", "text": "<@UBOT> hi" }));
        assert!(handle_envelope(&both, &policy()).incoming.is_none());
        // Plain channel chatter outside a thread is not for us.
        let chatter = event(json!({ "type": "message", "channel": "C1", "channel_type": "channel", "user": "U1", "ts": "4.4", "text": "lunch?" }));
        assert!(handle_envelope(&chatter, &policy()).incoming.is_none());
    }

    #[test]
    fn bots_edits_and_our_own_messages_are_ignored() {
        let mine = event(json!({ "type": "message", "channel": "D9", "channel_type": "im", "user": "UBOT", "ts": "5.5", "text": "Started x" }));
        assert!(handle_envelope(&mine, &policy()).incoming.is_none());
        let bot = event(json!({ "type": "message", "channel": "D9", "channel_type": "im", "user": "U2", "bot_id": "B1", "ts": "5.6", "text": "hi" }));
        assert!(handle_envelope(&bot, &policy()).incoming.is_none());
        let edit = event(json!({ "type": "message", "subtype": "message_changed", "channel": "D9", "channel_type": "im", "user": "U1", "ts": "5.7" }));
        assert!(handle_envelope(&edit, &policy()).incoming.is_none());
    }

    #[test]
    fn control_envelopes() {
        let hello = handle_envelope(&json!({ "type": "hello", "num_connections": 1 }), &policy());
        assert!(hello.connected && hello.ack.is_none());
        let bye = handle_envelope(&json!({ "type": "disconnect", "reason": "refresh_requested" }), &policy());
        assert!(bye.reconnect);
        let other = handle_envelope(&json!({ "type": "slash_commands", "envelope_id": "e2", "payload": {} }), &policy());
        assert_eq!(other.ack, Some(json!({ "envelope_id": "e2" })));
        assert!(other.incoming.is_none());
    }

    #[test]
    fn markup_is_flattened_and_the_mention_removed() {
        assert_eq!(clean_text("<@UBOT> in web fix &amp; ship <https://x.io/a|the doc> in <#C1|dev>", "UBOT"), "in web fix & ship the doc in #dev");
        assert_eq!(clean_text("<@UBOT>   hello <@U2> <!here>", "UBOT"), "hello @U2 @here");
        assert_eq!(unescape("a &lt;b&gt; <https://x.io>"), "a <b> https://x.io");
        assert_eq!(unescape("broken <tag"), "broken <tag");
    }

    #[test]
    fn commands_extract_the_repo_hint() {
        assert_eq!(parse_command("in web fix the flaky login test"), Command { repo: Some("web".into()), task: "fix the flaky login test".into() });
        assert_eq!(parse_command("In `web`: fix it"), Command { repo: Some("web".into()), task: "fix it".into() });
        assert_eq!(parse_command("in the web repo fix it"), Command { repo: Some("web".into()), task: "fix it".into() });
        assert_eq!(parse_command("fix the flaky login test"), Command { repo: None, task: "fix the flaky login test".into() });
        // "in" as an ordinary word, or nothing after the repo, is not a hint.
        assert_eq!(parse_command("in progress"), Command { repo: None, task: "in progress".into() });
        assert_eq!(parse_command("in web"), Command { repo: None, task: "in web".into() });
        assert_eq!(parse_command("   "), Command { repo: None, task: String::new() });
    }

    #[test]
    fn repo_choice_matches_names_and_asks_when_unsure() {
        let repos = vec![repo("1", "orbit"), repo("2", "orbit-site"), repo("3", "api")];
        assert_eq!(choose_repo(Some("API"), &repos), RepoChoice::One("3".into()));
        assert_eq!(choose_repo(Some("orbit"), &repos), RepoChoice::One("1".into()), "an exact name beats a prefix");
        assert_eq!(choose_repo(Some("site"), &repos), RepoChoice::One("2".into()));
        assert_eq!(choose_repo(Some("orb"), &repos), RepoChoice::Ambiguous(vec!["orbit".into(), "orbit-site".into()]));
        assert_eq!(choose_repo(Some("zzz"), &repos), RepoChoice::Ambiguous(vec!["orbit".into(), "orbit-site".into(), "api".into()]));
        assert!(matches!(choose_repo(None, &repos), RepoChoice::Ambiguous(n) if n.len() == 3));
        assert_eq!(choose_repo(None, &repos[..1]), RepoChoice::One("1".into()));
        assert_eq!(choose_repo(None, &[]), RepoChoice::NoRepos);
        let q = ask_repo(&["a".into(), "b".into()], Some("x"));
        assert!(q.contains("\"x\"") && q.ends_with("a, b") && !q.contains("localhost"));
    }

    #[test]
    fn long_messages_are_chunked_without_losing_text() {
        assert_eq!(chunk_message("short", 100), vec!["short".to_string()]);
        assert!(chunk_message("  \n ", 100).is_empty());
        let text = (0..30).map(|i| format!("line number {i}")).collect::<Vec<_>>().join("\n");
        let parts = chunk_message(&text, 60);
        assert!(parts.len() > 1 && parts.iter().all(|p| p.chars().count() <= 60));
        assert_eq!(parts.join("\n"), text);
        let long = "word ".repeat(100);
        let parts = chunk_message(long.trim(), 40);
        assert!(parts.iter().all(|p| p.chars().count() <= 40));
        assert_eq!(parts.join(" ").split_whitespace().count(), 100);
        let solid = "x".repeat(95);
        assert_eq!(chunk_message(&solid, 40).iter().map(|p| p.len()).collect::<Vec<_>>(), vec![40, 40, 15]);
        assert!(chunk_message("héllo wörld ".repeat(10).trim(), 7).iter().map(|p| p.chars().count()).max().unwrap() <= 7);
    }

    #[test]
    fn reports_are_short_escaped_and_local_free() {
        let long = "word ".repeat(300);
        let t = report_text(&long, Some("https://github.com/o/r/pull/4"), None);
        assert!(t.lines().next().unwrap().chars().count() <= 601);
        assert!(t.ends_with("Pull request: https://github.com/o/r/pull/4"));
        let t = report_text("Preview at http://localhost:5173/x and <b>bold</b> & more", None, None);
        assert!(!t.contains("localhost") && t.contains("&lt;b&gt;") && t.contains("&amp;"));
        let f = report_text("", None, Some("The agent exited (code 1)"));
        assert!(f.starts_with("That did not work: The agent exited"));
        assert_eq!(strip_local_links("see (http://127.0.0.1:3000) now"), "see (local link removed) now");
        assert_eq!(title_of("  fix the flaky\nlogin test  "), "fix the flaky");
        assert!(title_of(&"a".repeat(100)).ends_with("..."));
    }

    #[test]
    fn redelivered_events_are_seen_once() {
        let mut seen = Seen::default();
        assert!(seen.first_time("C1:1.1"));
        assert!(!seen.first_time("C1:1.1"));
        for i in 0..250 {
            seen.first_time(&format!("k{i}"));
        }
        assert!(seen.first_time("C1:1.1"), "old keys age out");
        assert_eq!(host_of("wss://wss-primary.slack.com/link/?ticket=t"), Some(("wss-primary.slack.com".into(), 443)));
        assert_eq!(host_of("wss://h.example:8443/x"), Some(("h.example".into(), 8443)));
        assert_eq!(host_of("ws://nope"), None);
    }

    /// Live: needs SLACK_BOT_TOKEN. `cargo test -- --ignored slack_live`.
    #[tokio::test]
    #[ignore = "needs SLACK_BOT_TOKEN (xoxb) and, for the socket, SLACK_APP_TOKEN (xapp)"]
    async fn slack_live() {
        let bot = std::env::var("SLACK_BOT_TOKEN").expect("set SLACK_BOT_TOKEN");
        let me = auth_test(&bot).await.unwrap();
        assert!(!me.user_id.is_empty());
        if let Ok(appt) = std::env::var("SLACK_APP_TOKEN") {
            let opened = call(&appt, "apps.connections.open", json!({})).await.unwrap();
            assert!(opened["url"].as_str().unwrap().starts_with("wss://"));
        }
    }
}
