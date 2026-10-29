//! Expo push notifications for finished turns. Only the workspace name and a status line leave the
//! machine (never transcript content), and only when the bridge and push are both enabled.

use super::server::Device;
use crate::db::Workspace;
use serde_json::{json, Value};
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

/// Sends one push per device that has a token. Never blocks the caller: the POSTs run on the async runtime.
pub fn notify_turn_done(devices: Vec<Device>, ws: &Workspace, is_error: bool, error: Option<&str>) {
    let bodies: Vec<Value> = devices
        .iter()
        .filter_map(|d| d.push_token.as_deref())
        .map(|t| body(t, &ws.id, &ws.name, is_error, error))
        .collect();
    send(bodies);
}

/// Pushes "needs your approval" to every device with a token.
pub fn notify_approval(devices: Vec<Device>, ws: &Workspace) {
    send(devices.iter().filter_map(|d| d.push_token.as_deref()).map(|t| approval_body(t, &ws.id, &ws.name)).collect());
}

fn send(bodies: Vec<Value>) {
    if bodies.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(10)).build() else { return };
        for b in bodies {
            // E2E routes the real POST to a local collector; release builds always use Expo.
            #[cfg(debug_assertions)]
            let url = std::env::var("ORBIT_TEST_EXPO_URL").unwrap_or_else(|_| EXPO_URL.into());
            #[cfg(not(debug_assertions))]
            let url = EXPO_URL;
            if let Err(e) = client.post(url).json(&b).send().await {
                eprintln!("push failed: {e}");
            }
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
}
