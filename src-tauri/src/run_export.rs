//! Offline, inert HTML exports. No raw transcript HTML or remote resources are emitted.
use crate::{
    agent::AgentEvent,
    db::{StoredEvent, Workspace},
    AppState, CmdResult,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub include_diffs: bool,
    pub include_tool_output: bool,
    pub redact_paths: bool,
    pub destination: Option<String>,
}
pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
pub fn redact(text: &str, home: &str, user: &str, paths: bool) -> String {
    let mut s = text.to_owned();
    // Secret redaction always runs, independently of the optional path redaction.
    static SECRETS: std::sync::OnceLock<Vec<regex::Regex>> = std::sync::OnceLock::new();
    let secrets = SECRETS.get_or_init(|| [r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)",
        r"\bsk-[A-Za-z0-9_-]{8,}", r"\bgh[pousr]_[A-Za-z0-9_]{8,}", r"\bgithub_pat_[A-Za-z0-9_]{8,}",
        r"\bxox[bap]-[A-Za-z0-9-]{8,}", r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
        r#"(?i)(?:aws_secret_access_key|aws_session_token)["']?\s*[=:]\s*["']?[A-Za-z0-9/+=]{8,}["']?"#].into_iter().map(|pattern| regex::Regex::new(pattern).expect("static redaction regex")).collect());
    for pattern in secrets {
        s = pattern.replace_all(&s, "[REDACTED]").into_owned();
    }
    if paths {
        if !home.is_empty() {
            for h in [
                home.to_owned(),
                home.replace('\\', "/"),
                home.replace('/', "\\"),
                home.replace('\\', "\\\\"),
            ] {
                let re = regex::RegexBuilder::new(&regex::escape(&h))
                    .case_insensitive(true)
                    .build()
                    .unwrap();
                s = re.replace_all(&s, "~").into_owned();
            }
        }
        if !user.is_empty() {
            let re = regex::RegexBuilder::new(&format!(r"([/\\]){}([/\\])", regex::escape(user)))
                .case_insensitive(true)
                .build()
                .unwrap();
            s = re.replace_all(&s, "${1}~${2}").into_owned();
        }
    }
    s
}
// Small safe Markdown subset: paragraphs, fenced code, headings, lists, inline code/bold.
// Escape first. Links/images remain text so opening an export cannot make remote requests.
fn inline(s: &str) -> String {
    let s = escape(s);
    let code = regex::Regex::new(r"`([^`]+)`")
        .unwrap()
        .replace_all(&s, "<code>$1</code>")
        .into_owned();
    regex::Regex::new(r"\*\*([^*]+)\*\*")
        .unwrap()
        .replace_all(&code, "<strong>$1</strong>")
        .into_owned()
}
fn markdown(s: &str) -> String {
    let mut out = String::new();
    let mut fence = false;
    for line in s.lines() {
        if line.starts_with("```") {
            out.push_str(if fence {
                "</code></pre>"
            } else {
                "<pre><code>"
            });
            fence = !fence;
        } else if fence {
            out.push_str(&escape(line));
            out.push('\n');
        } else if let Some(t) = line.strip_prefix("### ") {
            out.push_str(&format!("<h4>{}</h4>", inline(t)));
        } else if let Some(t) = line.strip_prefix("## ").or_else(|| line.strip_prefix("# ")) {
            out.push_str(&format!("<h3>{}</h3>", inline(t)));
        } else {
            out.push_str(&format!("<p>{}</p>", inline(line)));
        }
    }
    if fence {
        out.push_str("</code></pre>");
    }
    out
}
fn diff_html(diff: &str) -> String {
    let mut s = String::from("<pre class=diff>");
    for l in diff.lines() {
        let c = if l.starts_with('+') {
            "add"
        } else if l.starts_with('-') {
            "del"
        } else {
            ""
        };
        s.push_str(&format!("<span class=\"{c}\">{}</span>\n", escape(l)));
    }
    s.push_str("</pre>");
    s
}
fn timestamp(ts: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ts)
        .map(|date| date.to_rfc3339())
        .unwrap_or_else(|| ts.to_string())
}
pub fn render(
    ws: &Workspace,
    repo: &str,
    events: &[StoredEvent],
    diffs: &[(i64, String)],
    options: &Options,
    home: &str,
    user: &str,
) -> String {
    let clean = |s: &str| redact(s, home, user, options.redact_paths);
    let mut duration = 0;
    let mut tokens = 0;
    let mut cost = 0.0;
    for e in events {
        match &e.event {
            AgentEvent::TurnCompleted {
                duration_ms,
                cost_usd,
                ..
            } => {
                duration += duration_ms.unwrap_or(0);
                cost += cost_usd.unwrap_or(0.0);
            }
            AgentEvent::Usage {
                input_tokens,
                output_tokens,
                cache_write_tokens,
                ..
            } => tokens += input_tokens + output_tokens + cache_write_tokens,
            _ => {}
        }
    }
    let model = events
        .iter()
        .rev()
        .find_map(|e| match &e.event {
            AgentEvent::SessionStarted { model, .. } | AgentEvent::Usage { model, .. } => {
                model.as_deref()
            }
            _ => None,
        })
        .or(ws.model.as_deref())
        .unwrap_or("default");
    let mut s = format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'"><title>{}</title><style>
body{{margin:40px auto;padding:0 24px;max-width:900px;color:#222;background:#fff;font:15px/1.6 system-ui,sans-serif}}header,article{{border-bottom:1px solid #ccc;padding:16px 0}}h1,h2,h3,h4{{line-height:1.3}}small,summary{{color:#555}}pre{{overflow:auto;padding:12px;background:#f5f5f5;white-space:pre-wrap;overflow-wrap:anywhere}}code{{font-family:ui-monospace,monospace}}p{{white-space:pre-wrap;overflow-wrap:anywhere}}.add{{color:#17642d}}.del{{color:#a01b28}}a{{color:inherit}}details{{margin:12px 0}}nav ol{{padding-left:24px}}
</style></head><body><header><h1>{}</h1><p>Repository: {}<br>Branch: {}<br>Agent: {} / {}<br>Duration: {}s | Tokens: {} | Cost: ${:.4}</p></header><nav aria-label="Timeline"><h2>Timeline</h2><ol>"#,
        escape(&clean(&ws.name)),
        escape(&clean(&ws.name)),
        escape(&clean(repo)),
        escape(&clean(&ws.branch)),
        escape(&ws.agent),
        escape(&clean(model)),
        duration / 1000,
        tokens,
        cost
    );
    for e in events {
        if let AgentEvent::UserMessage { text, .. } = &e.event {
            s.push_str(&format!(
                "<li><a href=\"#event-{}\">{}</a> <small>{}</small></li>",
                e.seq,
                escape(&clean(text.lines().next().unwrap_or("Turn"))),
                timestamp(e.ts)
            ));
        }
    }
    s.push_str("</ol></nav><main>");
    let mut turn = 0;
    for e in events {
        let body = match &e.event {
            AgentEvent::UserMessage { text, skill, .. } => {
                turn += 1;
                format!(
                    "<h2>Turn {turn}: You</h2>{}{}",
                    skill
                        .as_ref()
                        .map(|v| format!("<code>/{}</code>", escape(&clean(v))))
                        .unwrap_or_default(),
                    markdown(&clean(text))
                )
            }
            AgentEvent::Message { text } => format!("<h3>Assistant</h3>{}", markdown(&clean(text))),
            AgentEvent::ToolCall { name, input, .. } => format!(
                "<details><summary>Tool: {}</summary><pre>{}</pre></details>",
                escape(&clean(name)),
                escape(&clean(
                    &serde_json::to_string_pretty(input).unwrap_or_default()
                ))
            ),
            AgentEvent::ToolResult { output, .. } if options.include_tool_output => format!(
                "<details><summary>Tool output</summary><pre>{}</pre></details>",
                escape(&clean(output))
            ),
            AgentEvent::Error { message } => {
                format!("<h3>Error</h3><p>{}</p>", escape(&clean(message)))
            }
            AgentEvent::TurnCompleted { error, .. } => {
                let mut body = error
                    .as_ref()
                    .map(|v| format!("<p>{}</p>", escape(&clean(v))))
                    .unwrap_or_default();
                if let Some((_, diff)) = diffs.iter().find(|(seq, _)| *seq == e.seq) {
                    body.push_str(&format!(
                        "<details><summary>Turn {turn} changes</summary>{}</details>",
                        diff_html(&clean(diff))
                    ));
                }
                body
            }
            _ => String::new(),
        };
        if !body.is_empty() {
            s.push_str(&format!(
                "<article id=\"event-{}\"><small>{}</small>{body}</article>",
                e.seq,
                timestamp(e.ts)
            ));
        }
    }
    s.push_str("</main></body></html>");
    s
}
#[tauri::command]
pub async fn export_run(
    state: tauri::State<'_, AppState>,
    workspace_id: String,
    options: Options,
) -> CmdResult<String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (ws, repo, events) = {
            let db = state.db();
            let ws = db.workspace(&workspace_id).map_err(crate::err)?;
            let repo = db.repo(&ws.repo_id).map_err(crate::err)?;
            let events = db.events(&workspace_id).map_err(crate::err)?;
            (ws, repo, events)
        };
        let mut diffs = vec![];
        let mut previous = None;
        // Archived worktrees may have been removed; their save-point objects still live
        // in the repository's shared git database until git garbage collection prunes them.
        let git_root = if Path::new(&ws.path).is_dir() {
            &ws.path
        } else {
            &repo.path
        };
        if options.include_diffs {
            for e in &events {
                if let Some(sha) = &e.commit_sha {
                    let diff = crate::code::fs::turn_changes(
                        git_root.clone(),
                        sha.clone(),
                        previous.clone(),
                        None,
                    )
                    .map(|c| c.diff)
                    .unwrap_or_else(|e| format!("Diff unavailable: {e}"));
                    diffs.push((e.seq, diff));
                    previous = Some(sha.clone());
                }
            }
        }
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .unwrap_or_default();
        let user = std::env::var("USERNAME")
            .or_else(|_| std::env::var("USER"))
            .unwrap_or_default();
        let html = render(
            &ws,
            &format!("{} ({})", repo.name, repo.path),
            &events,
            &diffs,
            &options,
            &home,
            &user,
        );
        let destination = options
            .destination
            .clone()
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                state
                    .home
                    .join("exports")
                    .join(format!("run-{}.html", uuid::Uuid::new_v4()))
            });
        if options.destination.is_none() {
            std::fs::create_dir_all(destination.parent().unwrap()).map_err(crate::err)?;
        }
        if !destination
            .extension()
            .is_some_and(|v| v.eq_ignore_ascii_case("html"))
        {
            return Err("Export destination must end in .html".into());
        }
        crate::code::fs::replace_file(&destination, html.as_bytes()).map_err(crate::err)?;
        Ok(destination.to_string_lossy().into_owned())
    })
    .await
    .map_err(crate::err)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secrets_and_paths() {
        let text="C:\\Users\\Alice\\repo /Users/Alice/repo D:/other/Alice/file sk-proj-1234567890 ghp_1234567890 xoxb-1234567890 AKIA1234567890ABCDEF -----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY----- aws_secret_access_key=abcdefghijklmnop";
        let s = redact(text, "C:\\Users\\Alice", "Alice", true);
        for absent in [
            "Alice",
            "sk-proj",
            "ghp_",
            "xoxb-",
            "AKIA",
            "PRIVATE KEY",
            "abcdefghijklmnop",
        ] {
            assert!(!s.contains(absent), "{absent}: {s}");
        }
        assert!(s.contains("~\\repo"));
        assert!(redact(text, "", "", false).contains("Alice"));
        assert!(!redact(text, "", "", false).contains("ghp_"));
    }
    #[test]
    fn json_paths_and_aws_secrets() {
        let text=serde_json::json!({"path":r"C:\Users\Alice\repo\file", "aws_secret_access_key":"0123456789secretkey", "aws_session_token":"0123456789token"}).to_string();
        let s = redact(&text, r"C:\Users\Alice", "Alice", true);
        assert!(!s.contains("Alice"));
        assert!(!s.contains("Users"));
        assert!(!s.contains("0123456789"));
        assert!(s.contains("~"));
        assert!(redact(
            "-----BEGIN OPENSSH PRIVATE KEY-----\nunterminated",
            "",
            "",
            false
        )
        .ends_with("[REDACTED]"));
    }
    #[test]
    fn transcript_html_is_inert() {
        let mut events = vec![StoredEvent {
            seq: 1,
            ts: 0,
            commit_sha: None,
            event: AgentEvent::UserMessage {
                origin: None,
                text: "<script src=\"evil\">alert(1)</script>\n![x](https://evil)\n**hello**"
                    .into(),
                skill: None,
                images: vec![],
                files: vec![],
            },
        }];
        events.extend([
            StoredEvent {
                seq: 2,
                ts: 0,
                commit_sha: None,
                event: AgentEvent::Message {
                    text: "<iframe src=evil>\n```html\n<script>alert(2)</script>\n```".into(),
                },
            },
            StoredEvent {
                seq: 3,
                ts: 0,
                commit_sha: None,
                event: AgentEvent::ToolCall {
                    id: "x".into(),
                    name: "<script>".into(),
                    input: serde_json::json!({"path":"<img src=evil>"}),
                },
            },
            StoredEvent {
                seq: 4,
                ts: 0,
                commit_sha: None,
                event: AgentEvent::ToolResult {
                    id: "x".into(),
                    output: "<svg onload=evil>".into(),
                    is_error: false,
                    images: vec![],
                },
            },
            StoredEvent {
                seq: 5,
                ts: 0,
                commit_sha: Some("abc1234".into()),
                event: AgentEvent::TurnCompleted {
                    duration_ms: Some(2000),
                    cost_usd: Some(0.5),
                    is_error: false,
                    error: None,
                    interrupted: false,
                },
            },
        ]);
        let ws = Workspace {
            name: "<img onerror=evil>".into(),
            ..Default::default()
        };
        let o = Options {
            include_diffs: true,
            include_tool_output: true,
            redact_paths: true,
            destination: None,
        };
        let html = render(&ws, "repo", &events, &[(5, "+<script>".into())], &o, "", "");
        assert!(!html.contains("<script"));
        assert!(!html.contains("<img"));
        assert!(html.contains("&lt;script"));
        assert!(html.contains("<strong>hello</strong>"));
        assert!(html.contains("+&lt;script&gt;"));
        assert!(html.contains("&lt;svg onload=evil&gt;"));
        assert!(!html.contains("<iframe"));
        assert!(!html.contains("<svg"));
        assert!(html.contains("Duration: 2s"));
        assert!(html.contains("$0.5000"));
        let without_outputs = Options {
            include_tool_output: false,
            ..o
        };
        assert!(!render(&ws, "repo", &events, &[], &without_outputs, "", "").contains("svg onload"));
    }
}
