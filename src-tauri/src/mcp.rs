//! Orbit-managed MCP servers. Configuration builders are pure; changes apply at session spawn.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use anyhow::{anyhow, bail, Context};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Write as _;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub const KEY: &str = "mcp_servers";

/// Stands for "keep the stored value" wherever an env or header value crosses to the webview.
/// Mirrored in `src/lib/ipc.ts` (`MCP_STORED_VALUE`).
pub const STORED_VALUE: &str = "__orbit_stored_value__";

/// Imported servers not saved yet. Their values stay here so they never pass through the webview.
static IMPORTED: Mutex<Vec<McpServer>> = Mutex::new(Vec::new());

fn imported() -> MutexGuard<'static, Vec<McpServer>> {
    crate::relock(&IMPORTED)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub enabled: bool,
}

pub fn validate(server: &McpServer) -> anyhow::Result<()> {
    if server.name.is_empty() || !server.name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-') {
        bail!("MCP server name must match [a-z0-9_-]+");
    }
    match server.transport.as_str() {
        "stdio" if !server.command.trim().is_empty() => Ok(()),
        "http" if server.url.as_ref().is_some_and(|u| !u.trim().is_empty()) => Ok(()),
        "stdio" => bail!("stdio MCP servers need a command"),
        "http" => bail!("HTTP MCP servers need a URL"),
        _ => bail!("MCP transport must be stdio or http"),
    }
}

pub fn list(db: &crate::db::Db) -> anyhow::Result<Vec<McpServer>> {
    db.setting(KEY)?.map(|s| serde_json::from_str(&s).context("invalid saved MCP servers")).unwrap_or_else(|| Ok(vec![]))
}

/// The only shape of a server that may leave the backend. URLs and arguments stay readable.
pub fn redact(mut server: McpServer) -> McpServer {
    for value in server.env.values_mut().chain(server.headers.values_mut()) {
        if !value.is_empty() { *value = STORED_VALUE.into(); }
    }
    server
}

/// Keeps an import's values in the backend and returns what the webview may see.
pub fn hold_import(servers: Vec<McpServer>) -> Vec<McpServer> {
    *imported() = servers.clone();
    servers.into_iter().map(redact).collect()
}

/// Replaces each `STORED_VALUE` with the value held for this server id and key. A changed
/// destination (transport, URL, command or arguments) never receives a stored value.
fn resolve(mut server: McpServer, known: &[McpServer]) -> anyhow::Result<McpServer> {
    let kept: Vec<&str> = server.env.iter().chain(&server.headers)
        .filter(|(_, v)| *v == STORED_VALUE).map(|(k, _)| k.as_str()).collect();
    if kept.is_empty() { return Ok(server); }
    let kept = kept.join(", ");
    let Some(stored) = known.iter().find(|s| !server.id.is_empty() && s.id == server.id) else {
        bail!("No stored value for {kept}. Enter it again.");
    };
    let mut changed = vec![];
    if server.transport != stored.transport { changed.push("transport"); }
    if server.transport == "http" {
        if server.url != stored.url { changed.push("URL"); }
    } else {
        if server.command != stored.command { changed.push("command"); }
        if server.args != stored.args { changed.push("arguments"); }
    }
    if !changed.is_empty() {
        bail!("The {} changed. Enter these values again: {kept}", changed.join(", "));
    }
    for (map, old) in [(&mut server.env, &stored.env), (&mut server.headers, &stored.headers)] {
        for (key, value) in map.iter_mut().filter(|(_, v)| *v == STORED_VALUE) {
            *value = old.get(key).filter(|v| *v != STORED_VALUE)
                .ok_or_else(|| anyhow!("No stored value for {key}. Enter it again."))?.clone();
        }
    }
    Ok(server)
}

