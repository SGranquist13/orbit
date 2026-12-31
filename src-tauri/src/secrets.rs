//! Protect credentials with user-scoped Windows DPAPI. Never downgrade on read failure.
use anyhow::Context;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;

const PREFIX: &str = "dpapi:v1:";

fn sensitive(key: &str) -> bool {
    key.starts_with("secret:")
        || matches!(key, "app_settings" | "remote_keypair" | "mcp_server_token" | "mcp_servers")
}

#[cfg(windows)]
fn transform(key: &str, bytes: &[u8], encrypt: bool) -> anyhow::Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let blob = |s: &[u8]| -> anyhow::Result<CRYPT_INTEGER_BLOB> {
        Ok(CRYPT_INTEGER_BLOB {
            cbData: s.len().try_into()?,
            pbData: s.as_ptr().cast_mut(),
        })
    };
    let input = blob(bytes)?;
    let entropy = blob(key.as_bytes())?;
    let mut out = CRYPT_INTEGER_BLOB::default();
    // Both inputs live through the call. DPAPI owns the output until LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        anyhow::ensure!(
            ok != 0,
            "Windows could not access this credential. Check your Windows account."
        );
        let result = if out.cbData == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec()
        };
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}

#[cfg(not(windows))]
fn transform(_: &str, _: &[u8], _: bool) -> anyhow::Result<Vec<u8>> {
    anyhow::bail!("Credential storage requires Windows DPAPI")
}

pub fn seal(key: &str, value: &str) -> anyhow::Result<String> {
    if !sensitive(key) {
        return Ok(value.into());
    }
    Ok(format!(
        "{PREFIX}{}",
        STANDARD.encode(transform(key, value.as_bytes(), true)?)
    ))
}

pub fn open(key: &str, value: String) -> anyhow::Result<String> {
    if !sensitive(key) {
        return Ok(value);
    }
    let encoded = value
        .strip_prefix(PREFIX)
        .context("Unprotected credential")?;
    Ok(String::from_utf8(transform(
        key,
        &STANDARD.decode(encoded)?,
        false,
    )?)?)
}

pub fn migrate(conn: &Connection) -> anyhow::Result<()> {
    let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    for (key, value) in rows {
        if sensitive(&key) && !value.starts_with(PREFIX) {
            conn.execute(
                "UPDATE settings SET value=?1 WHERE key=?2",
                [seal(&key, &value)?, key],
            )?;
        }
    }
    Ok(())
}

#[cfg(all(test, windows))]
#[test]
fn protects_live_and_backup_credentials() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("state.db");
    let legacy = Connection::open(&path)?;
    legacy.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)")?;
    let keys = [
        "app_settings",
        "secret:linear_api_key",
        "secret:slack_app_token",
        "secret:slack_bot_token",
        "remote_keypair",
        "mcp_server_token",
        "mcp_servers",
    ];
    let marker = "known-secret-123456";
    for key in keys {
        legacy.execute("INSERT INTO settings VALUES (?,?)", [key, marker])?;
    }
    drop(legacy);
    let db = crate::db::Db::open(&path)?;
    for key in keys {
        assert_eq!(db.setting(key)?.as_deref(), Some(marker));
        db.set_setting(key, "changed")?;
        assert_eq!(db.setting(key)?.as_deref(), Some("changed"));
    }
    db.conn
        .execute("UPDATE settings SET value='dpapi:v1:YWJj'", [])?;
    assert!(db.setting("remote_keypair").is_err());
    drop(db);
    let backup = std::fs::read_dir(path.with_extension("db.backups"))?
        .next()
        .unwrap()?
        .path();
    for file in [path, backup] {
        assert!(!std::fs::read(file)?
            .windows(marker.len())
            .any(|w| w == marker.as_bytes()));
    }
    Ok(())
}
