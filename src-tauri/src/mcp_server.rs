//! Loopback-only MCP, JSON-RPC dispatch and a bounded HTTP transport.
use crate::{err, AppState, CmdResult};
use serde_json::{json, Value};
use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::{net::TcpListener, sync::oneshot};
use tokio_tungstenite::tungstenite::http::{HeaderMap, HeaderName, HeaderValue};
// The same HTTP types used by remote/server.rs (http 1.x).
use futures_util::future::BoxFuture;
use tokio_tungstenite::tungstenite::http::StatusCode;
const MAX_BODY: usize = 64 * 1024;

pub trait Backend: Send + Sync + 'static {
    fn call(&self, name: String, args: Value) -> BoxFuture<'_, Result<Value, String>>;
}
pub fn tool_schemas() -> Value {
    let tool = |name: &str, description: &str, properties: Value, required: Vec<&str>| json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false}});
    json!([
        tool(
            "list_workspaces",
            "List active Orbit workspaces, their branches and PR states.",
            json!({}),
            vec![]
        ),
        tool(
            "get_workspace",
            "Read a workspace, last assistant message and attention reason.",
            json!({"workspaceId":{"type":"string","minLength":1}}),
            vec!["workspaceId"]
        ),
        tool(
            "send_message",
            "Send a message through Orbit's normal agent send path. Starts an agent turn.",
            json!({"workspaceId":{"type":"string","minLength":1},"text":{"type":"string","minLength":1,"maxLength":16000}}),
            vec!["workspaceId", "text"]
        ),
        tool(
            "create_workspace",
            "Create a local workspace and start its prompt in a repository registered with Orbit.",
            json!({"repo":{"type":"string","minLength":1},"prompt":{"type":"string","minLength":1,"maxLength":16000},"agent":{"type":"string","enum":["claude","codex"]}}),
            vec!["repo", "prompt"]
        ),
        tool(
            "list_inbox",
            "List workspaces that need you.",
            json!({}),
            vec![]
        )
    ])
}
fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn validate_args(name: &str, args: &Value) -> Result<(), String> {
    let schemas = tool_schemas();
    let schema = schemas
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown tool")?;
    let obj = args.as_object().ok_or("arguments must be an object")?;
    for key in schema["inputSchema"]["required"].as_array().unwrap() {
        let key = key.as_str().unwrap();
        if !obj.contains_key(key) {
            return Err(format!("Missing {key}"));
        }
    }
    for (key, val) in obj {
        let prop = &schema["inputSchema"]["properties"][key];
        if prop.is_null() {
            return Err(format!("Unknown argument {key}"));
        }
        let s = val
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| format!("Invalid {key}"))?;
        if s.len() > 16000 {
            return Err(format!("{key} is too long"));
        }
        if let Some(values) = prop["enum"].as_array() {
            if !values.iter().any(|v| v == val) {
                return Err(format!("Invalid {key}"));
            }
        }
    }
    Ok(())
}
/// Pure protocol routing is independent of HTTP/Tauri; the injected backend owns tool effects.
pub async fn dispatch(backend: &dyn Backend, req: Value) -> Option<Value> {
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    if !req.is_object()
        || req["jsonrpc"] != "2.0"
        || !req["method"].is_string()
        || req
            .get("id")
            .is_some_and(|id| !id.is_string() && !id.is_number() && !id.is_null())
    {
        return Some(rpc_error(Value::Null, -32600, "Invalid Request"));
    }
    let method = req["method"].as_str().unwrap();
    // All valid notifications have no response, including unknown notification methods.
    req.get("id")?;
    if req.get("params").is_some_and(|p| !p.is_object()) {
        return Some(rpc_error(id, -32602, "Invalid params"));
    }
    let result = match method {
        "initialize" => {
            json!({"protocolVersion":"2025-03-26","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"orbit","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":tool_schemas()}),
        "tools/call" => {
            let Some(name) = req["params"]["name"].as_str() else {
                return Some(rpc_error(id, -32602, "Missing tool name"));
            };
            let args = req["params"].get("arguments").cloned().unwrap_or(json!({}));
            if let Err(e) = validate_args(name, &args) {
                return Some(rpc_error(id, -32602, &e));
            }
            match backend.call(name.into(), args).await {
                Ok(v) => json!({"content":[{"type":"text","text":v.to_string()}],"isError":false}),
                Err(e) => json!({"content":[{"type":"text","text":e}],"isError":true}),
            }
        }
        _ => return Some(rpc_error(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
pub fn authorized(auth: Option<&str>, origin: Option<&str>, token: &str) -> bool {
    let expected = format!("Bearer {token}");
    if token.is_empty() || auth != Some(expected.as_str()) {
        return false;
    }
    origin.is_none_or(|origin| {
        let Ok(url) = reqwest::Url::parse(origin) else {
            return false;
        };
        matches!(url.scheme(), "http" | "https")
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
    })
}
// One request per connection. Bounds apply before allocation; no additional HTTP crate/features.
async fn line(
    reader: &mut BufReader<tokio::net::TcpStream>,
    limit: usize,
) -> Result<String, StatusCode> {
    let mut bytes = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        if available.is_empty() {
            return Err(StatusCode::BAD_REQUEST);
        }
        let n = available
            .iter()
            .position(|b| *b == b'\n')
            .map(|n| n + 1)
            .unwrap_or(available.len());
        if bytes.len() + n > limit {
            return Err(StatusCode::REQUEST_HEADER_FIELDS_TOO_LARGE);
        }
        bytes.extend_from_slice(&available[..n]);
        reader.consume(n);
        if bytes.ends_with(b"\n") {
            break;
        }
    }
    if !bytes.ends_with(b"\r\n") {
        return Err(StatusCode::BAD_REQUEST);
    }
    bytes.truncate(bytes.len() - 2);
    String::from_utf8(bytes).map_err(|_| StatusCode::BAD_REQUEST)
}
async fn read_request(
    reader: &mut BufReader<tokio::net::TcpStream>,
    token: &str,
) -> Result<Result<Value, serde_json::Error>, StatusCode> {
    let first = line(reader, 4096).await?;
    let parts: Vec<_> = first.split(' ').collect();
    if parts.len() != 3 || parts[2] != "HTTP/1.1" {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut headers = HeaderMap::new();
    let mut total = first.len();
    loop {
        let header = line(reader, 16384 - total.min(16384)).await?;
        total += header.len() + 2;
        if header.is_empty() {
            break;
        }
        let (name, value) = header.split_once(':').ok_or(StatusCode::BAD_REQUEST)?;
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| StatusCode::BAD_REQUEST)?;
        let value = HeaderValue::from_str(value.trim()).map_err(|_| StatusCode::BAD_REQUEST)?;
        if headers.contains_key(&name) {
            return Err(StatusCode::BAD_REQUEST);
        }
        headers.insert(name, value);
    }
    let auth = headers.get("authorization").and_then(|v| v.to_str().ok());
    let origin = headers
        .get("origin")
        .map(|v| v.to_str().unwrap_or("invalid"));
    if !authorized(auth, origin, token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if parts[1] != "/mcp" {
        return Err(StatusCode::NOT_FOUND);
    }
    if parts[0] != "POST" {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    if !headers
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .is_some_and(|s| {
            s.split(';')
                .next()
                .is_some_and(|v| v.trim() == "application/json")
        })
    {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    let length = headers.get("content-length");
    let transfer = headers.get("transfer-encoding");
    if length.is_some() && transfer.is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut body = vec![];
    if let Some(transfer) = transfer {
        if transfer != "chunked" {
            return Err(StatusCode::BAD_REQUEST);
        }
        loop {
            let size = line(reader, 128).await?;
            let size = usize::from_str_radix(size.split(';').next().unwrap_or(""), 16)
                .map_err(|_| StatusCode::BAD_REQUEST)?;
            if size == 0 {
                if !line(reader, 2).await?.is_empty() {
                    return Err(StatusCode::BAD_REQUEST);
                }
                break;
            }
            if size > MAX_BODY - body.len() {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            let start = body.len();
            body.resize(start + size, 0);
            reader
                .read_exact(&mut body[start..])
                .await
                .map_err(|_| StatusCode::BAD_REQUEST)?;
            if !line(reader, 2).await?.is_empty() {
                return Err(StatusCode::BAD_REQUEST);
            }
        }
    } else {
        let len = length
            .and_then(|v| v.to_str().ok())
            .ok_or(StatusCode::LENGTH_REQUIRED)?
            .parse::<usize>()
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        if len > MAX_BODY {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
        body.resize(len, 0);
        reader
            .read_exact(&mut body)
            .await
            .map_err(|_| StatusCode::BAD_REQUEST)?;
    }
    // Parse errors are JSON-RPC errors (HTTP 200), distinct from transport errors.
    Ok(serde_json::from_slice(&body))
}
async fn connection(stream: tokio::net::TcpStream, token: Arc<String>, backend: Arc<dyn Backend>) {
    let mut reader = BufReader::new(stream);
    let (status, body) = match read_request(&mut reader, &token).await {
        Ok(Err(_)) => (
            StatusCode::OK,
            rpc_error(Value::Null, -32700, "Parse error").to_string(),
        ),
        Ok(Ok(v)) => match dispatch(backend.as_ref(), v).await {
            Some(v) => (StatusCode::OK, v.to_string()),
            None => (StatusCode::ACCEPTED, String::new()),
        },
        Err(code) => (code, "{}".into()),
    };
    let response=format!("HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",status.as_u16(),status.canonical_reason().unwrap_or(""),body.len(),body);
    let _ = reader.get_mut().write_all(response.as_bytes()).await;
    let _ = reader.get_mut().shutdown().await;
}
pub struct RunningServer {
    pub addr: SocketAddr,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
}
impl RunningServer {
    async fn stop(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}
impl Drop for RunningServer {
    fn drop(&mut self) {
        if let Some(s) = self.shutdown.take() {
            let _ = s.send(());
        }
    }
}
pub async fn start(
    port: u16,
    token: String,
    backend: Arc<dyn Backend>,
) -> std::io::Result<RunningServer> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let addr = listener.local_addr()?;
    let (tx, mut rx) = oneshot::channel();
    let token = Arc::new(token);
    let task = tokio::spawn(async move {
        let mut connections = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                _=&mut rx=>break,
                Some(_)=connections.join_next(),if !connections.is_empty()=>{},
                accepted=listener.accept()=>{
                    let Ok((stream,_))=accepted else{break;};
                    if connections.len()>=32 {continue;}
                    let (token,backend)=(token.clone(),backend.clone());
                    connections.spawn(async move {
                        let _=tokio::time::timeout(Duration::from_secs(120),connection(stream,token,backend)).await;
                    });
                }
            }
        }
        connections.abort_all();
    });
    Ok(RunningServer {
        addr,
        shutdown: Some(tx),
        task: Some(task),
    })
}
struct OrbitBackend {
    app: AppHandle,
    state: AppState,
}
impl Backend for OrbitBackend {
    fn call(&self, name: String, args: Value) -> BoxFuture<'_, Result<Value, String>> {
        Box::pin(async move {
            let st = &self.state;
            let text = |key: &str| args[key].as_str().unwrap_or_default().to_string();
            match name.as_str() {
                "list_workspaces" | "list_inbox" => {
                    let rows = crate::insights::runs(st).map_err(err)?;
                    let active = st.db().workspaces().map_err(err)?;
                    let mut result = vec![];
                    for ws in active {
                        let run = rows.iter().find(|r| r.id == ws.id);
                        if name == "list_inbox" && run.is_none_or(|r| r.attention.is_none()) {
                            continue;
                        }
                        result.push(json!({"kind":"workspace","id":ws.id,"name":ws.name,"repo":run.map(|r|&r.repo),"status":ws.status,"agent":ws.agent,"branch":ws.branch,"pr":run.and_then(|r|r.pr.as_ref()),"attentionReason":run.and_then(|r|r.attention.as_ref())}));
                    }
                    if name == "list_inbox" {
                        for teammate in crate::teammates::list(&st.home) {
                            let row = crate::teammates::view(st, teammate);
                            if row.status == crate::teammates::Status::NeedsYou {
                                result.push(json!({"kind":"teammate","id":row.teammate.slug,"name":row.teammate.name,"status":row.status,"lastMessage":row.last_message}));
                            }
                        }
                        let unread = st.db().setting("weekly_digest_unread").map_err(err)?;
                        if unread.as_deref() == Some("true") {
                            result.push(json!({"kind":"digest","id":"weekly-digest","name":"Weekly digest","attentionReason":"Weekly report ready"}));
                        }
                    }
                    Ok(json!(result))
                }
                "get_workspace" => {
                    let id = text("workspaceId");
                    let ws = st.db().workspace(&id).map_err(err)?;
                    let summary = st.db().summary(&id).map_err(err)?;
                    let run = crate::insights::runs(st)
                        .map_err(err)?
                        .into_iter()
                        .find(|r| r.id == id);
                    Ok(
                        json!({"workspace":ws,"repo":run.as_ref().map(|r|&r.repo),"pr":run.as_ref().and_then(|r|r.pr.as_ref()),"lastAssistantMessage":summary.last_assistant_text,"attentionReason":run.and_then(|r|r.attention)}),
                    )
                }
                "send_message" => {
                    let id = text("workspaceId");
                    let message = text("text");
                    crate::send_mcp(&self.app, st, &id, message).map_err(err)?;
                    Ok(json!({"workspaceId":id,"accepted":true}))
                }
                "create_workspace" => {
                    let repos = st.db().repos().map_err(err)?;
                    let requested = text("repo");
                    let matches: Vec<_> = repos
                        .iter()
                        .filter(|r| r.id == requested || r.name == requested)
                        .collect();
                    if matches.len() != 1 {
                        return Err("Repository must match one registered name or id".into());
                    }
                    let settings = st.settings();
                    let agent = args["agent"]
                        .as_str()
                        .unwrap_or(&settings.default_agent)
                        .to_string();
                    let model = Some(if agent == "claude" {
                        settings.default_model_claude
                    } else {
                        settings.default_model_codex
                    })
                    .filter(|m| !m.is_empty());
                    let prompt = text("prompt");
                    let ws = crate::create_workspace_inner(
                        &self.app,
                        st,
                        crate::NewWorkspaceArgs {
                            repo_id: matches[0].id.clone(),
                            name: prompt.chars().take(60).collect(),
                            agent,
                            model,
                            routine_id: None,
                            issue_number: None,
                            profile: None,
                            branch_prefix: None,
                            teammate: None,
                            start_ref: None,
                            attempt_group: None,
                            branch_suffix: None,
                            branch: None,
                            existing_branch: false,
                        },
                    )
                    .await?;
                    crate::send_mcp(&self.app, st, &ws.id, prompt).map_err(err)?;
                    Ok(json!(ws))
                }
                _ => Err("Unknown tool".into()),
            }
        })
    }
}
struct Service {
    running: Mutex<Option<RunningServer>>,
    op: tokio::sync::Mutex<()>,
    error: Mutex<Option<String>>,
}
fn service() -> &'static Service {
    static S: OnceLock<Service> = OnceLock::new();
    S.get_or_init(|| Service {
        running: Mutex::new(None),
        op: tokio::sync::Mutex::new(()),
        error: Mutex::new(None),
    })
}
fn token(state: &AppState) -> CmdResult<String> {
    let db = state.db();
    if let Some(v) = db.setting("mcp_server_token").map_err(err)? {
        if !v.is_empty() {
            return Ok(v);
        }
    }
    let token = crate::remote::crypto::b64u(&crate::remote::crypto::random_bytes::<32>());
    db.set_setting("mcp_server_token", &token).map_err(err)?;
    Ok(token)
}
pub async fn apply(app: &AppHandle, state: &AppState) -> CmdResult<()> {
    let _op = service().op.lock().await;
    apply_locked(app, state).await
}
async fn apply_locked(app: &AppHandle, state: &AppState) -> CmdResult<()> {
    let old = service().running.lock().unwrap().take();
    if let Some(old) = old {
        old.stop().await;
    }
    let settings = state.settings();
    *service().error.lock().unwrap() = None;
    if !settings.mcp_server {
        return Ok(());
    }
    let backend = Arc::new(OrbitBackend {
        app: app.clone(),
        state: state.clone(),
    });
    let result = start(settings.mcp_server_port, token(state)?, backend).await;
    match result {
        Ok(server) => {
            *service().running.lock().unwrap() = Some(server);
            Ok(())
        }
        Err(e) => {
            let message = format!("MCP server: {e}");
            *service().error.lock().unwrap() = Some(message.clone());
            Err(message)
        }
    }
}
#[tauri::command]
pub fn mcp_server_status(state: State<AppState>) -> CmdResult<Value> {
    let token = token(&state)?;
    let addr = service()
        .running
        .lock()
        .unwrap()
        .as_ref()
        .map(|r| r.addr.to_string());
    let error = service().error.lock().unwrap().clone();
    Ok(json!({"token":token,"address":addr,"error":error}))
}
#[tauri::command]
pub async fn mcp_server_regenerate(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Value> {
    let _op = service().op.lock().await;
    let token = crate::remote::crypto::b64u(&crate::remote::crypto::random_bytes::<32>());
    state
        .db()
        .set_setting("mcp_server_token", &token)
        .map_err(err)?;
    let _ = apply_locked(&app, &state).await;
    mcp_server_status(state)
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Fake;
    impl Backend for Fake {
        fn call(&self, name: String, _: Value) -> BoxFuture<'_, Result<Value, String>> {
            Box::pin(async move {
                if name == "list_workspaces" {
                    Ok(json!([{"id":"fixture","name":"Test"}]))
                } else {
                    Err("unavailable".into())
                }
            })
        }
    }
    #[test]
    fn auth_origins() {
        assert!(authorized(Some("Bearer secret"), None, "secret"));
        for host in [
            "http://localhost:1420",
            "https://127.0.0.1",
            "http://[::1]:1420",
        ] {
            assert!(authorized(Some("Bearer secret"), Some(host), "secret"));
        }
        for host in [
            "null",
            "https://localhost.evil.com",
            "https://evil.com",
            "http://user@localhost",
            "http://localhost/path",
            "file://localhost",
        ] {
            assert!(!authorized(Some("Bearer secret"), Some(host), "secret"));
        }
        assert!(!authorized(None, None, "secret"));
        assert!(!authorized(Some("Bearer wrong"), None, "secret"));
    }
    #[tokio::test]
    async fn routing() {
        let f = Fake;
        let v = dispatch(&f, json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
            .await
            .unwrap();
        assert_eq!(v["result"]["tools"].as_array().unwrap().len(), 5);
        assert!(!v.to_string().contains("archive_workspace"));
        assert!(dispatch(
            &f,
            json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        )
        .await
        .is_none());
        assert_eq!(
            dispatch(&f, json!({"jsonrpc":"2.0","id":1,"method":"unknown"}))
                .await
                .unwrap()["error"]["code"],
            -32601
        );
        assert_eq!(dispatch(&f,json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"send_message","arguments":{"workspaceId":"a"}}})).await.unwrap()["error"]["code"],-32602);
    }
    #[tokio::test]
    async fn integration() {
        let server = start(0, "test-token".into(), Arc::new(Fake)).await.unwrap();
        assert!(server.addr.ip().is_loopback());
        let client = reqwest::Client::new();
        let url = format!("http://{}/mcp", server.addr);
        for (method, params) in [
            (
                "initialize",
                json!({"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1"}}),
            ),
            ("tools/list", json!({})),
            (
                "tools/call",
                json!({"name":"list_workspaces","arguments":{}}),
            ),
        ] {
            let v: Value = client
                .post(&url)
                .bearer_auth("test-token")
                .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert!(v.get("result").is_some(), "{v}");
            if method == "tools/call" {
                assert!(v["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("fixture"));
            }
        }
        assert_eq!(
            client
                .post(&url)
                .json(&json!({}))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(
            client
                .post(&url)
                .bearer_auth("test-token")
                .header("Origin", "https://attacker.example")
                .json(&json!({}))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
    }
    #[test]
    fn schemas_and_validation() {
        let schemas = tool_schemas();
        let names: Vec<_> = schemas
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            vec![
                "list_workspaces",
                "get_workspace",
                "send_message",
                "create_workspace",
                "list_inbox"
            ]
        );
        for t in schemas.as_array().unwrap() {
            assert_eq!(t["inputSchema"]["type"], "object");
            assert_eq!(t["inputSchema"]["additionalProperties"], false);
        }
        for (name, args) in [
            ("send_message", json!({"workspaceId":"w","text":""})),
            (
                "create_workspace",
                json!({"repo":"r","prompt":"hi","agent":"other"}),
            ),
            ("list_workspaces", json!({"archive":true})),
            ("merge", json!({})),
        ] {
            assert!(validate_args(name, &args).is_err());
        }
    }
    #[tokio::test]
    async fn stop_releases_port_and_old_token() {
        let server = start(0, "old".into(), Arc::new(Fake)).await.unwrap();
        let port = server.addr.port();
        server.stop().await;
        let server = start(port, "new".into(), Arc::new(Fake)).await.unwrap();
        let url = format!("http://{}/mcp", server.addr);
        let client = reqwest::Client::new();
        assert_eq!(
            client
                .post(&url)
                .bearer_auth("old")
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"ping"}))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(
            client
                .post(&url)
                .bearer_auth("new")
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"ping"}))
                .send()
                .await
                .unwrap()
                .status(),
            200
        );
        server.stop().await;
    }
    #[tokio::test]
    async fn bounds_parse_errors_and_notifications() {
        let server = start(0, "token".into(), Arc::new(Fake)).await.unwrap();
        let url = format!("http://{}/mcp", server.addr);
        let client = reqwest::Client::new();
        let v: Value = client
            .post(&url)
            .bearer_auth("token")
            .header("Content-Type", "application/json")
            .body("{")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["error"]["code"], -32700);
        let response = client
            .post(&url)
            .bearer_auth("token")
            .json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 202);
        assert_eq!(response.text().await.unwrap(), "");
        let response = client
            .post(&url)
            .bearer_auth("token")
            .header("Content-Type", "application/json")
            .body("x".repeat(MAX_BODY + 1))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 413);
        let invalid = dispatch(&Fake, json!([{"jsonrpc":"2.0","id":1,"method":"ping"}]))
            .await
            .unwrap();
        assert_eq!(invalid["error"]["code"], -32600);
    }
}