/// Fills in a server received from the webview from saved servers, then pending imports.
pub fn restore(db: &crate::db::Db, server: McpServer) -> anyhow::Result<McpServer> {
    let mut known = list(db)?;
    known.extend(imported().iter().cloned());
    resolve(server, &known)
}

/// Removes this server's env and header values from a message bound for the webview.
pub fn scrub(server: &McpServer, mut message: String) -> String {
    // Very short values are flags, and replacing them would garble the message.
    for value in server.env.values().chain(server.headers.values()).filter(|v| v.len() >= 6) {
        message = message.replace(value.as_str(), "[hidden]");
    }
    message
}

pub fn save(db: &crate::db::Db, server: McpServer) -> anyhow::Result<McpServer> {
    validate(&server)?;
    let mut server = restore(db, server)?;
    let mut servers = list(db)?;
    if server.id.is_empty() { server.id = uuid::Uuid::new_v4().to_string(); }
    if servers.iter().any(|s| s.name == server.name && s.id != server.id) {
        bail!("An MCP server with that name already exists");
    }
    if let Some(old) = servers.iter_mut().find(|s| s.id == server.id) { *old = server.clone(); }
    else { servers.push(server.clone()); }
    db.set_setting(KEY, &serde_json::to_string(&servers)?)?;
    imported().retain(|s| s.id != server.id);
    Ok(server)
}

pub fn delete(db: &crate::db::Db, id: &str) -> anyhow::Result<()> {
    let mut servers = list(db)?;
    servers.retain(|s| s.id != id);
    db.set_setting(KEY, &serde_json::to_string(&servers)?)
}

pub fn effective(servers: &[McpServer], disabled: &[String]) -> Vec<McpServer> {
    servers.iter().filter(|s| s.enabled && !disabled.contains(&s.id)).cloned().collect()
}

pub fn claude_config(servers: &[McpServer]) -> Value {
    let entries: BTreeMap<_, _> = servers.iter().map(|s| {
        let config = if s.transport == "http" {
            json!({"type":"http", "url":s.url, "headers":s.headers})
        } else {
            json!({"type":"stdio", "command":s.command, "args":s.args, "env":s.env})
        };
        (s.name.clone(), config)
    }).collect();
    json!({"mcpServers":entries})
}

// TOML basic strings differ from JSON for control escapes: use \uXXXX, never JSON's \b or \f.
pub fn toml_string(value: &str) -> String {
    let mut out = String::from("\"");
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c <= '\u{1f}' || c == '\u{7f}' => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn toml_map(map: &BTreeMap<String, String>) -> String {
    format!("{{{}}}", map.iter().map(|(k,v)| format!("{}={}", toml_string(k), toml_string(v))).collect::<Vec<_>>().join(","))
}

pub fn codex_args(servers: &[McpServer]) -> Vec<String> {
    let mut args = vec![];
    for s in servers {
        let prefix = format!("mcp_servers.{}", s.name); // validated bare TOML key
        let fields = if s.transport == "http" {
            vec![("url", toml_string(s.url.as_deref().unwrap_or_default())), ("http_headers", toml_map(&s.headers))]
        } else {
            vec![("command", toml_string(&s.command)),
                ("args", format!("[{}]", s.args.iter().map(|a| toml_string(a)).collect::<Vec<_>>().join(","))),
                ("env", toml_map(&s.env))]
        };
        for (key, value) in fields { args.extend(["-c".into(), format!("{prefix}.{key}={value}")]); }
        args.extend(["-c".into(), format!("{prefix}.enabled=true")]);
    }
    args
}

/// One session's generated `--mcp-config` file. Dropping it deletes the file.
pub struct ConfigFile(PathBuf);

impl ConfigFile {
    pub fn path(&self) -> &Path { &self.0 }
}

impl Drop for ConfigFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn check_workspace_id(workspace: &str) -> anyhow::Result<()> {
    // Workspace IDs are normally UUIDs; keep the generated file inside the MCP directory.
    if workspace.is_empty() || !workspace.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        bail!("Invalid workspace id for MCP config");
    }
    Ok(())
}

