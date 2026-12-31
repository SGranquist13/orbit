//! Stacked branches: split a workspace's large change into an ordered stack of small PRs, each based on
//! the one below, and keep the stack rebased as the lower PRs merge.
//!
//! Layout: for layer i the branch `<ws-branch>-stack-<i>-<slug>` starts at the previous layer (layer 1 at
//! the merge base with base) and adds that layer's files as they are on the workspace branch, so the last
//! layer's tree equals the workspace's. Git work runs in the workspace worktree under `trunk::lock()`,
//! only while the agent is idle and the tree is clean, and puts the worktree back on the workspace branch.
use crate::{git, AppState, CmdResult};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use crate::AppHandle;
use tauri::State;

pub const MIN_LAYERS: usize = 2;
pub const MAX_LAYERS: usize = 6;
/// The stack refresh piggybacks on the PR status poll; this keeps it to about one `gh` round per minute.
const MIN_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StackFile {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
}

/// One proposed (or edited) layer, before any branch exists.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanLayer {
    pub title: String,
    #[serde(default)]
    pub body: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StackPlan {
    pub files: Vec<StackFile>,
    pub total_lines: u32,
    pub layers: Vec<PlanLayer>,
    /// The model's answer was unusable, so the layers are one per top-level directory.
    pub fallback: bool,
    /// The change is bigger than `stackSuggestLines`.
    pub suggested: bool,
}

/// A layer of a created stack with what the last refresh learned about its PR.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StackLayer {
    pub branch: String,
    pub title: String,
    pub body: String,
    pub files: Vec<String>,
    pub pr_number: Option<u64>,
    pub url: Option<String>,
    /// OPEN | CLOSED | MERGED, or empty before the first refresh.
    pub state: String,
    pub is_draft: bool,
    pub checks_passed: u32,
    pub checks_failed: u32,
    pub checks_pending: u32,
    pub review_decision: String,
    /// The branch the PR targets: the previous layer's branch, or the repo base once the layers below merged.
    pub base_branch: String,
    /// Head of the branch when the layers above were last based on it (the `--onto` upstream on a restack).
    pub tip: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stack {
    pub workspace_id: String,
    pub base: String,
    pub layers: Vec<StackLayer>,
    /// ok | needsRebase
    pub state: String,
    pub note: Option<String>,
    pub created_at: i64,
}

// ---- pure logic ----

/// Every changed file exactly once, no empty layer, 2 to 6 layers.
pub fn validate_layers(layers: &[PlanLayer], files: &[String]) -> Result<(), String> {
    if !(MIN_LAYERS..=MAX_LAYERS).contains(&layers.len()) {
        return Err(format!("A stack needs {MIN_LAYERS} to {MAX_LAYERS} layers (got {})", layers.len()));
    }
    let known: HashSet<&str> = files.iter().map(String::as_str).collect();
    let mut seen: HashSet<&str> = HashSet::new();
    for (i, layer) in layers.iter().enumerate() {
        if layer.title.trim().is_empty() {
            return Err(format!("Layer {} has no title", i + 1));
        }
        if layer.files.is_empty() {
            return Err(format!("Layer {} has no files", i + 1));
        }
        for f in &layer.files {
            if !known.contains(f.as_str()) {
                return Err(format!("{f} is not part of this change"));
            }
            if !seen.insert(f.as_str()) {
                return Err(format!("{f} is in more than one layer"));
            }
        }
    }
    match files.iter().find(|f| !seen.contains(f.as_str())) {
        Some(f) => Err(format!("{f} is not in any layer")),
        None => Ok(()),
    }
}

fn top_dir(path: &str) -> &str {
    path.split_once('/').map_or("(root)", |(d, _)| d)
}

/// One layer per top-level directory (root files together), at most 6: the rest join the last layer. A
/// change in one directory is split into two halves so there is always something to stack.
pub fn fallback_layers(files: &[String]) -> Vec<PlanLayer> {
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    let mut sorted: Vec<&String> = files.iter().collect();
    sorted.sort();
    for f in sorted {
        let dir = top_dir(f);
        match groups.iter_mut().find(|(d, _)| d == dir) {
            Some((_, v)) => v.push(f.clone()),
            None => groups.push((dir.to_string(), vec![f.clone()])),
        }
    }
    if groups.len() == 1 && files.len() >= 2 {
        let (dir, all) = groups.remove(0);
        let mid = all.len().div_ceil(2);
        groups.push((format!("{dir} (part 1)"), all[..mid].to_vec()));
        groups.push((format!("{dir} (part 2)"), all[mid..].to_vec()));
    }
    while groups.len() > MAX_LAYERS {
        let (_, extra) = groups.pop().unwrap();
        groups.last_mut().unwrap().1.extend(extra);
    }
    groups
        .into_iter()
        .map(|(dir, files)| PlanLayer { title: format!("Changes in {dir}"), body: String::new(), files })
        .collect()
}

/// The model's reply (`{"layers": [{title, body, files}]}`) if it is a valid plan for `files`.
pub fn parse_plan(reply: &Value, files: &[String]) -> Option<Vec<PlanLayer>> {
    let layers: Vec<PlanLayer> = serde_json::from_value(reply.get("layers")?.clone()).ok()?;
    validate_layers(&layers, files).ok()?;
    Some(layers)
}

/// Files of layers `1..=upto` (1-based), in layer order: what layer `upto`'s tree adds over the base.
pub fn cumulative_files(layers: &[PlanLayer], upto: usize) -> Vec<String> {
    layers.iter().take(upto).flat_map(|l| l.files.iter().cloned()).collect()
}

/// `<ws-branch>-stack-<i>-<slug>`, `i` counting from 1.
pub fn layer_branch(ws_branch: &str, i: usize, title: &str) -> String {
    let slug: String = git::slugify(title).chars().take(30).collect();
    format!("{ws_branch}-stack-{i}-{}", slug.trim_end_matches('-'))
}

