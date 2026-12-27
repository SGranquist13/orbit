//! The toolbox tables of `state.db`: the user's toolboxes, project bindings and command approvals.
use super::config::Toolbox;
use crate::db::{now, Db};
use rusqlite::{params, OptionalExtension};

impl Db {
    pub fn saved_toolboxes(&self) -> anyhow::Result<Vec<Toolbox>> {
        let mut stmt = self.conn.prepare("SELECT json FROM toolboxes")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        // A row a newer or older Orbit wrote differently is left alone rather than failing the list.
        let mut list: Vec<Toolbox> = rows.iter().filter_map(|j| serde_json::from_str(j).ok()).collect();
        list.sort_by_key(|t| t.name.to_lowercase());
        Ok(list)
    }

    pub fn saved_toolbox(&self, id: &str) -> anyhow::Result<Option<Toolbox>> {
        let json: Option<String> = self.conn.query_row("SELECT json FROM toolboxes WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        Ok(json.and_then(|j| serde_json::from_str(&j).ok()))
    }

    pub fn save_toolbox(&self, t: &Toolbox) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO toolboxes (id, json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET json = ?2, updated_at = ?3",
            params![t.id, serde_json::to_string(t)?, now()],
        )?;
        Ok(())
    }

    pub fn delete_toolbox(&self, id: &str) -> anyhow::Result<()> {
        self.conn.execute("DELETE FROM toolboxes WHERE id = ?1", [id])?;
        self.conn.execute("DELETE FROM toolbox_bindings WHERE toolbox_id = ?1", [id])?;
        Ok(())
    }

    pub fn bound_toolbox(&self, repo_id: &str) -> anyhow::Result<Option<String>> {
        Ok(self.conn.query_row("SELECT toolbox_id FROM toolbox_bindings WHERE repo_id = ?1", [repo_id], |r| r.get(0)).optional()?)
    }

    pub fn bind_toolbox(&self, repo_id: &str, toolbox_id: Option<&str>) -> anyhow::Result<()> {
        match toolbox_id {
            Some(id) => self.conn.execute(
                "INSERT INTO toolbox_bindings (repo_id, toolbox_id) VALUES (?1, ?2) ON CONFLICT(repo_id) DO UPDATE SET toolbox_id = ?2",
                params![repo_id, id],
            )?,
            None => self.conn.execute("DELETE FROM toolbox_bindings WHERE repo_id = ?1", [repo_id])?,
        };
        Ok(())
    }

    /// Only the last approval counts, so any change to the commands asks again.
    pub fn commands_approved(&self, repo_id: &str, hash: &str) -> anyhow::Result<bool> {
        let approved: Option<String> = self.conn.query_row("SELECT hash FROM toolbox_approvals WHERE repo_id = ?1", [repo_id], |r| r.get(0)).optional()?;
        Ok(approved.as_deref() == Some(hash))
    }

    pub fn approve_commands(&self, repo_id: &str, hash: &str) -> anyhow::Result<()> {
        self.conn.execute(
            "INSERT INTO toolbox_approvals (repo_id, hash) VALUES (?1, ?2) ON CONFLICT(repo_id) DO UPDATE SET hash = ?2",
            params![repo_id, hash],
        )?;
        Ok(())
    }
}