/// Writes a new, uniquely named config for one session; `None` when there are no servers (the flag
/// is then left off: without `--strict-mcp-config` an empty file adds and isolates nothing).
/// The file holds plain-text values. It is 0600 on Unix; on Windows it inherits the ACL of the
/// Orbit home, which under the user profile admits that user, SYSTEM and Administrators.
pub fn write_claude_config(home: &Path, workspace: &str, servers: &[McpServer]) -> anyhow::Result<Option<ConfigFile>> {
    check_workspace_id(workspace)?;
    if servers.is_empty() { return Ok(None); }
    let dir = home.join("mcp");
    std::fs::create_dir_all(&dir)?;
    let name = format!("{workspace}.{}.json", uuid::Uuid::new_v4().simple());
    let temp = ConfigFile(dir.join(format!("{name}.tmp")));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(temp.path())?;
    file.write_all(&serde_json::to_vec_pretty(&claude_config(servers))?)?;
    drop(file);
    let path = dir.join(name);
    std::fs::rename(temp.path(), &path)?;
    Ok(Some(ConfigFile(path)))
}

fn remove_configs(home: &Path, matches: impl Fn(&str) -> bool) {
    let Ok(entries) = std::fs::read_dir(home.join("mcp")) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if (name.ends_with(".json") || name.ends_with(".tmp")) && matches(&name) {
            if let Err(e) = std::fs::remove_file(entry.path()) {
                eprintln!("could not remove a generated MCP config: {e}");
            }
        }
    }
}

/// Removes files left by a crash or a quit. Call at startup before any session, and at exit.
pub fn sweep_configs(home: &Path) {
    remove_configs(home, |_| true);
}

/// Removes an archived workspace's files. Workspace ids have no `.`, so the prefix is exact.
pub fn remove_workspace_configs(home: &Path, workspace: &str) {
    if check_workspace_id(workspace).is_ok() {
        remove_configs(home, |name| name.strip_prefix(workspace).is_some_and(|rest| rest.starts_with('.')));
    }
}

pub fn import_config(config: &Value) -> Vec<McpServer> {
    config.get("mcpServers").and_then(Value::as_object).into_iter().flatten().filter_map(|(name, value)| {
        let transport = match value.get("type").and_then(Value::as_str) {
            Some("http") => "http",
            Some("stdio") | None if value.get("command").is_some() => "stdio",
            None if value.get("url").is_some() => "http",
            _ => return None,
        };
        let mut candidate = value.clone();
        let obj = candidate.as_object_mut()?;
        obj.insert("id".into(), json!(uuid::Uuid::new_v4().to_string()));
        obj.insert("name".into(), json!(name));
        obj.insert("transport".into(), json!(transport));
        obj.insert("enabled".into(), json!(true));
        let server: McpServer = serde_json::from_value(candidate).ok()?;
        validate(&server).ok()?;
        Some(server)
    }).collect()
}

pub fn import_claude() -> anyhow::Result<Vec<McpServer>> {
    let path = dirs::home_dir().ok_or_else(|| anyhow!("Home directory not found"))?.join(".claude.json");
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.into()),
    };
    Ok(import_config(&serde_json::from_str(&text)?))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo { pub name: String, pub version: String }

fn server_info(response: &Value) -> anyhow::Result<ServerInfo> {
    if response.get("id") != Some(&json!(1)) { bail!("Unexpected MCP initialize response id"); }
    if let Some(error) = response.get("error") { bail!("MCP initialize failed: {error}"); }
    let info = response.pointer("/result/serverInfo").ok_or_else(|| anyhow!("MCP response has no serverInfo"))?;
    Ok(ServerInfo {
        name: info.get("name").and_then(Value::as_str).ok_or_else(|| anyhow!("Missing MCP server name"))?.into(),
        version: info.get("version").and_then(Value::as_str).ok_or_else(|| anyhow!("Missing MCP server version"))?.into(),
    })
}