/// The PR body: "Part i of n", the layer's description and (once every PR exists) links to the whole stack.
pub fn pr_body(i: usize, n: usize, body: &str, links: &[(Option<u64>, &str)]) -> String {
    let mut out = format!("Part {i} of {n}\n\n");
    if !body.trim().is_empty() {
        out.push_str(body.trim());
        out.push_str("\n\n");
    }
    if links.iter().any(|(num, _)| num.is_some()) {
        out.push_str("Stack:\n");
        for (k, (num, title)) in links.iter().enumerate() {
            let mark = if k + 1 == i { " (this PR)" } else { "" };
            match num {
                Some(num) => out.push_str(&format!("{}. #{num} {title}{mark}\n", k + 1)),
                None => out.push_str(&format!("{}. {title}{mark}\n", k + 1)),
            }
        }
    }
    out.trim_end().to_string()
}

/// Where a restack starts, if one is due.
#[derive(Debug, PartialEq)]
pub enum Restack {
    Nothing,
    /// Every layer is merged.
    Done,
    /// The layers below this index (0-based) are merged; it and the ones above need the new base.
    From(usize),
}

/// The lowest open layer after a run of merged ones is retargeted to `base` and rebased, along with
/// everything above it. `stuck` retries a restack that stopped on a conflict.
pub fn restack_decision(layers: &[StackLayer], base: &str, stuck: bool) -> Restack {
    let merged = layers.iter().take_while(|l| l.state == "MERGED").count();
    if layers.is_empty() || merged == 0 {
        return Restack::Nothing;
    }
    if merged == layers.len() {
        return Restack::Done;
    }
    let next = &layers[merged];
    if next.state != "OPEN" {
        return Restack::Nothing;
    }
    if stuck || next.base_branch != base {
        Restack::From(merged)
    } else {
        Restack::Nothing
    }
}

pub fn plan_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "layers": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": { "title": { "type": "string" }, "body": { "type": "string" }, "files": { "type": "array", "items": { "type": "string" } } },
                    "required": ["title", "body", "files"]
                }
            }
        },
        "required": ["layers"]
    })
}

pub const PLAN_SYSTEM: &str = "You split one large code change into a stack of small pull requests that are reviewed and merged in order. Reply with JSON only.";

pub fn plan_prompt(files: &[StackFile], diff: &str) -> String {
    let mut list = String::new();
    for f in files {
        list.push_str(&format!("{} (+{} -{})\n", f.path, f.additions, f.deletions));
    }
    format!(
        "Split these changed files into {MIN_LAYERS} to {MAX_LAYERS} ordered layers, each becoming one pull request based on the one before it.\n\
         Rules: every file appears in exactly one layer, written exactly as listed; no layer is empty; a layer must not depend on code from a later layer, so put foundations first (types, schema, config), then logic, then UI, then tests that need everything. Each layer gets a short imperative title and a one or two sentence body saying what it does and why it comes at this point.\n\n\
         Changed files:\n{list}\nDiff (may be cut short):\n{diff}"
    )
}

/// The brief for the agent when a restack hit a conflict.
pub fn resolve_brief(stack: &Stack, ws_branch: &str) -> String {
    let mut out = format!(
        "Orbit tried to keep your PR stack up to date after a lower PR merged into `{}` and hit a conflict.\n{}\nThe stack branches, bottom to top:\n",
        stack.base,
        stack.note.clone().unwrap_or_default()
    );
    for l in &stack.layers {
        let pr = l.pr_number.map(|n| format!(" (PR #{n}, {})", l.state)).unwrap_or_default();
        out.push_str(&format!("- {}{pr}, last based on {}\n", l.branch, short(&l.tip)));
    }
    out.push_str(&format!(
        "\nFor each open layer from the lowest one up: `git rebase --onto <new parent> <old parent tip> <layer branch>` where the parent of the lowest open layer is `origin/{}` and each later layer's parent is the layer below it after its rebase, resolve any conflicts, then `git push --force-with-lease origin <layer branch>`. When done, check out `{ws_branch}` again. Do not change what the layers contain beyond conflict resolution.",
        stack.base
    ));
    out
}

fn short(sha: &str) -> &str {
    &sha[..sha.len().min(10)]
}

// ---- git (run in the workspace worktree; callers hold `trunk::lock()`) ----

fn rev(wt: &Path, what: &str) -> Result<String> {
    git::run(wt, &["rev-parse", "--verify", what])
}

/// Files that differ between two revisions, as `--numstat` reports them (renames are a delete plus an add).
pub fn diff_files(wt: &Path, from: &str, to: &str) -> Result<Vec<StackFile>> {
    let out = git::run(wt, &["-c", "core.quotepath=off", "diff", "--no-renames", "--numstat", from, to])?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(3, '\t');
            let (a, d, path) = (p.next()?, p.next()?, p.next()?);
            Some(StackFile { path: path.to_string(), additions: a.parse().unwrap_or(0), deletions: d.parse().unwrap_or(0) })
        })
        .collect())
}

/// Stages `files` exactly as they are in `source`: copied when it has them, removed when it does not.
fn apply_files(wt: &Path, source: &str, files: &[String]) -> Result<()> {
    for f in files {
        if git::run(wt, &["cat-file", "-e", &format!("{source}:{f}")]).is_ok() {
            git::run(wt, &["checkout", source, "--", f])?;
        } else {
            git::run(wt, &["rm", "-q", "-f", "--ignore-unmatch", "--", f])?;
        }
    }
    Ok(())
}

fn checkout_back(wt: &Path, ws_branch: &str) {
    let _ = git::run(wt, &["checkout", "-q", "-f", ws_branch]);
}

