//! Expo push notifications for finished turns. Only the workspace name and a status line leave the
//! machine (never transcript content), and only when the bridge and push are both enabled.
//!
//! The last failure is kept on the device record for Settings > Mobile; the next success clears it.

use super::server::{Device, PushError};
use crate::db::Workspace;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

const EXPO_URL: &str = "https://exp.host/--/api/v2/push/send";

pub fn body(token: &str, ws_id: &str, ws_name: &str, is_error: bool, error: Option<&str>) -> Value {
    let text = if is_error {
        let first = error.and_then(|e| e.lines().map(str::trim).find(|l| !l.is_empty())).unwrap_or("turn failed");
        format!("Failed: {first}")
    } else {
        "Finished — ready for you".to_string()
    };
    json!({ "to": token, "title": ws_name, "body": text, "sound": "default", "data": { "workspaceId": ws_id } })
}

/// A held agent action: only that something needs approval leaves the machine, never the command.
pub fn approval_body(token: &str, ws_id: &str, ws_name: &str) -> Value {
    json!({ "to": token, "title": ws_name, "body": "Needs your approval", "sound": "default", "data": { "workspaceId": ws_id } })
}

/// Why one push was not delivered: what to tell the user, and whether Expo says the token is dead.
#[derive(Debug, PartialEq)]
pub struct Failure {
    pub message: String,
    pub unregistered: bool,
}

impl Failure {
    fn new(message: impl Into<String>) -> Self {
        Failure { message: message.into(), unregistered: false }
    }
}

/// How one send ended: (device id, token used, result).
pub type Report = Arc<dyn Fn(&str, &str, Result<(), Failure>) + Send + Sync>;

/// Reads Expo's reply to a single message. A 200 can still carry a failed ticket.
pub fn outcome(status: u16, reply: &str) -> Result<(), Failure> {
    if status == 429 {
        return Err(Failure::new("Expo is limiting how fast notifications are sent. Nothing to do: the next one tries again."));
    }
    if !(200..300).contains(&status) {
        return Err(Failure::new(format!("Expo's push service answered with an error (HTTP {status}). The next notification tries again.")));
    }
    let reply: Value = serde_json::from_str(reply).unwrap_or(Value::Null);
    // One message gets one ticket; accept the list form too.
    let ticket = reply["data"].get(0).unwrap_or(&reply["data"]);
    match ticket["status"].as_str() {
        Some("ok") => Ok(()),
        Some("error") => Err(ticket_failure(ticket["details"]["error"].as_str().unwrap_or(""))),
        _ => Err(Failure::new("Expo's reply couldn't be read. The next notification tries again.")),
    }
}

/// Expo's text is not shown: it can quote the push token.
fn ticket_failure(code: &str) -> Failure {
    match code {
        "DeviceNotRegistered" => Failure {
            message: "This phone no longer accepts notifications. Open Orbit on the phone and turn notifications on again.".into(),
            unregistered: true,
        },
        "MessageRateExceeded" => Failure::new("Too many notifications reached this phone at once. Nothing to do: the next one tries again."),
        "InvalidCredentials" | "MismatchSenderId" => {
            Failure::new("Expo refused the phone app's push credentials. Update Orbit on your phone, then pair it again.")
        }
        "MessageTooBig" => Failure::new("The notification was too long to send. A shorter workspace name will fit."),
        _ => {
            let code: String = code.chars().filter(char::is_ascii_alphanumeric).take(40).collect();
            let code = if code.is_empty() { String::new() } else { format!(" ({code})") };
            Failure::new(format!("Expo refused the notification{code}. The next one tries again."))
        }
    }
}

/// Puts one result on the device record. A result for a token the phone has since replaced is ignored.
pub fn record(devices: &mut [Device], id: &str, token: &str, result: &Result<(), Failure>, now: i64) {
    let Some(d) = devices.iter_mut().find(|d| d.id == id && d.push_token.as_deref() == Some(token)) else { return };
    match result {
        Ok(()) => d.push_error = None,
        Err(f) => {
            d.push_error = Some(PushError { at: now, message: f.message.clone() });
            // Expo asks senders to stop using a dead token; the phone registers a new one.
            if f.unregistered {
                d.push_token = None;
            }
        }
    }
}

/// Sends one push per device that has a token. Never blocks the caller: the POSTs run on the async runtime.
pub fn notify_turn_done(devices: Vec<Device>, ws: &Workspace, is_error: bool, error: Option<&str>, report: Report) {
    send(addressed(devices, |t| body(t, &ws.id, &ws.name, is_error, error)), report);
}

/// Pushes "needs your approval" to every device with a token.
pub fn notify_approval(devices: Vec<Device>, ws: &Workspace, report: Report) {
    send(addressed(devices, |t| approval_body(t, &ws.id, &ws.name)), report);
}

fn addressed(devices: Vec<Device>, body: impl Fn(&str) -> Value) -> Vec<(String, String, Value)> {
    devices.into_iter().filter_map(|d| d.push_token.map(|t| { let b = body(&t); (d.id, t, b) })).collect()
}

