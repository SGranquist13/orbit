//! "Try it on a sample project": a tiny git repository with one failing test, made in a folder that
//! did not exist before, then added like any folder the user picked (and trusted only if they say so).

use std::path::{Path, PathBuf};

const FILES: &[(&str, &str)] = &[
    ("README.md", "# Orbit sample\n\nA tiny shopping cart, here so you can try Orbit on something safe to break.\n\nOne test fails: the total ignores how many of each item are in the cart.\n\n    npm test\n\nTry asking an agent: \"Fix the failing test.\"\n\nDelete this folder whenever you like.\n"),
    ("package.json", "{\n  \"name\": \"orbit-sample\",\n  \"private\": true,\n  \"type\": \"module\",\n  \"scripts\": {\n    \"test\": \"node --test\"\n  }\n}\n"),
    ("src/cart.js", "// Each item is { name, price, quantity }. Prices are in cents.\nexport function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n\nexport function format(cents) {\n  return `$${(cents / 100).toFixed(2)}`;\n}\n"),
    ("test/cart.test.js", "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { format, total } from \"../src/cart.js\";\n\ntest(\"formats cents as dollars\", () => {\n  assert.equal(format(1250), \"$12.50\");\n});\n\ntest(\"counts every unit of an item\", () => {\n  assert.equal(total([{ name: \"Mug\", price: 900, quantity: 3 }]), 2700);\n});\n"),
];

/// Makes `orbit-sample` (or `orbit-sample-2`, …) under `parent`. Nothing that exists is touched.
pub fn create(parent: &Path) -> anyhow::Result<PathBuf> {
    std::fs::create_dir_all(parent)?;
    let mut made = None;
    for n in 1..100 {
        let name = if n == 1 { "orbit-sample".to_string() } else { format!("orbit-sample-{n}") };
        let dir = parent.join(name);
        // `create_dir` fails on anything already there, so two calls can't share a folder either.
        match std::fs::create_dir(&dir) {
            Ok(()) => {
                made = Some(dir);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    let dir = made.ok_or_else(|| anyhow::anyhow!("there are already many orbit-sample folders in {}", parent.display()))?;
    if let Err(e) = fill(&dir) {
        // Only the folder made just above.
        let _ = std::fs::remove_dir_all(&dir);
        return Err(e);
    }
    Ok(dir)
}

fn fill(dir: &Path) -> anyhow::Result<()> {
    for (path, text) in FILES {
        let file = dir.join(path);
        std::fs::create_dir_all(file.parent().expect("every file is inside the folder"))?;
        std::fs::write(file, text)?;
    }
    crate::git::run(dir, &["init", "-q"])?;
    crate::git::run(dir, &["symbolic-ref", "HEAD", "refs/heads/main"])?;
    crate::git::run(dir, &["add", "-A"])?;
    // Named here so it works on a PC where git has no identity yet.
    crate::git::run(dir, &["-c", "user.name=Orbit", "-c", "user.email=sample@orbit.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Add a small cart with one failing test"])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn makes_a_committed_repo_and_never_reuses_a_folder() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("orbit-sample")).unwrap();
        std::fs::write(tmp.path().join("orbit-sample/keep.txt"), "mine").unwrap();
        let dir = super::create(tmp.path()).unwrap();
        assert_eq!(dir, tmp.path().join("orbit-sample-2"));
        assert_eq!(crate::git::run(&dir, &["rev-list", "--count", "HEAD"]).unwrap(), "1");
        assert_eq!(crate::git::run(&dir, &["status", "--porcelain"]).unwrap(), "");
        assert_eq!(crate::git::run(&dir, &["branch", "--show-current"]).unwrap(), "main");
        assert_eq!(std::fs::read_to_string(tmp.path().join("orbit-sample/keep.txt")).unwrap(), "mine");
        assert!(!tmp.path().join("orbit-sample/.git").exists());
    }
}