/// Creates one branch per layer from the merge base of `ws_branch` and `base_ref`. Returns `(branch, tip)`
/// per layer. On any failure the branches are removed and the worktree is back on `ws_branch`.
pub fn create_branches(wt: &Path, ws_branch: &str, base_ref: &str, layers: &[PlanLayer]) -> Result<Vec<(String, String)>> {
    let start = git::run(wt, &["merge-base", ws_branch, base_ref])?;
    let mut created: Vec<(String, String)> = Vec::new();
    let result = (|| -> Result<()> {
        let mut parent = start.clone();
        for (k, layer) in layers.iter().enumerate() {
            let branch = layer_branch(ws_branch, k + 1, &layer.title);
            if git::branch_exists(wt, &branch) {
                bail!("The branch {branch} already exists");
            }
            git::run(wt, &["checkout", "-q", "-b", &branch, &parent])?;
            created.push((branch.clone(), String::new()));
            // Each branch starts from the layer below, so adding this layer's files makes its tree the
            // base plus the files of layers 1..=k+1.
            apply_files(wt, ws_branch, &layer.files)?;
            let mut commit = vec!["-c", "commit.gpgsign=false", "commit", "--no-verify", "-q", "-m", layer.title.as_str()];
            if !layer.body.trim().is_empty() {
                commit.extend(["-m", layer.body.as_str()]);
            }
            git::run(wt, &commit)?;
            let mut have: Vec<String> = diff_files(wt, &start, "HEAD")?.into_iter().map(|f| f.path).collect();
            let mut want = cumulative_files(layers, k + 1);
            have.sort();
            want.sort();
            if have != want {
                bail!("Layer {} does not hold exactly the files of layers 1 to {}", k + 1, k + 1);
            }
            let tip = rev(wt, "HEAD")?;
            created.last_mut().unwrap().1 = tip.clone();
            parent = branch;
        }
        let last = &created.last().context("no layers")?.0;
        let (a, b) = (rev(wt, &format!("{last}^{{tree}}"))?, rev(wt, &format!("{ws_branch}^{{tree}}"))?);
        if a != b {
            bail!("The stack does not add up to the workspace branch (its last layer differs); nothing was created");
        }
        Ok(())
    })();
    checkout_back(wt, ws_branch);
    if let Err(e) = result {
        for (branch, _) in &created {
            let _ = git::run(wt, &["branch", "-D", branch]);
        }
        return Err(e);
    }
    Ok(created)
}

#[derive(Debug, PartialEq)]
pub enum RestackOutcome {
    Clean,
    /// A layer (0-based) conflicted; its rebase was aborted and nothing above it was touched.
    Conflict { layer: usize, files: Vec<String> },
}

/// Rebases `layers[first..]` onto `base_ref`, bottom up, with `git rebase --onto <parent> <old parent tip>`,
/// updating each layer's `tip` and `base_branch`. A layer that already sits on its parent is left alone.
/// `layers[first - 1]` is the merged layer whose recorded tip the first open layer was based on.
pub fn restack_local(wt: &Path, ws_branch: &str, base: &str, base_ref: &str, layers: &mut [StackLayer], first: usize) -> Result<RestackOutcome> {
    let mut old_parent = if first > 0 { layers[first - 1].tip.clone() } else { String::new() };
    let mut target = base_ref.to_string();
    let mut outcome = RestackOutcome::Clean;
    for i in first..layers.len() {
        let branch = layers[i].branch.clone();
        let old_tip = layers[i].tip.clone();
        let on_top = git::run(wt, &["merge-base", "--is-ancestor", &target, &branch]).is_ok();
        if !on_top {
            let upstream = if old_parent.is_empty() { target.clone() } else { old_parent.clone() };
            if let Err(e) = git::run(wt, &["-c", "core.editor=true", "rebase", "--onto", &target, &upstream, &branch]) {
                let files: Vec<String> = git::run(wt, &["diff", "--name-only", "--diff-filter=U"])
                    .map(|o| o.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
                    .unwrap_or_default();
                let _ = git::run(wt, &["rebase", "--abort"]);
                if files.is_empty() {
                    checkout_back(wt, ws_branch);
                    return Err(e);
                }
                outcome = RestackOutcome::Conflict { layer: i, files };
                break;
            }
        }
        layers[i].tip = rev(wt, &branch)?;
        layers[i].base_branch = if i == first { base.to_string() } else { layers[i - 1].branch.clone() };
        old_parent = old_tip;
        target = branch;
    }
    checkout_back(wt, ws_branch);
    Ok(outcome)
}

// ---- orchestration ----

static IN_PROGRESS: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
static LAST_CHECK: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

struct Guard(String);
impl Guard {
    fn take(id: &str) -> Option<Guard> {
        IN_PROGRESS.lock().unwrap_or_else(|p| p.into_inner()).insert(id.to_string()).then(|| Guard(id.to_string()))
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        IN_PROGRESS.lock().unwrap_or_else(|p| p.into_inner()).remove(&self.0);
    }
}

fn idle_and_clean(state: &AppState, id: &str) -> Result<crate::db::Workspace> {
    let ws = state.db().workspace(id)?;
    if ws.status == "running" {
        bail!("The agent is busy; try again when it finishes");
    }
    if crate::goals::active(state, id) || crate::orchestrator::active_workspace(state, id) {
        bail!("A goal or orchestration is driving this workspace; try again when it finishes");
    }
    Ok(ws)
}

fn repo_base(state: &AppState, repo_id: &str) -> Result<String> {
    let repo = state.db().repo(repo_id)?;
    Ok(repo.base_branch)
}

/// The workspace's diff vs base grouped by file, with a proposed split.
#[tauri::command]
pub async fn stack_plan(state: State<'_, AppState>, workspace_id: String) -> CmdResult<StackPlan> {
    let state = state.inner().clone();
    let (ws, base) = {
        let ws = state.db().workspace(&workspace_id).map_err(crate::err)?;
        let base = repo_base(&state, &ws.repo_id).map_err(crate::err)?;
        (ws, base)
    };
    let wt = std::path::PathBuf::from(&ws.path);
    let (changes, diff) = {
        let (wt, base) = (wt.clone(), base.clone());
        tauri::async_runtime::spawn_blocking(move || -> Result<_> {
            let changes = git::changes(&wt, &base)?;
            let mb = git::changes_merge_base(&wt, &base);
            let diff = git::run(&wt, &["diff", "--no-renames", &mb]).unwrap_or_default();
            Ok((changes, diff))
        })
        .await
        .map_err(crate::err)?
        .map_err(crate::err)?
    };
    let files: Vec<StackFile> = changes.iter().map(|c| StackFile { path: c.path.clone(), additions: c.additions, deletions: c.deletions }).collect();
    if files.len() < 2 {
        return Err("A stack needs a change in at least two files".into());
    }
    let names: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
    let total_lines: u32 = files.iter().map(|f| f.additions + f.deletions).sum();
    let capped: String = diff.chars().take(16_000).collect();
    let reply = crate::llm::complete_json(&state, crate::llm::Task::StackPlan, PLAN_SYSTEM, &plan_prompt(&files, &capped), &plan_schema())
        .await
        .map_err(|e| {
            eprintln!("stack plan model call failed: {e:#}");
            e
        })
        .ok()
        .flatten();
    let proposed = reply.as_ref().and_then(|r| parse_plan(r, &names));
    let fallback = proposed.is_none();
    let layers = proposed.unwrap_or_else(|| fallback_layers(&names));
    let suggested = total_lines > state.settings().stack_suggest_lines;
    Ok(StackPlan { files, total_lines, layers, fallback, suggested })
}

/// The stack of a workspace with a fresh look at its PRs (and a restack when one is due).
#[tauri::command]
pub async fn stack_status(app: AppHandle, state: State<'_, AppState>, workspace_id: String) -> CmdResult<Option<Stack>> {
    let (app, state) = (app.clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || refresh(&app, &state, &workspace_id)).await.map_err(crate::err)?.map_err(crate::err)
}

/// "Restack now": retargets and rebases the remaining layers even when no merge was noticed yet.
#[tauri::command]
pub async fn stack_restack(app: AppHandle, state: State<'_, AppState>, workspace_id: String) -> CmdResult<Option<Stack>> {
    let (app, state) = (app.clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        refresh(&app, &state, &workspace_id)?;
        let Some(stack) = state.db().stack(&workspace_id)? else { return Ok(None) };
        // Forced: treat a not-yet-retargeted open layer after merged ones as due, and retry a stuck one.
        run_restack(&app, &state, &workspace_id, stack, true)?;
        state.db().stack(&workspace_id)
    })
    .await
    .map_err(crate::err)?
    .map_err(crate::err)
}

