//! A finished turn as a short report: the prompt and schema for the model, parsing, and the fallback
//! to the agent's own last message. Also `clip`, the shared text shortener.

use serde_json::Value;

const SUMMARY_CHARS: usize = 600;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub summary: String,
    pub needs_you: bool,
    pub question: Option<String>,
}

pub(crate) fn clip(text: &str, max: usize) -> String {
    let t = text.trim();
    if t.chars().count() <= max {
        t.to_string()
    } else {
        format!("{}…", t.chars().take(max).collect::<String>().trim_end())
    }
}

fn asks_question(text: &str) -> bool {
    text.trim().lines().rev().find(|l| !l.trim().is_empty()).is_some_and(|l| l.trim().ends_with('?'))
}

/// `{ "summary": string, "needsYou": boolean, "question"?: string }` from the report model.
pub fn parse_report(v: &Value) -> Option<Report> {
    let summary = v["summary"].as_str().map(str::trim).filter(|s| !s.is_empty())?;
    let question = v["question"].as_str().map(str::trim).filter(|q| !q.is_empty()).map(String::from);
    let needs_you = v["needsYou"].as_bool().unwrap_or(false);
    Some(Report { summary: clip(summary, SUMMARY_CHARS), needs_you, question: question.filter(|_| needs_you) })
}

/// Used when the report model is Off, slow or wrong: the agent's own last message, trimmed.
pub fn fallback_report(last_text: Option<&str>) -> Report {
    match last_text.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => Report { summary: clip(t, SUMMARY_CHARS), needs_you: asks_question(t), question: None },
        None => Report { summary: "Finished.".into(), needs_you: false, question: None },
    }
}

/// The text to post: the summary, plus the question when it isn't already part of it.
pub fn report_text(r: &Report) -> String {
    match r.question.as_deref() {
        Some(q) if !r.summary.contains(q) => format!("{}\n\n{q}", r.summary),
        _ => r.summary.clone(),
    }
}

pub(crate) const REPORT_SYSTEM: &str = "You write the one report a coworker sends back after finishing a turn of work. Reply with JSON only. \
`summary`: 1 to 3 plain sentences saying what was done and where the result is (branch, PR link, files), no markdown headings. \
`needsYou`: true only if the coworker explicitly asks the person a question or says it cannot continue without a decision. \
A short or terse reply (even a single word), or a reply that merely completes the request, is finished work: needsYou false. \
`question`: when needsYou, the exact question to put to them, otherwise omit.";

pub(crate) fn report_schema() -> Value {
    serde_json::json!({
        "type": "object",
        "properties": { "summary": { "type": "string" }, "needsYou": { "type": "boolean" }, "question": { "type": "string" } },
        "required": ["summary", "needsYou"],
    })
}

pub(crate) fn report_prompt(name: &str, digest: &[String], files: &[String]) -> String {
    let files_line = if files.is_empty() {
        "No files were changed.".to_string()
    } else {
        format!("Changed files ({}): {}", files.len(), files.iter().take(12).cloned().collect::<Vec<_>>().join(", "))
    };
    let said = digest.iter().map(|d| clip(d, 1500)).collect::<Vec<_>>().join("\n---\n");
    format!("Agent: {name}\n{files_line}\nTheir last message(s) this turn:\n{said}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_parse_and_fall_back() {
        let ok = parse_report(&serde_json::json!({ "summary": " Fixed it on branch x. ", "needsYou": true, "question": "Merge now?" })).unwrap();
        assert_eq!(ok, Report { summary: "Fixed it on branch x.".into(), needs_you: true, question: Some("Merge now?".into()) });
        assert_eq!(report_text(&ok), "Fixed it on branch x.\n\nMerge now?");
        // A question only counts when the agent is blocked on it.
        let quiet = parse_report(&serde_json::json!({ "summary": "Done.", "needsYou": false, "question": "Anything else?" })).unwrap();
        assert_eq!((quiet.needs_you, quiet.question), (false, None));
        assert!(parse_report(&serde_json::json!({ "summary": "  ", "needsYou": false })).is_none());
        assert!(parse_report(&serde_json::json!({ "needsYou": true })).is_none());
        // Fallback: the agent's own last message, trimmed; a trailing question keeps the task waiting.
        let long = "x".repeat(2000);
        let f = fallback_report(Some(&long));
        assert_eq!(f.summary.chars().count(), SUMMARY_CHARS + 1);
        assert!(f.summary.ends_with('…') && !f.needs_you);
        assert!(!fallback_report(Some("set")).needs_you);
        assert!(REPORT_SYSTEM.contains("single word"));
        assert!(fallback_report(Some("Added the test.\n\nShould I also update the docs?")).needs_you);
        assert_eq!(fallback_report(None).summary, "Finished.");
        assert_eq!(fallback_report(Some("   ")).summary, "Finished.");
        // The summary already contains the question: not repeated.
        let dup = Report { summary: "Should I merge?".into(), needs_you: true, question: Some("Should I merge?".into()) };
        assert_eq!(report_text(&dup), "Should I merge?");
    }
}
