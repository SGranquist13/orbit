//! Secret masking for everything a run shows, stores or sends to a model.
use std::io::Read;
use std::path::Path;

const MASK: &str = "[masked]";
const MIN_SECRET: usize = 6;

/// Values to blank out: `.env` files of the project and environment variables that look secret.
#[derive(Debug, Clone, Default)]
pub struct Masker {
    /// Longest first, so a secret containing another is replaced whole.
    secrets: Vec<String>,
}

fn secret_name(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    if matches!(n.as_str(), "PWD" | "OLDPWD") || n.contains("AUTHOR") {
        return false;
    }
    ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "CREDENTIAL", "PRIVATE", "CONNECTIONSTRING", "CONNECTION_STRING", "AUTH", "DSN", "_PWD", "_PASS"]
        .iter()
        .any(|part| n.contains(part))
}

/// The values of a dotenv file, including quoted values that span lines.
fn dotenv_values(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some((_, value)) = line.split_once('=') else { continue };
        let value = value.trim();
        match value.chars().next() {
            Some(quote @ ('"' | '\'')) => {
                let mut body = value[1..].to_string();
                while !body.contains(quote) {
                    let Some(next) = lines.next() else { break };
                    body.push('\n');
                    body.push_str(next);
                }
                out.push(body.split(quote).next().unwrap_or_default().to_string());
            }
            _ => out.push(value.split(" #").next().unwrap_or_default().trim().to_string()),
        }
    }
    out
}

fn env_files(dir: &Path, depth: usize, found: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten().take(2000) {
        if found.len() >= 50 {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if depth > 0 && !matches!(name.as_str(), ".git" | "node_modules" | "target" | "bin" | "obj") {
                env_files(&entry.path(), depth - 1, found);
            }
        } else if (name == ".env" || name.starts_with(".env.") || name.ends_with(".env"))
            && ![".example", ".sample", ".template"].iter().any(|s| name.ends_with(s))
        {
            found.push(entry.path());
        }
    }
}

impl Masker {
    pub fn new(values: impl IntoIterator<Item = String>) -> Self {
        // Output is masked line by line, so each line of a long value is a secret of its own.
        let mut secrets: Vec<String> = values
            .into_iter()
            .flat_map(|v| v.split(['\n', '\r']).chain(v.split("\\n")).map(|l| l.trim().to_string()).collect::<Vec<_>>())
            .filter(|v| v.chars().count() >= MIN_SECRET && v != MASK)
            .collect();
        secrets.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
        secrets.dedup();
        Masker { secrets }
    }

    /// Reads the `.env` files under each of `dirs` and this process's secret-looking variables.
    pub fn load(dirs: &[&Path]) -> Self {
        let mut values: Vec<String> = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .filter(|(k, _)| secret_name(k))
            .map(|(_, v)| v)
            .collect();
        for dir in dirs {
            let mut files = vec![];
            env_files(dir, 3, &mut files);
            for file in files {
                let mut text = String::new();
                // A linked .env is still read: its values are what the commands see.
                if std::fs::metadata(&file).is_ok_and(|m| m.is_file()) && std::fs::File::open(&file).and_then(|f| f.take(64 * 1024).read_to_string(&mut text)).is_ok() {
                    values.extend(dotenv_values(&text));
                }
            }
        }
        Masker::new(values)
    }

    pub fn mask(&self, text: &str) -> String {
        let mut out = text.to_string();
        for secret in &self.secrets {
            if out.contains(secret.as_str()) {
                out = out.replace(secret.as_str(), MASK);
            }
        }
        out
    }

    /// Masks every string inside a JSON value.
    pub fn mask_json(&self, value: &mut serde_json::Value) {
        match value {
            serde_json::Value::String(s) => *s = self.mask(s),
            serde_json::Value::Array(a) => a.iter_mut().for_each(|v| self.mask_json(v)),
            serde_json::Value::Object(o) => o.values_mut().for_each(|v| self.mask_json(v)),
            _ => {}
        }
    }

    /// The length of the longest secret, in bytes.
    pub fn longest(&self) -> usize {
        self.secrets.first().map_or(0, String::len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotenv_values_and_secret_names_are_masked() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("api")).unwrap();
        std::fs::write(
            tmp.path().join(".env"),
            "# c\nexport A=hunter22\nB=\"quoted value\" \nC=short\nD='multi-line-one\nmulti-line-two'\nE=plain123 # note\n",
        )
        .unwrap();
        std::fs::write(tmp.path().join("api/.env.local"), "F=nested-secret\n").unwrap();
        std::fs::write(tmp.path().join(".env.example"), "G=placeholder-value\n").unwrap();
        let m = Masker::load(&[tmp.path()]);
        let text = "hunter22 quoted value short multi-line-one multi-line-two plain123 nested-secret placeholder-value";
        assert_eq!(m.mask(text), "[masked] [masked] short [masked] [masked] [masked] [masked] placeholder-value");
        for name in ["API_KEY", "gh_token", "DB_PASSWORD", "Npm_Auth", "SENTRY_DSN"] {
            assert!(secret_name(name), "{name}");
        }
        for name in ["PATH", "PWD", "HOME", "GIT_AUTHOR_NAME"] {
            assert!(!secret_name(name), "{name}");
        }
        assert_eq!(Masker::new(["abcdef".into(), "abcdefghij".into()]).mask("abcdefghij abcdef"), "[masked] [masked]");
    }
}