/// Asks the workspace agent to finish a restack that stopped on a conflict.
#[tauri::command]
pub async fn stack_resolve(app: AppHandle, state: State<'_, AppState>, workspace_id: String) -> CmdResult<()> {
    let (app, state) = (app.clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let ws = state.db().workspace(&workspace_id)?;
        if ws.status == "running" {
            bail!("The agent is busy; try again when it finishes");
        }
        let stack = state.db().stack(&workspace_id)?.context("This workspace has no stack")?;
        let brief = resolve_brief(&stack, &ws.branch);
        crate::send(&app, &state, &workspace_id, "Resolve the stack rebase conflict".into(), None, brief)
    })
    .await
    .map_err(crate::err)?
    .map_err(crate::err)
}

/// Splits the workspace's change into `layers`, pushes the branches and opens the PRs.
#[tauri::command]
pub async fn stack_create(app: AppHandle, state: State<'_, AppState>, workspace_id: String, layers: Vec<PlanLayer>, commit_first: bool) -> CmdResult<Stack> {
    let (app, state) = (app.clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || create(&app, &state, &workspace_id, layers, commit_first)).await.map_err(crate::err)?.map_err(crate::err)
}

fn create(app: &AppHandle, state: &AppState, id: &str, layers: Vec<PlanLayer>, commit_first: bool) -> Result<Stack> {
    let _guard = Guard::take(id).context("A stack operation is already running for this workspace")?;
    let ws = idle_and_clean(state, id)?;
    if state.db().stack(id)?.is_some() {
        bail!("This workspace already has a stack");
    }
    let base = repo_base(state, &ws.repo_id)?;
    let wt = Path::new(&ws.path);
    let mut stack = {
        let _git = crate::trunk::lock();
        if !git::is_clean(wt) {
            if !commit_first {
                bail!("dirty: Commit your changes first (they are not in the stack yet)");
            }
            crate::trunk::commit_save_point(wt, "wip: changes before splitting into a stack")?;
        }
        let base_ref = crate::trunk::base_ref(wt, &base);
        let mb = git::run(wt, &["merge-base", &ws.branch, &base_ref])?;
        let committed: Vec<String> = diff_files(wt, &mb, &ws.branch)?.into_iter().map(|f| f.path).collect();
        validate_layers(&layers, &committed).map_err(|e| anyhow::anyhow!("{e}. The workspace changed since the plan; plan again."))?;
        let made = create_branches(wt, &ws.branch, &base_ref, &layers)?;
        Stack {
            workspace_id: id.to_string(),
            base: base.clone(),
            layers: layers
                .iter()
                .zip(&made)
                .enumerate()
                .map(|(k, (l, (branch, tip)))| StackLayer {
                    branch: branch.clone(),
                    title: l.title.clone(),
                    body: l.body.clone(),
                    files: l.files.clone(),
                    base_branch: if k == 0 { base.clone() } else { made[k - 1].0.clone() },
                    tip: tip.clone(),
                    ..Default::default()
                })
                .collect(),
            state: "ok".into(),
            note: None,
            created_at: crate::db::now(),
        }
    };
    let mut pushed = Vec::new();
    if let Err(e) = publish(wt, &mut stack, &mut pushed) {
        cleanup(wt, &stack, &pushed);
        return Err(e);
    }
    state.db().save_stack(&stack)?;
    let _ = refresh_layers(wt, &mut stack);
    state.db().save_stack(&stack)?;
    let fresh = state.db().workspace(id);
    if let Ok(ws) = fresh {
        crate::emit_workspace(app, &ws);
    }
    Ok(stack)
}

/// Pushes every layer and opens its PR against the layer below (layer 1 against the repo base), then
/// rewrites each body with links to the whole stack.
fn publish(wt: &Path, stack: &mut Stack, pushed: &mut Vec<String>) -> Result<()> {
    // A branch that is already on the remote is someone's work: never push over it (or clean it up).
    for l in &stack.layers {
        if !git::run(wt, &["ls-remote", "--heads", "origin", &format!("refs/heads/{}", l.branch)])?.trim().is_empty() {
            bail!("The branch {} is already on the remote. Delete it there or rename that layer, then try again.", l.branch);
        }
    }
    for l in &stack.layers {
        git::run(wt, &["push", "-q", "origin", &format!("{b}:{b}", b = l.branch)])?;
        pushed.push(l.branch.clone());
    }
    let n = stack.layers.len();
    for k in 0..n {
        let base = if k == 0 { stack.base.clone() } else { stack.layers[k - 1].branch.clone() };
        let l = &stack.layers[k];
        let (number, url) = crate::gh::pr_create(wt, &base, &l.branch, &l.title, &pr_body(k + 1, n, &l.body, &[]))?;
        let l = &mut stack.layers[k];
        l.pr_number = Some(number);
        l.url = Some(url);
        l.state = "OPEN".into();
        l.base_branch = base;
    }
    let links: Vec<(Option<u64>, String)> = stack.layers.iter().map(|l| (l.pr_number, l.title.clone())).collect();
    let links: Vec<(Option<u64>, &str)> = links.iter().map(|(n, t)| (*n, t.as_str())).collect();
    for (k, l) in stack.layers.iter().enumerate() {
        if let Some(number) = l.pr_number {
            crate::gh::pr_set_body(wt, number, &pr_body(k + 1, n, &l.body, &links))?;
        }
    }
    Ok(())
}

