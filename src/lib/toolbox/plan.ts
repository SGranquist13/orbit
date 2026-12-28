// The plan editor's form and the plan it stands for. Steps and risks are one box each, so a step of
// several lines stays one step; a list the user did not touch goes back exactly as it came. Pure.
import type { ToolboxPlan } from "../ipc";

export interface PlanDraft { summary: string; filesToModify: string; steps: string[]; risks: string[] }

export function planDraft(plan: ToolboxPlan): PlanDraft {
  return { summary: plan.summary, filesToModify: plan.filesToModify.join("\n"), steps: [...plan.steps], risks: [...plan.risks] };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const items = (now: string[], old: string[]) => (same(now, old) ? old : now.map((item) => item.trim()).filter(Boolean));

/** The markdown is sent back unchanged, so the engine writes it again from the edited fields. */
export function planFrom(draft: PlanDraft, old: ToolboxPlan): ToolboxPlan {
  return {
    summary: draft.summary === old.summary ? old.summary : draft.summary.trim(),
    filesToModify: draft.filesToModify === old.filesToModify.join("\n") ? old.filesToModify : draft.filesToModify.split("\n").map((l) => l.trim()).filter(Boolean),
    steps: items(draft.steps, old.steps),
    risks: items(draft.risks, old.risks),
    markdown: old.markdown,
  };
}
