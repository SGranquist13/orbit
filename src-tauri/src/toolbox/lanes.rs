//! Review lanes.
use super::engine::{Ctx, End};
use super::runs::{Counts, LaneRun, LaneStatus, Record, RunState};

/// Marks every enabled lane as not run this pass.
pub fn skip(rec: &mut Record, why: &str) {
    rec.run.lanes = rec
        .internal
        .toolbox
        .lanes
        .iter()
        .filter(|l| l.enabled)
        .map(|l| LaneRun { id: l.id.clone(), status: LaneStatus::Skipped, summary: Some(why.into()), counts: Counts::default() })
        .collect();
}

pub async fn review(cx: &mut Ctx, rec: &mut Record) -> Result<(), End> {
    rec.run.state = RunState::Reviewing;
    skip(rec, "Review lanes are not available yet.");
    for lane in &mut rec.run.lanes {
        lane.status = LaneStatus::Failed;
    }
    cx.save(rec);
    Ok(())
}
