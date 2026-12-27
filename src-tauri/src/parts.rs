//! Splitting one request into parts: validates a proposed plan, decides which parts can start from
//! their dependencies, and writes the brief a dependent part gets. Pure; `orchestrator` drives it.

use crate::report::clip;
use serde_json::Value;
use std::collections::VecDeque;

/// A plan with more parts than this is a sign the request should be split by the user first.
const MAX_PARTS: usize = 6;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PlanPart {
    pub agent: String,
    pub title: String,
    pub brief: String,
    /// Indices (into the plan's parts) that must be done before this one starts.
    pub depends_on: Vec<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartState {
    Pending,
    Running,
    Done,
    Failed,
}

/// Parts that can start now: not started yet, every dependency done.
pub fn startable(states: &[PartState], deps: &[Vec<usize>]) -> Vec<usize> {
    (0..states.len()).filter(|&i| states[i] == PartState::Pending && deps[i].iter().all(|&d| states.get(d) == Some(&PartState::Done))).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    Running,
    Done,
    /// Nothing is running and nothing can start, but not everything is done: a part failed.
    Stuck,
}

pub fn progress(states: &[PartState], deps: &[Vec<usize>]) -> Progress {
    if !states.is_empty() && states.iter().all(|s| *s == PartState::Done) {
        Progress::Done
    } else if states.contains(&PartState::Running) || !startable(states, deps).is_empty() {
        Progress::Running
    } else {
        Progress::Stuck
    }
}

/// Cycle check over the kept parts (Kahn). True when every part can be ordered.
fn acyclic(deps: &[Vec<usize>]) -> bool {
    let n = deps.len();
    let mut indegree: Vec<usize> = deps.iter().map(Vec::len).collect();
    let mut queue: VecDeque<usize> = (0..n).filter(|&i| indegree[i] == 0).collect();
    let mut seen = 0;
    while let Some(i) = queue.pop_front() {
        seen += 1;
        for (j, d) in deps.iter().enumerate() {
            if d.contains(&i) {
                indegree[j] -= 1;
                if indegree[j] == 0 {
                    queue.push_back(j);
                }
            }
        }
    }
    seen == n
}

/// `{ summary, parts: [{ agent, title, brief, dependsOn? }] }` from the model (or the Edit form).
/// Parts for unknown agents (or empty briefs) are dropped and the dependency indices remapped; a
/// dependency on a dropped part is dropped with it. Self and out-of-range dependencies are ignored. A
/// dependency cycle is an error: nothing could ever start.
pub fn parse_plan(v: &Value, known: &[String]) -> Result<(String, Vec<PlanPart>), String> {
    let raw = v["parts"].as_array().ok_or("The plan has no parts")?;
    let raw = &raw[..raw.len().min(MAX_PARTS)];
    let mut new_index: Vec<Option<usize>> = vec![None; raw.len()];
    let mut parts: Vec<PlanPart> = vec![];
    for (i, p) in raw.iter().enumerate() {
        let agent = p["agent"].as_str().unwrap_or("").trim().to_lowercase();
        let brief = p["brief"].as_str().unwrap_or("").trim().to_string();
        if brief.is_empty() || !known.contains(&agent) {
            continue;
        }
        let title = Some(p["title"].as_str().unwrap_or("").trim()).filter(|t| !t.is_empty()).map_or_else(|| clip(brief.lines().next().unwrap_or(""), 60), |t| clip(t, 80));
        new_index[i] = Some(parts.len());
        parts.push(PlanPart { agent, title, brief, depends_on: vec![] });
    }
    if parts.is_empty() {
        return Err("The plan has no part for an available agent".into());
    }
    for (i, p) in raw.iter().enumerate() {
        let Some(me) = new_index[i] else { continue };
        let mut deps: Vec<usize> = p["dependsOn"].as_array().map(|a| a.iter().filter_map(Value::as_u64).filter_map(|d| new_index.get(d as usize).copied().flatten()).filter(|&d| d != me).collect()).unwrap_or_default();
        deps.sort_unstable();
        deps.dedup();
        parts[me].depends_on = deps;
    }
    let deps: Vec<Vec<usize>> = parts.iter().map(|p| p.depends_on.clone()).collect();
    if !acyclic(&deps) {
        return Err("The plan has a dependency cycle: no part could start".into());
    }
    let summary = v["summary"].as_str().map(str::trim).filter(|s| !s.is_empty()).map_or_else(|| "A plan for this request".to_string(), |s| clip(s, 400));
    Ok((summary, parts))
}

/// What an earlier part left behind, for the parts that depend on it.
pub struct Prior {
    pub title: String,
    pub agent: String,
    pub summary: String,
    pub branch: Option<String>,
}

/// A part's brief plus the results of the parts it waited for.
pub fn dependency_brief(brief: &str, priors: &[Prior]) -> String {
    if priors.is_empty() {
        return brief.to_string();
    }
    let lines: Vec<String> = priors
        .iter()
        .map(|p| {
            let branch = p.branch.as_deref().map(|b| format!(" [branch: {b}]")).unwrap_or_default();
            format!("- {} ({}){branch}: {}", p.title, p.agent, p.summary)
        })
        .collect();
    format!("{brief}\n\nEarlier parts of this plan are done. Build on them (their branches are in the same repository):\n{}", lines.join("\n"))
}

pub(crate) fn repo_listing(path: &str) -> Vec<String> {
    let skip = [".git", "node_modules", "target", ".claude", ".codex", "dist", ".next"];
    let mut names: Vec<String> = std::fs::read_dir(path)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let n = e.file_name().to_string_lossy().to_string();
                    let dir = e.path().is_dir();
                    (!skip.contains(&n.as_str())).then(|| if dir { format!("{n}/") } else { n })
                })
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names.truncate(40);
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn known() -> Vec<String> {
        ["builder", "reviewer", "planner"].iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn plan_parsing_drops_unknown_agents_and_remaps_dependencies() {
        let v = json!({
            "summary": " Split in three. ",
            "parts": [
                { "agent": "planner", "title": "Plan it", "brief": "Write the plan" },
                { "agent": "wizard", "title": "Magic", "brief": "Do magic" },
                { "agent": "Builder", "title": "Build", "brief": "Build it", "dependsOn": [0, 1, 2, 9] },
                { "agent": "nobody", "title": "Other", "brief": "Loop" },
                { "agent": "reviewer", "title": "Review", "brief": "Check it", "dependsOn": [2] }
            ]
        });
        let (summary, parts) = parse_plan(&v, &known()).unwrap();
        assert_eq!(summary, "Split in three.");
        assert_eq!(parts.iter().map(|p| p.agent.as_str()).collect::<Vec<_>>(), ["planner", "builder", "reviewer"]);
        // Builder depended on 0 (kept), 1 (dropped), itself (2) and 9 (out of range): only planner stays.
        assert_eq!(parts[1].depends_on, [0]);
        // The reviewer's dependency on old index 2 now points at new index 1.
        assert_eq!(parts[2].depends_on, [1]);
    }

    #[test]
    fn plan_parsing_rejects_cycles_and_empty_plans() {
        let cyc = json!({ "parts": [
            { "agent": "builder", "title": "A", "brief": "a", "dependsOn": [1] },
            { "agent": "reviewer", "title": "B", "brief": "b", "dependsOn": [0] }
        ]});
        assert!(parse_plan(&cyc, &known()).unwrap_err().contains("cycle"));
        // A self dependency is ignored rather than counted as a cycle.
        let selfdep = json!({ "parts": [{ "agent": "builder", "title": "A", "brief": "a", "dependsOn": [0] }] });
        assert_eq!(parse_plan(&selfdep, &known()).unwrap().1[0].depends_on, Vec::<usize>::new());
        // All unknown / blank briefs / no parts key.
        assert!(parse_plan(&json!({ "parts": [{ "agent": "nobody", "title": "x", "brief": "y" }] }), &known()).is_err());
        assert!(parse_plan(&json!({ "parts": [{ "agent": "builder", "title": "x", "brief": "  " }] }), &known()).is_err());
        assert!(parse_plan(&json!({ "summary": "x" }), &known()).is_err());
        // A missing summary or title gets a sensible default; parts are capped.
        let many = json!({ "parts": (0..9).map(|i| json!({ "agent": "builder", "brief": format!("job {i}") })).collect::<Vec<_>>() });
        let (summary, parts) = parse_plan(&many, &known()).unwrap();
        assert_eq!((parts.len(), parts[0].title.as_str()), (MAX_PARTS, "job 0"));
        assert!(!summary.is_empty());
    }

    #[test]
    fn scheduling_starts_only_ready_parts() {
        use PartState::*;
        let deps = vec![vec![], vec![0], vec![0, 1], vec![]];
        // Nothing started: the roots go, dependants wait.
        assert_eq!(startable(&[Pending, Pending, Pending, Pending], &deps), [0, 3]);
        // The first finished: its dependant is ready, the one needing two is not.
        assert_eq!(startable(&[Done, Pending, Pending, Running], &deps), [1]);
        assert_eq!(startable(&[Done, Done, Pending, Done], &deps), [2]);
        // Running and failed parts never restart; a failed dependency blocks its dependants.
        assert_eq!(startable(&[Failed, Pending, Pending, Running], &deps), Vec::<usize>::new());
        assert_eq!(startable(&[Done, Running, Pending, Done], &deps), Vec::<usize>::new());
    }

    #[test]
    fn progress_follows_the_parts() {
        use PartState::*;
        let deps = vec![vec![], vec![0]];
        assert_eq!(progress(&[Done, Done], &deps), Progress::Done);
        assert_eq!(progress(&[Running, Pending], &deps), Progress::Running);
        assert_eq!(progress(&[Done, Pending], &deps), Progress::Running);
        assert_eq!(progress(&[Failed, Pending], &deps), Progress::Stuck);
        assert_eq!(progress(&[], &[]), Progress::Stuck);
    }

    #[test]
    fn briefs_carry_earlier_results() {
        assert_eq!(dependency_brief("Review it", &[]), "Review it");
        let b = dependency_brief(
            "Review it",
            &[Prior { title: "Build".into(), agent: "Builder".into(), summary: "Done, PR #5.".into(), branch: Some("orbit/build-ab12".into()) }, Prior { title: "Docs".into(), agent: "Writer".into(), summary: "Done.".into(), branch: None }],
        );
        assert!(b.starts_with("Review it\n\n"));
        assert!(b.contains("- Build (Builder) [branch: orbit/build-ab12]: Done, PR #5."));
        assert!(b.contains("- Docs (Writer): Done."));
    }
}
