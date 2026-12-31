//! Tokens for the Linear and Slack integrations. No OS credential-store crate is available, so they live in
//! the `settings` table under dedicated keys, outside the `app_settings` blob the UI reads: the UI only ever
//! gets "set / not set" and the last four characters, and nothing here logs a token.

use crate::{err, AppState, CmdResult};
use serde::Serialize;
use crate::AppHandle;
use tauri::State;

pub const LINEAR_KEY: &str = "secret:linear_api_key";
pub const SLACK_BOT_KEY: &str = "secret:slack_bot_token";
pub const SLACK_APP_KEY: &str = "secret:slack_app_token";

/// The settings-table key behind a UI kind name.
pub fn key_for(kind: &str) -> Option<&'static str> {
    match kind {
        "linear" => Some(LINEAR_KEY),
        "slackBot" => Some(SLACK_BOT_KEY),
        "slackApp" => Some(SLACK_APP_KEY),
        _ => None,
    }
}

pub fn get(state: &AppState, key: &str) -> Option<String> {
    let v = state.db().setting(key);
    v.ok().flatten().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// The last four characters, and only for tokens long enough that this reveals nothing useful.
pub fn last4(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() >= 12 { chars[chars.len() - 4..].iter().collect() } else { String::new() }
}

/// Rejects a value that is plainly the wrong kind of token, before it is stored.
pub fn check_shape(kind: &str, value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Ok(());
    }
    if value.chars().any(|c| c.is_whitespace()) {
        return Err("A token has no spaces".into());
    }
    match kind {
        "slackBot" if !value.starts_with("xoxb-") => Err("A Slack bot token starts with xoxb-".into()),
        "slackApp" if !value.starts_with("xapp-") => Err("A Slack app-level token starts with xapp-".into()),
        "linear" if value.len() < 20 => Err("That does not look like a Linear API key".into()),
        _ => Ok(()),
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub set: bool,
    pub last4: String,
}

fn status_of(token: Option<String>) -> SecretStatus {
    SecretStatus { set: token.is_some(), last4: token.as_deref().map(last4).unwrap_or_default() }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationsStatus {
    pub linear: SecretStatus,
    pub slack_bot: SecretStatus,
    pub slack_app: SecretStatus,
    /// off | connecting | connected | error: <message>
    pub slack: String,
}

#[tauri::command]
pub fn integrations_status(state: State<AppState>) -> IntegrationsStatus {
    IntegrationsStatus {
        linear: status_of(get(&state, LINEAR_KEY)),
        slack_bot: status_of(get(&state, SLACK_BOT_KEY)),
        slack_app: status_of(get(&state, SLACK_APP_KEY)),
        slack: crate::slack::status(),
    }
}

/// Stores (or, when empty, clears) one token. Slack tokens restart the Socket Mode client.
#[tauri::command]
pub async fn integrations_set_secret(app: AppHandle, state: State<'_, AppState>, kind: String, value: String) -> CmdResult<IntegrationsStatus> {
    let key = key_for(&kind).ok_or("unknown integration")?;
    let value = value.trim().to_string();
    check_shape(&kind, &value)?;
    state.db().set_setting(key, &value).map_err(err)?;
    if kind.starts_with("slack") {
        crate::slack::apply(&app, &state).await;
    }
    Ok(integrations_status(state))
}

/// "Test" buttons: a cheap authenticated call, answered with a one-line result.
#[tauri::command]
pub async fn integrations_test(state: State<'_, AppState>, kind: String) -> CmdResult<String> {
    match kind.as_str() {
        "linear" => {
            let token = get(&state, LINEAR_KEY).ok_or("Add a Linear API key first")?;
            let (viewer, teams) = crate::linear::viewer(&token).await?;
            Ok(format!("Signed in as {} ({} team{})", viewer.name, teams.len(), if teams.len() == 1 { "" } else { "s" }))
        }
        "slack" => {
            let token = get(&state, SLACK_BOT_KEY).ok_or("Add the bot token first")?;
            let auth = crate::slack::auth_test(&token).await?;
            Ok(format!("Connected as {} in {}", auth.user, auth.team))
        }
        _ => Err("unknown integration".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_tail_of_a_long_token_is_shown() {
        assert_eq!(last4("xoxb-1234-abcd-wxyz"), "wxyz");
        assert_eq!(last4("short"), "");
        assert_eq!(status_of(None), SecretStatus { set: false, last4: String::new() });
        assert!(status_of(Some("lin_api_0123456789abcdef".into())).set);
    }

    #[test]
    fn token_shapes_are_checked_before_storing() {
        assert!(check_shape("slackBot", "xoxb-1-2-3").is_ok());
        assert!(check_shape("slackBot", "xapp-1-2-3").is_err());
        assert!(check_shape("slackApp", "xapp-1-A0-abc").is_ok());
        assert!(check_shape("slackApp", "xoxb-1").is_err());
        assert!(check_shape("linear", "lin_api_0123456789abcdef").is_ok());
        assert!(check_shape("linear", "abc").is_err());
        assert!(check_shape("linear", "has space inside the key").is_err());
        assert!(check_shape("slackBot", "").is_ok());
        assert_eq!(key_for("nope"), None);
    }
}