async fn deliver(client: &reqwest::Client, url: &str, body: &Value) -> Result<(), Failure> {
    let unreachable = |e: reqwest::Error| {
        eprintln!("push failed: {e}");
        Failure::new("Couldn't reach Expo's push service. Check this computer's internet connection; the next notification tries again.")
    };
    let res = client.post(url).json(body).send().await.map_err(unreachable)?;
    let status = res.status().as_u16();
    let reply = res.text().await.map_err(unreachable)?;
    outcome(status, &reply)
}

fn send(messages: Vec<(String, String, Value)>, report: Report) {
    if messages.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(10)).build() else { return };
        for (id, token, b) in messages {
            // E2E routes the real POST to a local collector; release builds always use Expo.
            #[cfg(debug_assertions)]
            let url = std::env::var("ORBIT_TEST_EXPO_URL").unwrap_or_else(|_| EXPO_URL.into());
            #[cfg(not(debug_assertions))]
            let url = EXPO_URL.to_string();
            let result = deliver(&client, &url, &b).await;
            report(&id, &token, result);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn success_body_matches_spec() {
        let b = body("ExponentPushToken[x]", "w1", "Fix login", false, None);
        assert_eq!(
            b,
            json!({ "to": "ExponentPushToken[x]", "title": "Fix login", "body": "Finished — ready for you", "sound": "default", "data": { "workspaceId": "w1" } })
        );
    }

    #[test]
    fn approval_body_names_no_command() {
        let b = approval_body("ExponentPushToken[x]", "w1", "Fix login");
        assert_eq!(b["body"], "Needs your approval");
        assert_eq!(b["data"], json!({ "workspaceId": "w1" }));
    }

    #[test]
    fn failure_body_uses_first_line_only() {
        let b = body("t", "w1", "n", true, Some("\nboom happened\nstack trace with secrets"));
        assert_eq!(b["body"], "Failed: boom happened");
        assert_eq!(body("t", "w1", "n", true, None)["body"], "Failed: turn failed");
    }

    fn device(token: &str) -> Device {
        Device { id: "d1".into(), name: "Phone".into(), public_key: "pk".into(), push_token: Some(token.into()), paired_at: 0, last_seen_at: 0, push_error: None }
    }

    #[test]
    fn a_failed_ticket_is_a_failure_even_with_http_200() {
        assert_eq!(outcome(200, r#"{"data":{"status":"ok","id":"r"}}"#), Ok(()));
        assert_eq!(outcome(200, r#"{"data":[{"status":"ok"}]}"#), Ok(()));
        let gone = outcome(200, r#"{"data":{"status":"error","message":"ExponentPushToken[secret] is not registered","details":{"error":"DeviceNotRegistered"}}}"#).unwrap_err();
        assert!(gone.unregistered);
        assert!(!gone.message.contains("secret"));
        let other = outcome(200, r#"{"data":{"status":"error","details":{"error":"Something<New>"}}}"#).unwrap_err();
        assert!(!other.unregistered && other.message.contains("(SomethingNew)"));
        assert!(outcome(503, "").unwrap_err().message.contains("HTTP 503"));
        assert!(outcome(429, "").is_err());
        assert!(outcome(200, "<html>").is_err());
    }

    #[test]
    fn the_last_failure_stays_until_a_success() {
        let mut list = vec![device("t1")];
        record(&mut list, "d1", "t1", &Err(Failure::new("first")), 1);
        record(&mut list, "d1", "t1", &Err(Failure::new("second")), 2);
        assert_eq!(list[0].push_error, Some(PushError { at: 2, message: "second".into() }));
        assert_eq!(list[0].push_token.as_deref(), Some("t1"));
        record(&mut list, "d1", "t1", &Ok(()), 3);
        assert_eq!(list[0].push_error, None);
    }

    #[test]
    fn an_unregistered_token_is_dropped_but_a_newer_one_is_not() {
        let gone = Err(Failure { message: "gone".into(), unregistered: true });
        let mut list = vec![device("new")];
        record(&mut list, "d1", "old", &gone, 1);
        assert_eq!(list[0], device("new"));
        record(&mut list, "d1", "new", &gone, 2);
        assert_eq!(list[0].push_token, None);
        assert_eq!(list[0].push_error.as_ref().unwrap().message, "gone");
    }

    #[tokio::test]
    async fn delivery_reads_the_ticket_and_reports_an_unreachable_service() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/push", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf).await.unwrap();
            let reply = r#"{"data":{"status":"error","details":{"error":"DeviceNotRegistered"}}}"#;
            let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
            s.write_all(http.as_bytes()).await.unwrap();
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let body = approval_body("t", "w1", "n");
        assert!(deliver(&client, &url, &body).await.unwrap_err().unregistered);
        server.await.unwrap();
        // The listener is gone now.
        assert!(deliver(&client, &url, &body).await.unwrap_err().message.starts_with("Couldn't reach"));
    }
}