/// Best effort after a failed `publish`: close what was opened and drop the layer branches. Only the
/// remote branches this publish `pushed` are deleted.
fn cleanup(wt: &Path, stack: &Stack, pushed: &[String]) {
    for l in &stack.layers {
        if let Some(n) = l.pr_number {
            let _ = crate::gh::pr_close(wt, n);
        }
    }
    for branch in pushed {
        let _ = git::run(wt, &["push", "-q", "origin", "--delete", branch]);
    }
    let _git = crate::trunk::lock();
    for l in &stack.layers {
        let _ = git::run(wt, &["branch", "-D", &l.branch]);
    }
}

/// Copies what GitHub says about each layer's PR into the stack. Returns whether anything changed.
fn refresh_layers(wt: &Path, stack: &mut Stack) -> Result<bool> {
    let before = stack.layers.clone();
    for l in &mut stack.layers {
        let Some(number) = l.pr_number else { continue };
        let Some(pr) = crate::gh::pr_status(wt, &number.to_string())? else { continue };
        l.state = pr.state;
        l.is_draft = pr.is_draft;
        l.url = Some(pr.url);
        l.checks_passed = pr.checks.passed;
        l.checks_failed = pr.checks.failed;
        l.checks_pending = pr.checks.pending;
        l.review_decision = pr.review_decision;
        if !pr.base_ref.is_empty() {
            l.base_branch = pr.base_ref;
        }
    }
    Ok(before != stack.layers)
}

/// Refreshes the stack from GitHub and restacks it when a lower PR has merged and the workspace is idle.
fn refresh(app: &AppHandle, state: &AppState, id: &str) -> Result<Option<Stack>> {
    let Some(mut stack) = state.db().stack(id)? else { return Ok(None) };
    let ws = state.db().workspace(id)?;
    if refresh_layers(Path::new(&ws.path), &mut stack)? {
        state.db().save_stack(&stack)?;
    }
    let stuck = stack.state == "needsRebase";
    if restack_decision(&stack.layers, &stack.base, stuck) != Restack::Nothing && idle_and_clean(state, id).is_ok() {
        run_restack(app, state, id, stack, false)?;
        return state.db().stack(id);
    }
    Ok(Some(stack))
}

/// Retargets the lowest open PR to base, rebases the layers above onto it and force-pushes them. A
/// conflict aborts the rebase, marks the stack `needsRebase` and raises the inbox row.
fn run_restack(app: &AppHandle, state: &AppState, id: &str, mut stack: Stack, force: bool) -> Result<()> {
    let Some(_guard) = Guard::take(id) else { return Ok(()) };
    let ws = idle_and_clean(state, id)?;
    let wt = Path::new(&ws.path);
    let stuck = stack.state == "needsRebase" || force;
    let first = match restack_decision(&stack.layers, &stack.base, stuck) {
        Restack::From(k) => k,
        Restack::Done if stack.state != "ok" => {
            stack.state = "ok".into();
            stack.note = None;
            state.db().save_stack(&stack)?;
            set_stuck(app, state, id, false);
            return Ok(());
        }
        _ => return Ok(()),
    };
    let outcome = {
        let _git = crate::trunk::lock();
        if !git::is_clean(wt) {
            bail!("The workspace has uncommitted changes; commit them before restacking");
        }
        let _ = git::run(wt, &["fetch", "origin", &stack.base, "--quiet"]);
        let base_ref = crate::trunk::base_ref(wt, &stack.base);
        restack_local(wt, &ws.branch, &stack.base.clone(), &base_ref, &mut stack.layers, first)?
    };
    // The lowest open PR targets the repo base from now on, whatever the rebase did.
    if let Some(number) = stack.layers[first].pr_number {
        if stack.layers[first].state == "OPEN" {
            let _ = crate::gh::pr_set_base(wt, number, &stack.base);
        }
    }
    let rebased = match &outcome {
        RestackOutcome::Clean => stack.layers.len(),
        RestackOutcome::Conflict { layer, .. } => *layer,
    };
    for l in &stack.layers[first..rebased] {
        if l.state == "OPEN" {
            git::run(wt, &["push", "-q", "--force-with-lease", "origin", &format!("{b}:{b}", b = l.branch)])?;
        }
    }
    match outcome {
        RestackOutcome::Clean => {
            stack.state = "ok".into();
            stack.note = None;
            state.db().save_stack(&stack)?;
            set_stuck(app, state, id, false);
        }
        RestackOutcome::Conflict { layer, files } => {
            stack.state = "needsRebase".into();
            stack.note = Some(format!("Rebasing {} onto the new base conflicts in {}", stack.layers[layer].branch, files.join(", ")));
            state.db().save_stack(&stack)?;
            set_stuck(app, state, id, true);
        }
    }
    Ok(())
}

fn set_stuck(app: &AppHandle, state: &AppState, id: &str, stuck: bool) {
    let current = state.db().workspace(id);
    if let Ok(ws) = current {
        if ws.stack_stuck == stuck {
            return;
        }
        let updated = state.db().set_stack_stuck(id, stuck);
        if let Ok(ws) = updated {
            crate::emit_workspace(app, &ws);
        }
    }
}

