//! Pure session hand-off input and markdown rendering.
use crate::{agent::AgentEvent, db::StoredEvent};
use serde::Deserialize;

const CAP: usize = 12 * 1024;
fn clip(text: &str, cap: usize) -> String {
    let mut end = text.len().min(cap);
    while !text.is_char_boundary(end) { end -= 1; }
    text[..end].to_string()
}

pub fn first_user(events: &[StoredEvent]) -> String {
    events.iter().find_map(|e| match &e.event {
        AgentEvent::UserMessage { text, .. } => Some(clip(text, CAP - 128)),
        _ => None,
    }).unwrap_or_default()
}

/// Reserve space for the original task and files, then retain the newest whole turns.
pub fn gather(events: &[StoredEvent], changed_files: &[String]) -> String {
    let first = first_user(events);
    let labels = "Original task:\n\nFiles touched (vs base):\n\n";
    let files = clip(&changed_files.join("\n"), (CAP - first.len() - labels.len()).min(CAP / 3));
    let prefix = format!("Original task:\n{first}\nFiles touched (vs base):\n{files}\n");
    let mut turns = Vec::new();
    let mut lines = Vec::new();
    let mut assistant = None;
    let flush = |turns: &mut Vec<String>, lines: &mut Vec<String>, assistant: &mut Option<String>| {
        if let Some(text) = assistant.take() { lines.push(format!("Assistant: {text}")); }
        if !lines.is_empty() { turns.push(lines.join("\n") + "\n"); lines.clear(); }
    };
    let mut first_seen = false;
    for row in events {
        match &row.event {
            AgentEvent::UserMessage { text, .. } => {
                if !first_seen { first_seen = true; } else { lines.push(format!("User: {text}")); }
            }
            AgentEvent::Message { text } => assistant = Some(text.clone()),
            AgentEvent::ToolCall { name, input, .. } => {
                let detail = ["file_path", "path", "command", "cmd", "files", "notebook_path"].iter()
                    .find_map(|k| input.get(k)).map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).unwrap_or_default();
                let line = format!("Tool: {name} {detail}").split_whitespace().collect::<Vec<_>>().join(" ");
                lines.push(line.chars().take(120).collect());
            }
            AgentEvent::TurnCompleted { .. } | AgentEvent::SessionReset => flush(&mut turns, &mut lines, &mut assistant),
            _ => {}
        }
    }
    flush(&mut turns, &mut lines, &mut assistant);
    let mut remaining = CAP - prefix.len();
    let mut kept = Vec::new();
    for turn in turns.iter().rev() {
        if turn.len() > remaining {
            // A single oversized newest turn still contributes its newest content.
            if kept.is_empty() {
                let mut start = turn.len().saturating_sub(remaining);
                while !turn.is_char_boundary(start) { start += 1; }
                kept.push(turn[start..].to_string());
            }
            break;
        }
        remaining -= turn.len();
        kept.push(turn.clone());
    }
    kept.reverse();
    prefix + &kept.concat()
}

#[derive(Debug, Default, Deserialize)]
pub struct Brief {
    pub goal: String,
    pub decisions: Vec<String>,
    pub done: Vec<String>,
    pub files: Vec<String>,
    pub left: Vec<String>,
    pub warnings: Vec<String>,
}

pub fn render(brief: &Brief) -> String {
    let mut out = format!("## Where the last session left off\n\n### Goal\n{}\n", brief.goal);
    for (heading, items) in [("Decisions", &brief.decisions), ("Done", &brief.done), ("Files touched", &brief.files), ("Left to do", &brief.left), ("Watch out for", &brief.warnings)] {
        if items.is_empty() { continue; }
        out.push_str(&format!("\n### {heading}\n"));
        for item in items { out.push_str(&format!("- {item}\n")); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(event: AgentEvent) -> StoredEvent { StoredEvent { seq: 1, ts: 0, event, commit_sha: None } }
    fn user(text: &str) -> StoredEvent { row(AgentEvent::UserMessage { text: text.into(), skill: None, images: vec![], files: vec![], origin: None }) }
    fn end() -> StoredEvent { row(AgentEvent::TurnCompleted { duration_ms: None, cost_usd: None, is_error: false, error: None, interrupted: false }) }
    #[test]
    fn gather_keeps_original_and_newest_turns_with_cap() {
        let mut events = vec![user("original task"), row(AgentEvent::Message { text: "old answer".repeat(5000) }), end()];
        events.extend([user("new task"), row(AgentEvent::Message { text: "latest answer".into() }), end()]);
        let text = gather(&events, &["src/main.rs".into()]);
        assert!(text.len() <= CAP);
        assert!(text.contains("original task") && text.contains("latest answer") && text.contains("src/main.rs"));
        assert!(!text.contains("old answer"));
        let long_task = "original".repeat(800);
        assert!(gather(&[user(&long_task)], &[]).contains(&long_task));
        assert!(gather(&[user(&"x".repeat(CAP * 2))], &["y".repeat(CAP * 2)]).len() <= CAP);
    }
    #[test]
    fn gather_final_message_and_one_line_tools() {
        let text = gather(&[user("task"), row(AgentEvent::Message { text: "intermediate".into() }), row(AgentEvent::ToolCall { id: "t".into(), name: "Bash".into(), input: serde_json::json!({"command": "x\n".repeat(200)}) }), row(AgentEvent::Message { text: "final answer".into() }), end()], &[]);
        assert!(!text.contains("intermediate"));
        assert!(text.contains("final answer"));
        assert_eq!(text.lines().find(|l| l.starts_with("Tool:")).unwrap().len(), 120);
    }
    #[test]
    fn render_omits_empty_sections() {
        let text = render(&Brief { goal: "Ship it".into(), done: vec!["Built".into()], ..Default::default() });
        assert!(text.starts_with("## Where the last session left off"));
        assert!(text.contains("### Goal\nShip it") && text.contains("### Done\n- Built"));
        for heading in ["Decisions", "Files touched", "Left to do", "Watch out for"] { assert!(!text.contains(heading)); }
    }
}
