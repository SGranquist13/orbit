// The plan: read it, edit it, copy or save it, and approve it.
import { toolboxApi, type ToolboxRun } from "../../lib/ipc";
import { planDraft, planFrom, reportFailure, useToolbox, type PlanDraft } from "../../stores/toolbox";
import { Button, cn } from "../ui";
import { ActionButton, CopyButton, Field, Heading, Md, Problem, input, saveText } from "./shared";

export function PlanPanel({ run }: { run: ToolboxRun }) {
  const plan = run.plan!;
  const draft = useToolbox((s) => s.planEdits[run.id]);
  const busy = useToolbox((s) => s.busy[run.id]);
  const error = useToolbox((s) => s.errors[run.id]);
  const waiting = run.state === "awaitingApproval";

  const setDraft = (next: PlanDraft | undefined) => useToolbox.setState((s) => ({ planEdits: { ...s.planEdits, [run.id]: next } }));
  const changed = !!draft && JSON.stringify(draft) !== JSON.stringify(planDraft(plan));
  const save = async () => {
    if (!draft) return;
    if (await useToolbox.getState().act(run.id, "savePlan", () => toolboxApi.planSave(run.id, planFrom(draft, plan)))) setDraft(undefined);
  };
  const implement = () => void useToolbox.getState().act(run.id, "implement", () => toolboxApi.implement(run.id));
  const editing = waiting && !!draft;

  const tools = (
    <div className="flex flex-wrap items-center gap-1">
      {waiting && !editing && <Button onClick={() => setDraft(planDraft(plan))}>Edit</Button>}
      <CopyButton label="Copy" aria-label="Copy plan" text={() => plan.markdown} />
      <Button aria-label="Save plan.md" onClick={() => void saveText("plan.md", plan.markdown).catch((e) => reportFailure("Couldn’t save the plan.", e, "Choose another folder and try again."))}>Save plan.md</Button>
    </div>
  );

  const body = editing ? (
    <div className="space-y-3">
      <Field label="Summary"><textarea autoFocus rows={3} className={input} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} /></Field>
      <Field label="Files, one per line"><textarea rows={4} className={cn(input, "font-mono text-[12px]")} value={draft.filesToModify} onChange={(e) => setDraft({ ...draft, filesToModify: e.target.value })} /></Field>
      <Field label="Steps, one per line"><textarea rows={6} className={input} value={draft.steps} onChange={(e) => setDraft({ ...draft, steps: e.target.value })} /></Field>
      <Field label="Risks, one per line"><textarea rows={3} className={input} value={draft.risks} onChange={(e) => setDraft({ ...draft, risks: e.target.value })} /></Field>
    </div>
  ) : (
    <Md text={plan.markdown} className="!text-[13px]" />
  );

  if (!waiting) {
    return (
      <details className="rounded-md bg-panel px-3 py-2">
        <summary className="cursor-pointer text-[13px] font-semibold">Plan</summary>
        <div className="mt-2 space-y-2">{tools}{body}</div>
      </details>
    );
  }
  return (
    <section aria-label="Plan" className="space-y-3 rounded-md border border-line-strong bg-panel p-3">
      <Heading>Review the plan</Heading>
      <p className="text-[13px] text-dim">Nothing has been changed yet. No file is written and no command is run until you choose Implement plan.</p>
      {tools}
      {body}
      {error && <Problem>{error}</Problem>}
      <div className="sticky bottom-0 -mx-3 -mb-3 flex flex-wrap items-center gap-2 rounded-b-md border-t border-line bg-panel px-3 py-2">
        {editing ? (
          <>
            <ActionButton variant="primary" busy={busy === "savePlan"} busyLabel="Saving…" disabled={!changed || !!busy} onClick={() => void save()}>Save plan</ActionButton>
            <Button onClick={() => setDraft(undefined)}>Cancel editing</Button>
            {changed && <span className="text-[12px] text-mute">Save before you implement.</span>}
          </>
        ) : (
          <ActionButton variant="primary" busy={busy === "implement"} busyLabel="Starting…" disabled={!!busy} onClick={implement}>Implement plan</ActionButton>
        )}
      </div>
    </section>
  );
}