/// Hook for the PR status poll: refreshes (and restacks) a workspace's stack at most once a minute.
pub fn observe(app: &AppHandle, state: &AppState, id: &str) {
    let has_stack = state.db().stack(id).ok().flatten().is_some();
    if !has_stack {
        return;
    }
    {
        let mut last = LAST_CHECK.lock().unwrap_or_else(|p| p.into_inner());
        if last.get(id).is_some_and(|t| t.elapsed() < MIN_INTERVAL) {
            return;
        }
        last.insert(id.to_string(), Instant::now());
    }
    let (app, state, id) = (app.clone(), state.clone(), id.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = refresh(&app, &state, &id) {
            eprintln!("stack refresh failed: {e:#}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn names(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn layer(title: &str, files: &[&str]) -> PlanLayer {
        PlanLayer { title: title.into(), body: String::new(), files: names(files) }
    }

    #[test]
    fn a_failed_publish_leaves_a_branch_that_was_already_on_the_remote() {
        let tmp = tempfile::tempdir().unwrap();
        let (origin, wt) = (tmp.path().join("origin.git"), tmp.path().join("wt"));
        std::fs::create_dir_all(&wt).unwrap();
        git::run(tmp.path(), &["init", "-q", "--bare", &origin.to_string_lossy()]).unwrap();
        git::run(&wt, &["init", "-q", "-b", "main"]).unwrap();
        git::run(&wt, &["-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-q", "--allow-empty", "-m", "init"]).unwrap();
        git::run(&wt, &["remote", "add", "origin", &origin.to_string_lossy()]).unwrap();
        git::run(&wt, &["branch", "mine-1"]).unwrap();
        git::run(&wt, &["branch", "theirs-2"]).unwrap();
        git::run(&wt, &["push", "-q", "origin", "theirs-2"]).unwrap();
        let mut stack = Stack {
            workspace_id: "w".into(), base: "main".into(), state: "ok".into(), note: None, created_at: 0,
            layers: ["mine-1", "theirs-2"].map(|b| StackLayer { branch: b.into(), ..Default::default() }).to_vec(),
        };
        let mut pushed = Vec::new();
        let error = publish(&wt, &mut stack, &mut pushed).unwrap_err().to_string();
        assert!(error.contains("theirs-2"), "{error}");
        cleanup(&wt, &stack, &pushed);
        let remote = git::run(&wt, &["ls-remote", "--heads", "origin"]).unwrap();
        assert!(remote.contains("refs/heads/theirs-2") && !remote.contains("mine-1"), "{remote}");
    }

    #[test]
    fn validate_requires_every_file_once() {
        let files = names(&["a", "b", "c"]);
        assert!(validate_layers(&[layer("x", &["a", "b"]), layer("y", &["c"])], &files).is_ok());
        assert!(validate_layers(&[layer("x", &["a"])], &files).unwrap_err().contains("2 to 6"));
        assert!(validate_layers(&[layer("x", &["a", "b"]), layer("y", &[])], &files).unwrap_err().contains("no files"));
        assert!(validate_layers(&[layer("x", &["a", "b"]), layer("y", &["b", "c"])], &files).unwrap_err().contains("more than one"));
        assert!(validate_layers(&[layer("x", &["a"]), layer("y", &["b"])], &files).unwrap_err().contains("not in any layer"));
        assert!(validate_layers(&[layer("x", &["a", "b"]), layer("y", &["c", "zzz"])], &files).unwrap_err().contains("not part"));
        assert!(validate_layers(&[layer(" ", &["a", "b"]), layer("y", &["c"])], &files).unwrap_err().contains("no title"));
        let seven: Vec<PlanLayer> = (0..7).map(|i| layer("l", &[["a", "b", "c", "d", "e", "f", "g"][i]])).collect();
        assert!(validate_layers(&seven, &names(&["a", "b", "c", "d", "e", "f", "g"])).is_err());
    }

    #[test]
    fn model_plan_is_used_only_when_valid() {
        let files = names(&["a", "b"]);
        let ok = json!({ "layers": [{ "title": "One", "body": "b", "files": ["a"] }, { "title": "Two", "body": "", "files": ["b"] }] });
        assert_eq!(parse_plan(&ok, &files).unwrap().len(), 2);
        let bad = json!({ "layers": [{ "title": "One", "body": "b", "files": ["a"] }] });
        assert!(parse_plan(&bad, &files).is_none());
        assert!(parse_plan(&json!({ "nope": 1 }), &files).is_none());
        assert!(parse_plan(&json!("text"), &files).is_none());
    }

    #[test]
    fn fallback_groups_by_top_level_directory() {
        let files = names(&["src/a.rs", "ui/x.tsx", "src/b.rs", "README.md", "ui/y.tsx"]);
        let layers = fallback_layers(&files);
        assert_eq!(layers.iter().map(|l| l.files.clone()).collect::<Vec<_>>(), vec![names(&["README.md"]), names(&["src/a.rs", "src/b.rs"]), names(&["ui/x.tsx", "ui/y.tsx"])]);
        assert!(validate_layers(&layers, &files).is_ok());
    }

    #[test]
    fn fallback_caps_at_six_and_splits_a_single_directory() {
        let many = names(&["a/1", "b/1", "c/1", "d/1", "e/1", "f/1", "g/1", "h/1"]);
        let layers = fallback_layers(&many);
        assert_eq!(layers.len(), 6);
        assert_eq!(layers[5].files, names(&["f/1", "g/1", "h/1"]));
        assert!(validate_layers(&layers, &many).is_ok());
        let one_dir = names(&["src/a", "src/b", "src/c"]);
        let layers = fallback_layers(&one_dir);
        assert_eq!(layers.iter().map(|l| l.files.len()).collect::<Vec<_>>(), [2, 1]);
        assert!(validate_layers(&layers, &one_dir).is_ok());
    }

    #[test]
    fn cumulative_sets_grow_layer_by_layer() {
        let layers = [layer("a", &["1", "2"]), layer("b", &["3"]), layer("c", &["4", "5"])];
        assert_eq!(cumulative_files(&layers, 1), names(&["1", "2"]));
        assert_eq!(cumulative_files(&layers, 2), names(&["1", "2", "3"]));
        assert_eq!(cumulative_files(&layers, 3).len(), 5);
    }

    #[test]
    fn branch_names_and_pr_bodies() {
        assert_eq!(layer_branch("feat/big", 2, "Add the Logic!"), "feat/big-stack-2-add-the-logic");
        let long = layer_branch("b", 1, &"word ".repeat(20));
        assert!(long.len() <= "b-stack-1-".len() + 30 && !long.ends_with('-'));
        assert_eq!(pr_body(1, 2, "Types first.", &[]), "Part 1 of 2\n\nTypes first.");
        let body = pr_body(2, 3, "", &[(Some(10), "Types"), (Some(11), "Logic"), (Some(12), "UI")]);
        assert_eq!(body, "Part 2 of 3\n\nStack:\n1. #10 Types\n2. #11 Logic (this PR)\n3. #12 UI");
    }

    fn sl(state: &str, base: &str) -> StackLayer {
        StackLayer { state: state.into(), base_branch: base.into(), ..Default::default() }
    }

    #[test]
    fn restack_starts_after_the_merged_run() {
        assert_eq!(restack_decision(&[], "main", false), Restack::Nothing);
        assert_eq!(restack_decision(&[sl("OPEN", "main"), sl("OPEN", "l1")], "main", false), Restack::Nothing);
        assert_eq!(restack_decision(&[sl("MERGED", "main"), sl("OPEN", "l1"), sl("OPEN", "l2")], "main", false), Restack::From(1));
        assert_eq!(restack_decision(&[sl("MERGED", "main"), sl("MERGED", "l1"), sl("OPEN", "l2")], "main", false), Restack::From(2));
        // Already retargeted: nothing to do unless a previous attempt stopped on a conflict.
        let done = [sl("MERGED", "main"), sl("OPEN", "main"), sl("OPEN", "l2")];
        assert_eq!(restack_decision(&done, "main", false), Restack::Nothing);
        assert_eq!(restack_decision(&done, "main", true), Restack::From(1));
        assert_eq!(restack_decision(&[sl("MERGED", "main"), sl("MERGED", "l1")], "main", false), Restack::Done);
        // A closed PR in the middle is the user's call.
        assert_eq!(restack_decision(&[sl("MERGED", "main"), sl("CLOSED", "l1"), sl("OPEN", "l2")], "main", false), Restack::Nothing);
        // Merged layers above an open one do not count.
        assert_eq!(restack_decision(&[sl("OPEN", "main"), sl("MERGED", "l1")], "main", false), Restack::Nothing);
    }

    #[test]
    fn resolve_brief_lists_the_branches() {
        let stack = Stack {
            workspace_id: "w".into(),
            base: "main".into(),
            layers: vec![StackLayer { branch: "f-stack-1-a".into(), pr_number: Some(7), state: "MERGED".into(), tip: "0123456789abcdef".into(), ..Default::default() }],
            state: "needsRebase".into(),
            note: Some("conflict in a.rs".into()),
            created_at: 0,
        };
        let brief = resolve_brief(&stack, "f");
        assert!(brief.contains("conflict in a.rs") && brief.contains("f-stack-1-a (PR #7, MERGED)") && brief.contains("0123456789") && brief.contains("origin/main"));
    }

    // ---- git integration on a temp repo (no network) ----

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("orbit-stack-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn g(d: &Path, args: &[&str]) -> String {
        git::run(d, args).unwrap()
    }

    fn write(d: &Path, rel: &str, body: &str) {
        let p = d.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    /// `main` with two files, and branch `feat` that adds four files across two directories, changes one
    /// and deletes one.
    fn repo_with_branch() -> PathBuf {
        let d = tmp();
        g(&d, &["init", "-q", "-b", "main"]);
        g(&d, &["config", "user.email", "t@t"]);
        g(&d, &["config", "user.name", "t"]);
        g(&d, &["config", "commit.gpgsign", "false"]);
        write(&d, "keep.txt", "keep\n");
        write(&d, "old.txt", "old\n");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "init"]);
        g(&d, &["checkout", "-q", "-b", "feat"]);
        write(&d, "types/t.ts", "t\n");
        write(&d, "types/u.ts", "u\n");
        write(&d, "ui/a.tsx", "a\n");
        write(&d, "ui/b.tsx", "b\n");
        write(&d, "keep.txt", "keep changed\n");
        std::fs::remove_file(d.join("old.txt")).unwrap();
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "big change"]);
        d
    }

    fn tree_files(d: &Path, rev: &str) -> Vec<String> {
        let mut v: Vec<String> = g(d, &["ls-tree", "-r", "--name-only", rev]).lines().map(String::from).collect();
        v.sort();
        v
    }

    fn plan_layers() -> Vec<PlanLayer> {
        vec![
            layer("Types", &["types/t.ts", "types/u.ts", "old.txt"]),
            layer("UI", &["ui/a.tsx", "ui/b.tsx"]),
            layer("Config", &["keep.txt"]),
        ]
    }

    #[test]
    fn creates_layers_with_cumulative_trees_and_an_identical_last_layer() {
        let d = repo_with_branch();
        let files: Vec<String> = diff_files(&d, "main", "feat").unwrap().into_iter().map(|f| f.path).collect();
        assert_eq!(files.len(), 6);
        let layers = plan_layers();
        validate_layers(&layers, &files).unwrap();
        let made = create_branches(&d, "feat", "main", &layers).unwrap();
        assert_eq!(made.len(), 3);
        assert_eq!(g(&d, &["rev-parse", "--abbrev-ref", "HEAD"]), "feat", "the worktree is back on the workspace branch");
        assert_eq!(made[0].0, "feat-stack-1-types");
        // Layer 1: base plus its files (old.txt gone), layer 2 adds ui, layer 3 changes keep.txt.
        assert_eq!(tree_files(&d, &made[0].0), names(&["keep.txt", "types/t.ts", "types/u.ts"]));
        assert_eq!(tree_files(&d, &made[1].0), names(&["keep.txt", "types/t.ts", "types/u.ts", "ui/a.tsx", "ui/b.tsx"]));
        assert_eq!(g(&d, &["show", &format!("{}:keep.txt", made[1].0)]), "keep");
        assert_eq!(g(&d, &["show", &format!("{}:keep.txt", made[2].0)]), "keep changed");
        // Each branch holds exactly the cumulative changes against base.
        for k in 1..=3 {
            let changed: Vec<String> = diff_files(&d, "main", &made[k - 1].0).unwrap().into_iter().map(|f| f.path).collect();
            let mut want = cumulative_files(&layers, k);
            want.sort();
            let mut got = changed;
            got.sort();
            assert_eq!(got, want, "layer {k}");
        }
        assert_eq!(g(&d, &["rev-parse", &format!("{}^{{tree}}", made[2].0)]), g(&d, &["rev-parse", "feat^{tree}"]));
        assert_eq!(g(&d, &["rev-parse", &made[1].0]), made[1].1);
        assert_eq!(g(&d, &["log", "-1", "--format=%s", &made[2].0]), "Config");
    }

    #[test]
    fn an_incomplete_stack_is_rolled_back() {
        let d = repo_with_branch();
        // A layer that leaves a file out makes the final tree differ from the workspace branch.
        let layers = vec![layer("Types", &["types/t.ts", "types/u.ts"]), layer("UI", &["ui/a.tsx", "ui/b.tsx"])];
        let err = create_branches(&d, "feat", "main", &layers).unwrap_err().to_string();
        assert!(err.contains("does not add up"), "{err}");
        assert!(!git::branch_exists(&d, "feat-stack-1-types") && !git::branch_exists(&d, "feat-stack-2-ui"));
        assert_eq!(g(&d, &["rev-parse", "--abbrev-ref", "HEAD"]), "feat");
        assert!(git::is_clean(&d));
        // An existing branch name is refused without leaving anything behind.
        g(&d, &["branch", "feat-stack-2-ui", "main"]);
        let full = plan_layers();
        let two = vec![full[0].clone(), layer("UI", &["ui/a.tsx", "ui/b.tsx", "keep.txt"])];
        assert!(create_branches(&d, "feat", "main", &two).unwrap_err().to_string().contains("already exists"));
        assert!(!git::branch_exists(&d, "feat-stack-1-types"));
    }

    fn stack_layers(made: &[(String, String)]) -> Vec<StackLayer> {
        made.iter()
            .enumerate()
            .map(|(k, (b, t))| StackLayer {
                branch: b.clone(),
                tip: t.clone(),
                state: if k == 0 { "MERGED".into() } else { "OPEN".into() },
                base_branch: if k == 0 { "main".into() } else { made[k - 1].0.clone() },
                ..Default::default()
            })
            .collect()
    }

    #[test]
    fn restack_after_a_fast_forward_merge_keeps_layer_two_on_base() {
        let d = repo_with_branch();
        let made = create_branches(&d, "feat", "main", &plan_layers()).unwrap();
        // Layer 1 lands on main by fast-forward.
        g(&d, &["branch", "-f", "main", &made[0].0]);
        let mut layers = stack_layers(&made);
        let outcome = restack_local(&d, "feat", "main", "main", &mut layers, 1).unwrap();
        assert_eq!(outcome, RestackOutcome::Clean);
        assert_eq!(layers[1].base_branch, "main");
        assert_eq!(layers[2].base_branch, made[1].0);
        assert_eq!(g(&d, &["merge-base", "main", &made[1].0]), g(&d, &["rev-parse", "main"]));
        assert!(git::run(&d, &["merge-base", "--is-ancestor", &made[1].0, &made[2].0]).is_ok());
        assert_eq!(g(&d, &["rev-parse", &made[2].0]), made[2].1, "nothing needed rewriting");
        assert_eq!(g(&d, &["rev-parse", "--abbrev-ref", "HEAD"]), "feat");
    }

    #[test]
    fn restack_after_a_squash_merge_replays_only_the_layers_own_commits() {
        let d = repo_with_branch();
        let made = create_branches(&d, "feat", "main", &plan_layers()).unwrap();
        // Layer 1 lands as a squash: one new commit on main with layer 1's content, plus an unrelated change.
        g(&d, &["checkout", "-q", "main"]);
        g(&d, &["checkout", &made[0].0, "--", "types", "keep.txt"]);
        g(&d, &["rm", "-q", "old.txt"]);
        write(&d, "other.txt", "other\n");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "squash of layer 1"]);
        g(&d, &["checkout", "-q", "feat"]);
        let mut layers = stack_layers(&made);
        let outcome = restack_local(&d, "feat", "main", "main", &mut layers, 1).unwrap();
        assert_eq!(outcome, RestackOutcome::Clean);
        assert_eq!(g(&d, &["rev-parse", &format!("{}~1", made[1].0)]), g(&d, &["rev-parse", "main"]), "layer 2 is one commit on main");
        assert_eq!(g(&d, &["rev-parse", &format!("{}~1", made[2].0)]), g(&d, &["rev-parse", &made[1].0]), "layer 3 sits on the new layer 2");
        assert_ne!(layers[1].tip, made[1].1);
        assert_eq!(layers[1].tip, g(&d, &["rev-parse", &made[1].0]));
        assert!(tree_files(&d, &made[2].0).contains(&"other.txt".to_string()));
        // Running it again changes nothing.
        let again = layers.clone();
        assert_eq!(restack_local(&d, "feat", "main", "main", &mut layers, 1).unwrap(), RestackOutcome::Clean);
        assert_eq!(layers, again);
    }

    #[test]
    fn restack_conflict_aborts_and_reports_the_layer() {
        let d = repo_with_branch();
        let made = create_branches(&d, "feat", "main", &plan_layers()).unwrap();
        // main changes ui/a.tsx in a way that clashes with layer 2.
        g(&d, &["checkout", "-q", "main"]);
        write(&d, "ui/a.tsx", "different\n");
        g(&d, &["add", "-A"]);
        g(&d, &["commit", "-q", "-m", "clash"]);
        g(&d, &["checkout", "-q", "feat"]);
        let mut layers = stack_layers(&made);
        let before = g(&d, &["rev-parse", &made[1].0]);
        match restack_local(&d, "feat", "main", "main", &mut layers, 1).unwrap() {
            RestackOutcome::Conflict { layer, files } => assert_eq!((layer, files), (1, names(&["ui/a.tsx"]))),
            other => panic!("expected a conflict, got {other:?}"),
        }
        assert_eq!(g(&d, &["rev-parse", &made[1].0]), before, "the branch is untouched");
        assert!(git::is_clean(&d));
        assert_eq!(g(&d, &["rev-parse", "--abbrev-ref", "HEAD"]), "feat");
    }
}