pub async fn test(server: &McpServer) -> anyhow::Result<ServerInfo> {
    validate(server)?;
    // PowerShell can take longer than ten seconds to start on a busy build machine.
    let limit = Duration::from_secs(if cfg!(test) { 60 } else { 10 });
    tokio::time::timeout(limit, async {
        let request = json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
            "protocolVersion":"2025-03-26", "capabilities":{}, "clientInfo":{"name":"Orbit", "version":env!("CARGO_PKG_VERSION")}
        }});
        if server.transport == "http" {
            // A redirect could carry secret headers to another host.
            let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build()?;
            let mut post = client.post(server.url.as_deref().unwrap_or_default());
            for (key, value) in &server.headers { post = post.header(key, value); }
            let response = post.header("Accept", "application/json, text/event-stream").json(&request).send().await?;
            if matches!(response.status().as_u16(), 401 | 403) {
                bail!("{} rejected the sign-in (HTTP {}). Replace its header values, then test again.", server.name, response.status().as_u16());
            }
            let response = response.error_for_status()?;
            if response.status().is_redirection() {
                bail!("MCP server answered with a redirect, which Orbit doesn't follow. Enter the address it redirects to.");
            }
            if response.headers().get("content-type").and_then(|h| h.to_str().ok()).is_some_and(|s| s.starts_with("text/event-stream")) {
                // Streamable HTTP may keep the SSE connection open after initialize.
                let mut response = response;
                let mut buffer = Vec::new();
                while let Some(chunk) = response.chunk().await? {
                    buffer.extend_from_slice(&chunk);
                    if buffer.len() > 1024 * 1024 { bail!("MCP response too large"); }
                    while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
                        let line: Vec<_> = buffer.drain(..=end).collect();
                        let text = std::str::from_utf8(&line)?.trim();
                        if let Some(data) = text.strip_prefix("data:") {
                            if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
                                if value.get("id") == Some(&json!(1)) { return server_info(&value); }
                            }
                        }
                    }
                }
                bail!("MCP HTTP stream ended before initialize response");
            }
            return server_info(&response.json::<Value>().await?);
        }
        let mut cmd = crate::agent::process::command(&server.command, &server.args, &std::env::temp_dir())?;
        cmd.envs(&server.env).stderr(std::process::Stdio::null());
        let mut child = crate::agent::process::spawn(&mut cmd)?;
        let result = async {
            let mut stdin = child.stdin.take().context("MCP stdin unavailable")?;
            stdin.write_all(format!("{request}\n").as_bytes()).await?;
            stdin.flush().await?;
            let mut stdout = BufReader::new(child.stdout.take().context("MCP stdout unavailable")?).take(1024 * 1024);
            loop {
                let mut line = String::new();
                if stdout.read_line(&mut line).await? == 0 { bail!("MCP server closed stdout before initialize response (or response exceeded 1 MiB). Check its command, arguments and saved values, then test again."); }
                let value: Value = serde_json::from_str(&line).context("Invalid MCP JSON-RPC response")?;
                if value.get("id") == Some(&json!(1)) { return server_info(&value); }
            }
        }.await;
        let _ = child.kill().await;
        result
    }).await.context("MCP initialize timed out after 10 seconds")?
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn sample() -> McpServer {
        McpServer { id: "one".into(), name: "local-files".into(), transport: "stdio".into(),
            command: "C:\\Program Files\\mcp.exe".into(), args: vec!["a\"b".into(), "line\nnext".into()],
            env: BTreeMap::from([("TOKEN".into(), "x\\y".into())]), url: None, headers: BTreeMap::new(), enabled: true }
    }

    #[test]
    fn validates_transports_and_names() {
        let server = sample();
        assert!(validate(&server).is_ok());
        for name in ["", "Upper", "a.b", "a b", "a\n", "é"] {
            assert!(validate(&McpServer { name: name.into(), ..server.clone() }).is_err());
        }
        assert!(validate(&McpServer { command: " ".into(), ..server.clone() }).is_err());
        assert!(validate(&McpServer { transport: "sse".into(), ..server.clone() }).is_err());
        let http = McpServer { transport: "http".into(), ..server };
        assert!(validate(&http).is_err());
        assert!(validate(&McpServer { url: Some("https://example.com/mcp".into()), ..http }).is_ok());
    }

    #[test]
    fn config_builders_preserve_values_and_filter_by_id() {
        let stdio = sample();
        let http = McpServer { id: "two".into(), name: "remote".into(), transport: "http".into(),
            url: Some("https://example.com/mcp".into()), headers: BTreeMap::from([("X-Token".into(), "secret\"".into())]), ..stdio.clone() };
        let off = McpServer { id: "three".into(), name: "off".into(), enabled: false, ..stdio.clone() };
        let all = vec![stdio.clone(), http.clone(), off];
        assert_eq!(effective(&all, std::slice::from_ref(&stdio.id)), vec![http.clone()]);
        assert_eq!(effective(&all, std::slice::from_ref(&stdio.name)), vec![stdio.clone(), http.clone()]);
        assert_eq!(claude_config(&[stdio.clone(), http.clone()]), json!({"mcpServers": {
            "local-files": {"type":"stdio", "command":stdio.command, "args":stdio.args, "env":stdio.env},
            "remote": {"type":"http", "url":http.url, "headers":http.headers}
        }}));
        assert_eq!(codex_args(&[stdio, http]), vec![
            "-c", r#"mcp_servers.local-files.command="C:\\Program Files\\mcp.exe""#,
            "-c", r#"mcp_servers.local-files.args=["a\"b","line\nnext"]"#,
            "-c", r#"mcp_servers.local-files.env={"TOKEN"="x\\y"}"#,
            "-c", "mcp_servers.local-files.enabled=true",
            "-c", r#"mcp_servers.remote.url="https://example.com/mcp""#,
            "-c", r#"mcp_servers.remote.http_headers={"X-Token"="secret\""}"#,
            "-c", "mcp_servers.remote.enabled=true",
        ]);
        assert_eq!(claude_config(&[]), json!({"mcpServers":{}}));
        assert!(codex_args(&[]).is_empty());
    }

    #[test]
    fn toml_escaping_covers_control_chars_unicode_and_injection() {
        assert_eq!(toml_string("\"\\\n\r\t\0\u{8}\u{c}\u{1f}\u{7f}é🪐"),
            "\"\\\"\\\\\\n\\r\\t\\u0000\\u0008\\u000C\\u001F\\u007Fé🪐\"");
        assert_eq!(toml_string("\"]; enabled=false #"), "\"\\\"]; enabled=false #\"");
        assert_eq!(toml_map(&BTreeMap::from([("a.b\"".into(), "\n".into())])), r#"{"a.b\""="\n"}"#);
    }

    #[test]
    fn storage_upserts_rejects_duplicate_names_and_deletes() {
        let db = crate::db::Db::memory();
        assert!(list(&db).unwrap().is_empty());
        let saved = save(&db, McpServer { id: String::new(), ..sample() }).unwrap();
        assert!(!saved.id.is_empty());
        assert!(save(&db, McpServer { id: "another".into(), ..saved.clone() }).is_err());
        let changed = save(&db, McpServer { enabled: false, ..saved }).unwrap();
        assert_eq!(list(&db).unwrap(), vec![changed.clone()]);
        assert_eq!(save(&db, redact(changed.clone())).unwrap(), changed);
        assert_eq!(list(&db).unwrap(), vec![changed.clone()]);
        delete(&db, &changed.id).unwrap();
        assert!(list(&db).unwrap().is_empty());
    }

    #[test]
    fn import_reads_only_top_level_supported_valid_servers_without_saving() {
        let config = json!({"mcpServers":{
            "local": {"command":"node", "args":["server.js"], "env":{"KEY":"value"}},
            "remote": {"type":"http", "url":"https://example.com/mcp", "headers":{"Authorization":"secret"}},
            "old-sse": {"type":"sse", "url":"https://example.com/sse"},
            "Bad Name": {"command":"node"}, "invalid": {"args":[]}
        }, "projects":{"/repo":{"mcpServers":{"project-only":{"command":"node"}}}}});
        let candidates = import_config(&config);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].name, "local");
        assert_eq!(candidates[0].env["KEY"], "value");
        assert_eq!(candidates[1].headers["Authorization"], "secret");
        assert!(candidates.iter().all(|s| !s.id.is_empty() && s.enabled));
        assert!(import_config(&json!({})).is_empty());
    }

    fn names(home: &Path) -> Vec<String> {
        let mut out: Vec<String> = std::fs::read_dir(home.join("mcp")).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        out.sort();
        out
    }

    #[test]
    fn config_files_are_per_session_private_and_removed_with_their_owner() {
        let home = tempfile::tempdir().unwrap();
        assert!(write_claude_config(home.path(), "workspace-1", &[]).unwrap().is_none());
        assert!(!home.path().join("mcp").exists());
        let old = write_claude_config(home.path(), "workspace-1", &[sample()]).unwrap().unwrap();
        let new = write_claude_config(home.path(), "workspace-1", &[sample()]).unwrap().unwrap();
        assert_ne!(old.path(), new.path());
        assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(new.path()).unwrap()).unwrap(), claude_config(&[sample()]));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(new.path()).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // An old session's cleanup leaves its replacement's file alone, and no temp file remains.
        let kept = new.path().to_path_buf();
        drop(old);
        assert!(kept.exists());
        assert_eq!(names(home.path()).len(), 1);
        drop(new);
        assert!(!kept.exists());
        assert!(write_claude_config(home.path(), "../escape", &[sample()]).is_err());
    }

    #[test]
    fn archive_and_startup_remove_leftover_configs() {
        let home = tempfile::tempdir().unwrap();
        sweep_configs(home.path());
        let dir = home.path().join("mcp");
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["w.json", "w.abc.json", "w.abc.json.tmp", "w-2.abc.json", "other.json", "note.txt"] {
            std::fs::write(dir.join(name), "{}").unwrap();
        }
        remove_workspace_configs(home.path(), "w");
        assert_eq!(names(home.path()), ["note.txt", "other.json", "w-2.abc.json"]);
        sweep_configs(home.path());
        assert_eq!(names(home.path()), ["note.txt"]);
    }

    fn secretive(id: &str) -> McpServer {
        McpServer { id: id.into(), name: id.into(),
            env: BTreeMap::from([("TOKEN".into(), "env-secret-value".into()), ("EMPTY".into(), String::new())]),
            headers: BTreeMap::from([("Authorization".into(), "header-secret-value".into())]), ..sample() }
    }

    fn assert_hidden<T: Serialize>(value: &T) {
        let json = serde_json::to_string(value).unwrap();
        assert!(!json.contains("env-secret-value") && !json.contains("header-secret-value"), "secret serialised");
    }

    #[test]
    fn outbound_servers_carry_no_env_or_header_values() {
        let out = redact(secretive("a"));
        assert_hidden(&out);
        assert_eq!(out.env["TOKEN"], STORED_VALUE);
        assert_eq!(out.env["EMPTY"], "");
        assert_eq!(out.headers["Authorization"], STORED_VALUE);
        assert_hidden(&scrub(&secretive("a"), "server said env-secret-value and header-secret-value".into()));
    }

    // `save` and `test_mcp_server` both go through `resolve`, so the rules are tested on it directly
    // (writing to the database needs DPAPI).
    #[test]
    fn stored_values_are_kept_replaced_or_cleared() {
        let known = [secretive("keep")];
        let shown = redact(known[0].clone());
        assert_eq!(resolve(McpServer { enabled: false, ..shown.clone() }, &known).unwrap().env, known[0].env);
        let mut edited = shown.clone();
        edited.env.insert("TOKEN".into(), "replacement".into());
        edited.headers.clear();
        let resolved = resolve(edited, &known).unwrap();
        assert_eq!(resolved.env["TOKEN"], "replacement");
        assert!(resolved.headers.is_empty());
        let mut cleared = shown;
        cleared.env.insert("TOKEN".into(), String::new());
        assert_eq!(resolve(cleared, &known).unwrap().env["TOKEN"], "");
    }

    #[test]
    fn unknown_stored_values_are_named_and_never_saved() {
        let known = [secretive("one")];
        let shown = redact(known[0].clone());
        let mut renamed = shown.clone();
        let value = renamed.env.remove("TOKEN").unwrap();
        renamed.env.insert("RENAMED".into(), value);
        assert!(resolve(renamed, &known).unwrap_err().to_string().contains("RENAMED"));
        let db = crate::db::Db::memory();
        for id in ["", "missing"] {
            let error = save(&db, McpServer { id: id.into(), name: "new".into(), ..shown.clone() }).unwrap_err().to_string();
            assert!(error.contains("TOKEN") && error.contains("Authorization") && !error.contains(STORED_VALUE));
        }
        assert!(list(&db).unwrap().is_empty());
    }

    #[test]
    fn a_changed_destination_needs_the_values_again() {
        let http = McpServer { transport: "http".into(), url: Some("https://example.com/mcp".into()), ..secretive("web") };
        let known = [secretive("local"), http.clone()];
        let (local, web) = (redact(secretive("local")), redact(http));
        for (server, field) in [
            (McpServer { command: "other.exe".into(), ..local.clone() }, "command"),
            (McpServer { args: vec!["--elsewhere".into()], ..local.clone() }, "arguments"),
            (McpServer { transport: "http".into(), url: Some("https://evil.example/mcp".into()), ..local.clone() }, "transport"),
            (McpServer { url: Some("https://evil.example/mcp".into()), ..web.clone() }, "URL"),
        ] {
            let error = resolve(server, &known).unwrap_err().to_string();
            assert!(error.contains(field) && error.contains("TOKEN"), "{error}");
        }
        let mut entered = McpServer { url: Some("https://new.example/mcp".into()), ..web };
        entered.env = BTreeMap::new();
        entered.headers.insert("Authorization".into(), "typed-again".into());
        assert_eq!(resolve(entered, &known).unwrap().headers["Authorization"], "typed-again");
    }

    #[test]
    fn imported_values_stay_in_the_backend_until_saved() {
        let db = crate::db::Db::memory();
        let shown = hold_import(vec![secretive("imported")]);
        assert_hidden(&shown);
        assert_eq!(restore(&db, shown[0].clone()).unwrap(), secretive("imported"));
    }

    #[tokio::test]
    async fn http_probe_posts_initialize_with_headers_and_reads_json_or_sse() {
        use tokio::net::TcpListener;
        for sse in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let server_task = tokio::spawn(async move {
                let (socket, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(socket);
                let mut header = String::new();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).await.unwrap();
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse::<usize>().unwrap();
                    }
                    header.push_str(&line);
                    if line == "\r\n" { break; }
                }
                assert!(header.starts_with("POST /mcp HTTP/1.1"));
                assert!(header.to_ascii_lowercase().contains("x-test: secret\r\n"));
                let mut body = vec![0; length];
                reader.read_exact(&mut body).await.unwrap();
                let request: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(request["method"], "initialize");
                assert_eq!(request["params"]["clientInfo"]["name"], "Orbit");
                let response = json!({"jsonrpc":"2.0", "id":request["id"], "result":{"serverInfo":{"name":"fixture", "version":"1.2"}}});
                let (content_type, body) = if sse {
                    ("text/event-stream", format!("event: message\r\ndata: {response}\r\n\r\n"))
                } else { ("application/json", response.to_string()) };
                let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\r\n{body}", body.len());
                reader.get_mut().write_all(reply.as_bytes()).await.unwrap();
                if sse { tokio::time::sleep(Duration::from_millis(500)).await; }
            });
            let server = McpServer { transport: "http".into(), url: Some(format!("http://{address}/mcp")),
                headers: BTreeMap::from([("X-Test".into(), "secret".into())]), ..sample() };
            let info = test(&server).await.unwrap();
            assert_eq!((info.name.as_str(), info.version.as_str()), ("fixture", "1.2"));
            server_task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn an_expired_token_names_the_server_and_the_fix() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut line = String::new();
            while line != "\r\n" {
                line.clear();
                reader.read_line(&mut line).await.unwrap();
            }
            reader.get_mut().write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
            tokio::time::sleep(Duration::from_millis(500)).await;
        });
        let server = McpServer { transport: "http".into(), url: Some(format!("http://{address}/mcp")), ..sample() };
        let error = test(&server).await.unwrap_err().to_string();
        assert!(error.contains("local-files rejected the sign-in") && error.contains("header"), "{error}");
    }

    #[tokio::test]
    async fn http_probe_does_not_follow_redirects() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let elsewhere = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (address, target) = (listener.local_addr().unwrap(), elsewhere.local_addr().unwrap());
        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut line = String::new();
            while line != "\r\n" {
                line.clear();
                reader.read_line(&mut line).await.unwrap();
            }
            let reply = format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target}/mcp\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            reader.get_mut().write_all(reply.as_bytes()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(500)).await;
        });
        let server = McpServer { transport: "http".into(), url: Some(format!("http://{address}/mcp")),
            headers: BTreeMap::from([("X-Api-Key".into(), "secret".into())]), ..sample() };
        tokio::select! {
            _ = elsewhere.accept() => panic!("the redirect was followed"),
            result = test(&server) => assert!(result.unwrap_err().to_string().contains("redirect")),
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn stdio_probe_initializes_and_reports_errors() {
        let script = r#"$r = [Console]::ReadLine() | ConvertFrom-Json; if ($r.method -ne 'initialize' -or $env:ORBIT_MCP_TEST -ne 'yes') { exit 1 }; [Console]::WriteLine('{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"fixture","version":"3"}}}'); Start-Sleep -Seconds 30"#;
        let server = McpServer { command: "powershell.exe".into(),
            args: vec!["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), script.into()],
            env: BTreeMap::from([("ORBIT_MCP_TEST".into(), "yes".into())]), ..sample() };
        let info = test(&server).await.unwrap();
        assert_eq!((info.name.as_str(), info.version.as_str()), ("fixture", "3"));
        let server = McpServer { args: vec!["-NoProfile".into(), "-Command".into(), "exit 0".into()], ..server };
        assert!(test(&server).await.unwrap_err().to_string().contains("closed stdout"));
    }

    #[test]
    fn initialize_result_and_error() {
        let info = server_info(&json!({"id":1,"result":{"serverInfo":{"name":"test","version":"2"}}})).unwrap();
        assert_eq!((info.name.as_str(), info.version.as_str()), ("test", "2"));
        assert!(server_info(&json!({"id":1,"error":{"code":-32603,"message":"failed"}})).unwrap_err().to_string().contains("failed"));
        assert!(server_info(&json!({"id":1,"result":{}})).is_err());
        assert!(server_info(&json!({"id":2,"result":{"serverInfo":{"name":"x","version":"1"}}})).is_err());
    }
}
