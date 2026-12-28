//! Persistent event search. The regular table also supports builds without FTS5.
use crate::{agent::AgentEvent, db::Db, AppState, CmdResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

pub fn initialize(c: &Connection) -> anyhow::Result<bool> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS transcript_index(seq INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS transcript_index_workspace ON transcript_index(workspace_id);
        CREATE TABLE IF NOT EXISTS transcript_backfill(id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL);
        INSERT OR IGNORE INTO transcript_backfill VALUES(1,0);")?;
    // Probe the linked SQLite, rather than trusting a compile option string.
    let fts = c.execute_batch("CREATE VIRTUAL TABLE IF NOT EXISTS transcript_fts USING fts5(text, tokenize='unicode61');").is_ok();
    if fts {
        c.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS transcript_ai AFTER INSERT ON transcript_index BEGIN
            INSERT INTO transcript_fts(rowid,text) VALUES(new.seq,new.text); END;
            CREATE TRIGGER IF NOT EXISTS transcript_ad AFTER DELETE ON transcript_index BEGIN
            DELETE FROM transcript_fts WHERE rowid=old.seq; END;",
        )?;
    }
    Ok(fts)
}
fn searchable(ev: &AgentEvent) -> Option<(&'static str, String)> {
    match ev {
        AgentEvent::UserMessage { text, skill, .. } => Some((
            "userMessage",
            format!("{} {text}", skill.as_deref().unwrap_or("")),
        )),
        AgentEvent::Message { text } => Some(("message", text.clone())),
        AgentEvent::ToolCall { name, input, .. } => {
            let mut values = vec![name.clone()];
            for key in [
                "file_path",
                "path",
                "command",
                "notebook_path",
                "files",
                "paths",
            ] {
                if let Some(v) = input.get(key) {
                    values.push(
                        v.as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| v.to_string()),
                    );
                }
            }
            Some(("toolCall", values.join(" ")))
        }
        AgentEvent::Error { message } => Some(("error", message.clone())),
        AgentEvent::ToolResult {
            output,
            is_error: true,
            ..
        } => Some(("error", output.clone())),
        AgentEvent::TurnCompleted { error: Some(e), .. } => Some(("error", e.clone())),
        AgentEvent::Exited {
            code: Some(c),
            stderr,
        } if *c != 0 => Some(("error", stderr.clone())),
        _ => None,
    }
}
impl Db {
    pub(crate) fn index_transcript(
        &self,
        seq: i64,
        ws: &str,
        ev: &AgentEvent,
    ) -> anyhow::Result<()> {
        if let Some((kind, text)) = searchable(ev) {
            self.conn.execute(
                "INSERT OR IGNORE INTO transcript_index VALUES(?1,?2,?3,?4)",
                params![seq, ws, kind, text],
            )?;
        }
        Ok(())
    }
    // Cursor advances over ALL events, including unsupported older schemas. Transactions make
    // each chunk resumable after a crash; inserts during the backfill are indexed immediately.
    pub(crate) fn backfill_transcripts(&self, size: i64) -> anyhow::Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let rows = {
            let mut stmt = self.conn.prepare("SELECT seq,workspace_id,payload FROM events WHERE seq > (SELECT seq FROM transcript_backfill WHERE id=1) ORDER BY seq LIMIT ?1")?;
            let rows = stmt
                .query_map([size.clamp(1, 500)], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        for (seq, ws, payload) in &rows {
            if let Ok(ev) = serde_json::from_str(payload) {
                self.index_transcript(*seq, ws, &ev)?;
            }
        }
        if let Some((seq, ..)) = rows.last() {
            self.conn
                .execute("UPDATE transcript_backfill SET seq=?1 WHERE id=1", [seq])?;
        }
        tx.commit()?;
        Ok(rows.len())
    }
    pub fn search_transcripts(&self, query: &str, f: &Filters) -> anyhow::Result<Vec<Hit>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(vec![]);
        }
        anyhow::ensure!(query.len() <= 2048, "Search query is too long");
        let touched = query.strip_prefix("who touched ");
        let use_fts = self.transcript_fts;
        let needle = touched.unwrap_or(query).trim().replace('\\', "/");
        if needle.is_empty() {
            return Ok(vec![]);
        }
        let expression = if use_fts {
            fts_query(&needle)
        } else {
            format!(
                "%{}%",
                needle
                    .replace('!', "!!")
                    .replace('%', "!%")
                    .replace('_', "!_")
            )
        };
        if expression.is_empty() {
            return Ok(vec![]);
        }
        let (snippet, join, condition) = if use_fts {
            (
                "snippet(transcript_fts,0,'[[',']]',' ... ',36)",
                "JOIN transcript_fts ON transcript_fts.rowid=i.seq",
                "transcript_fts MATCH ?1",
            )
        } else {
            // Bounded fallback scan, deliberately no unbounded LIKE over the events table.
            ("substr(i.text,1,480)", "", "i.seq IN (SELECT seq FROM transcript_index ORDER BY seq DESC LIMIT 10000) AND replace(i.text,char(92),'/') LIKE ?1 ESCAPE '!'")
        };
        let sql = format!("SELECT w.id,w.name,w.archived,i.seq,i.kind,{snippet},e.ts FROM transcript_index i JOIN events e ON e.seq=i.seq JOIN workspaces w ON w.id=i.workspace_id {join}
            WHERE {condition} AND e.rewound=0 AND (?2 IS NULL OR w.repo_id=?2) AND (?3 IS NULL OR w.agent=?3) AND (?4 IS NULL OR i.kind=?4) AND (?5 IS NULL OR e.ts>=?5) AND (?6=0 OR (i.kind='toolCall' AND EXISTS(SELECT 1 FROM json_tree(e.payload,'$.input') j WHERE j.type='text' AND (j.key IN ('path','file_path','notebook_path','command','cmd') OR j.fullkey LIKE '%.files%' OR j.fullkey LIKE '%.paths%') AND instr(lower(replace(j.value,char(92),'/')),lower(?7))>0))) ORDER BY e.ts DESC,i.seq DESC LIMIT 200");
        let mut stmt = self.conn.prepare(&sql)?;
        let hits = stmt
            .query_map(
                params![
                    expression,
                    f.repo,
                    f.agent,
                    f.kind,
                    f.since,
                    touched.is_some(),
                    needle
                ],
                |r| {
                    Ok(Hit {
                        workspace_id: r.get(0)?,
                        workspace_name: r.get(1)?,
                        archived: r.get(2)?,
                        seq: r.get(3)?,
                        kind: r.get(4)?,
                        snippet: r.get(5)?,
                        ts: r.get(6)?,
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(hits)
    }
}
// Quote user input as literal phrases: paths and punctuation cannot become FTS operators.
fn fts_query(query: &str) -> String {
    query
        .split_whitespace()
        .filter(|s| s.chars().any(char::is_alphanumeric))
        .take(32)
        .map(|s| format!("\"{}\"", s.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ")
}
#[derive(Default, Deserialize)]
pub struct Filters {
    pub repo: Option<String>,
    pub agent: Option<String>,
    pub kind: Option<String>,
    pub since: Option<i64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub workspace_id: String,
    pub workspace_name: String,
    pub archived: bool,
    pub seq: i64,
    pub kind: String,
    pub snippet: String,
    pub ts: i64,
}
#[tauri::command]
pub fn search_transcripts(
    state: tauri::State<'_, AppState>,
    query: String,
    filters: Filters,
) -> CmdResult<Vec<Hit>> {
    state
        .db()
        .search_transcripts(&query, &filters)
        .map_err(crate::err)
}
pub fn start(state: AppState) {
    std::thread::spawn(move || loop {
        // Release the app's DB mutex between small batches, giving interactive work priority.
        std::thread::sleep(std::time::Duration::from_millis(100));
        let n = state.db().backfill_transcripts(250);
        match n {
            Ok(0) => break,
            Ok(_) => {}
            Err(e) => {
                eprintln!("transcript backfill: {e}");
                break;
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    fn seed(db: &Db) {
        db.conn.execute_batch("INSERT INTO repos(id,name,path,base_branch,created_at) VALUES('r','repo','/repo','main',0);
            INSERT INTO workspaces(id,repo_id,name,branch,path,agent,status,created_at,updated_at) VALUES('w','r','Run','main','/repo','claude','done',0,0);") .unwrap();
    }
    #[test]
    fn tokenization_and_filters() {
        let db = Db::memory();
        seed(&db);
        assert!(db.transcript_fts);
        db.append_event("w", &AgentEvent::ToolCall{id:"t".into(),name:"Edit".into(),input:serde_json::json!({"path":"src/auth/session.ts", "command":"handleUserSession"})}).unwrap();
        for q in [
            "src/auth/session.ts",
            "handleUserSession",
            "session",
            "who touched src/auth",
        ] {
            assert_eq!(
                db.search_transcripts(q, &Filters::default()).unwrap().len(),
                1,
                "{q}"
            );
        }
        assert!(db
            .search_transcripts("who touched Edit", &Filters::default())
            .unwrap()
            .is_empty());
        assert!(db
            .search_transcripts("handleUser", &Filters::default())
            .unwrap()
            .is_empty());
        assert!(db
            .search_transcripts("\" OR *", &Filters::default())
            .is_ok());
        db.archive_workspace("w").unwrap();
        assert!(
            db.search_transcripts("session", &Filters::default())
                .unwrap()[0]
                .archived
        );
        assert!(db
            .search_transcripts(
                "session",
                &Filters {
                    agent: Some("codex".into()),
                    ..Default::default()
                }
            )
            .unwrap()
            .is_empty());
        db.rewind_events("w", 0, "test").unwrap();
        assert!(db
            .search_transcripts("session", &Filters::default())
            .unwrap()
            .is_empty());
    }
    #[test]
    fn backfill_chunks_resume_and_fallback() {
        let mut db = Db::memory();
        seed(&db);
        for _ in 0..7 {
            db.conn
                .execute(
                    "INSERT INTO events(workspace_id,ts,payload) VALUES('w',0,?1)",
                    [r#"{"type":"message","text":"needle"}"#],
                )
                .unwrap();
        }
        assert_eq!(db.backfill_transcripts(3).unwrap(), 3);
        assert_eq!(
            db.search_transcripts("needle", &Filters::default())
                .unwrap()
                .len(),
            3
        );
        assert_eq!(db.backfill_transcripts(3).unwrap(), 3);
        assert_eq!(db.backfill_transcripts(3).unwrap(), 1);
        assert_eq!(db.backfill_transcripts(3).unwrap(), 0);
        db.transcript_fts = false;
        assert_eq!(
            db.search_transcripts("needle", &Filters::default())
                .unwrap()
                .len(),
            7
        );
        assert!(db
            .search_transcripts("%", &Filters::default())
            .unwrap()
            .is_empty());
    }
}
