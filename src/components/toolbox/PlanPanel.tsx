// The plan: read it, edit it, copy or save it, and approve it.
import { useEffect, useState } from "react";
import { toolboxApi, type ToolboxRun } from "../../lib/ipc";
import { basis, estimate, limitNote, range } from "../../lib/toolbox/estimate";
import { number } from "../../lib/toolbox/view";
import { planDraft, planFrom, type PlanDraft } from "../../lib/toolbox/plan";
import { reportFailure, useToolbox } from "../../stores/toolbox";
import { hasHidden, visible } from "../../lib/toolbox/visible";
import { Ellipsis, Trash2 } from "lucide-react";
import { Button, IconButton, cn, Menu } from "../ui";
import { signedOutAgent } from "../../lib/signin";
import { SignInNotice } from "../SignIn";
import { ActionButton, CopyButton, Field, Fold, Problem, input, saveText } from "./shared";

function Items({ title, one, items, onChange }: { title: string; one: string; items: string[]; onChange: (items: string[]) => void }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-[12px] font-medium text-dim">{title}</legend>
      {items.map((item, i) => (
        <div key={i} className="flex items-start gap-1">
          <textarea aria-label={`${one} ${i + 1}`} rows={Math.min(6, Math.max(2, item.split("\n").length))} className={input} value={item} onChange={(e) => onChange(items.map((old, n) => (n === i ? e.target.value : old)))} />
          <IconButton label={`Remove ${one} ${i + 1}`} onClick={() => onChange(items.filter((_, n) => n !== i))}><Trash2 className="size-3.5" /></IconButton>
        </div>
      ))}
      <Button onClick={() => onChange([...items, ""])}>Add {one}</Button>
    </fieldset>
  );
}

/** `name` is drawn as code. Everything between the backticks is still shown. */
const withCode = (text: string) => visible(text).split(/(`[^`\n]+`)/).map((part, i) =>
  i % 2 ? <code key={i} className="rounded-[3px] border border-line bg-raised px-1 font-mono text-[12px]">{part.slice(1, -1)}</code> : part);

// Drawn as plain text, never as markdown: a comment, a link target or a tag would hide words from the
// person approving that the implementer still reads.
function PlanText({ run }: { run: ToolboxRun }) {
  const plan = run.plan!;
  const lists = [["Files", plan.filesToModify], ["Steps", plan.steps], ["Risks", plan.risks]] as const;
  const wrap = "selectable whitespace-pre-wrap [overflow-wrap:anywhere]";
  return (
    <div data-plan-text className="space-y-3 text-[13px]">
      {hasHidden(plan) && <Problem tone="warn">This plan has hidden characters. They are shown as ⟨U+…⟩.</Problem>}
      {plan.summary && <p className={wrap}>{withCode(plan.summary)}</p>}
      {lists.map(([title, items]) => {
        const List = title === "Steps" ? "ol" : "ul";
        return items.length > 0 && (
          <section key={title}>
            <h3 className="font-semibold">{title}</h3>
            <List className={cn("mt-1 space-y-1 pl-5", title === "Steps" ? "list-decimal" : "list-disc")}>
              {items.map((item, i) => <li key={i} className={cn(wrap, title === "Files" && "font-mono text-[12px]")}>{title === "Files" ? visible(item) : withCode(item)}</li>)}
            </List>
          </section>
        );
      })}
      {run.markdownDiffers && (
        <section className="space-y-1">
          <h3 className="font-semibold">Full text the implementer reads</h3>
          <p className="text-[12px] font-medium">It differs from the plan above. Read it before you approve.</p>
          <pre className={cn(wrap, "max-h-[320px] overflow-y-auto rounded-lg bg-bg px-2 py-1.5 font-mono text-[12px]")} tabIndex={0}>{visible(plan.markdown)}</pre>
        </section>
      )}
    </div>
  );
}

/** What the run has used and, from the files the saved plan names, a range for the rest of it. */
function StillToCome({ run }: { run: ToolboxRun }) {
  const runs = useToolbox((s) => s.runs);
  const [size, setSize] = useState<Awaited<ReturnType<typeof toolboxApi.planSize>>>();
  const files = run.plan!.filesToModify.join("\n");
  useEffect(() => {
    let live = true;
    setSize(undefined);
    // Without the sizes there is no estimate to give; the plan and its buttons work as before.
    void toolboxApi.planSize(run.id).then((next) => { if (live) setSize(next); }, () => {});
    return () => { live = false; };
  }, [run.id, files]);
  if (!size) return null;
  const rest = estimate(size.toolbox, run.repoId, Object.values(runs), size);
  const note = limitNote(rest, run.maxTokens, run.tokensUsed);
  return (
    <div className="text-[12px] tabular-nums text-dim" data-testid="still-to-come">
      <p>Used so far: {number(run.tokensUsed)} tokens. Still to come: {range(rest, size.toolbox.loop.maxIterations)}. <span className="text-mute">{basis(rest)}</span></p>
      {note && <p className={note.warn ? "text-fg" : "text-mute"}>{note.text}</p>}
    </div>
  );
}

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
    if (!(await useToolbox.getState().act(run.id, "savePlan", () => toolboxApi.planSave(run.id, planFrom(draft, plan))))) return;
    // Anything typed while it saved is still unsaved, so the editor stays open with it.
    if (useToolbox.getState().planEdits[run.id] === draft) setDraft(undefined);
  };
  const implement = (anyway?: boolean) => void useToolbox.getState().act(run.id, "implement", () => toolboxApi.implement(run.id, anyway));
  const signIn = signedOutAgent(error);
  const editing = waiting && !!draft;
  const [menu, setMenu] = useState(false);

  const pick = (act: () => void) => () => { setMenu(false); act(); };
  const tools = (
    <div className="relative ml-auto">
      <IconButton label="Plan actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis className="size-4" /></IconButton>
      {menu && (
        <Menu aria-label="Plan actions" onDismiss={() => setMenu(false)} className="absolute right-0 top-full z-20 mt-1 w-44 rounded-[14px] bg-raised p-1.5 shadow-pop">
          <CopyButton role="menuitem" className="w-full justify-start" label="Copy plan" aria-label="Copy plan" text={() => plan.markdown} />
          <Button role="menuitem" className="w-full justify-start" aria-label="Save plan.md" onClick={pick(() => void saveText("plan.md", plan.markdown).catch((e) => reportFailure("Couldn’t save the plan.", e, "Choose another folder and try again.")))}>Save plan.md</Button>
        </Menu>
      )}
    </div>
  );

  const body = editing ? (
    <div className="space-y-3">
      <Field label="Summary"><textarea autoFocus rows={3} className={input} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} /></Field>
      <Field label="Files, one per line"><textarea rows={4} className={cn(input, "font-mono text-[12px]")} value={draft.filesToModify} onChange={(e) => setDraft({ ...draft, filesToModify: e.target.value })} /></Field>
      <Items title="Steps" one="step" items={draft.steps} onChange={(steps) => setDraft({ ...draft, steps })} />
      <Items title="Risks" one="risk" items={draft.risks} onChange={(risks) => setDraft({ ...draft, risks })} />
    </div>
  ) : (
    <PlanText run={run} />
  );

  if (!waiting) {
    return (
      <details data-fold="plan">
        <Fold className="text-[13px] font-medium">Plan</Fold>
        <div className="mt-2 space-y-2 rounded-2xl bg-panel p-4"><div className="flex">{tools}</div>{body}</div>
      </details>
    );
  }
  return (
    <section aria-label="Plan" className="space-y-4 rounded-2xl bg-panel p-4">
      <div className="flex flex-wrap items-center gap-1.5">
        {editing ? (
          <>
            <ActionButton variant="primary" busy={busy === "savePlan"} busyLabel="Saving…" disabled={!changed || !!busy} onClick={() => void save()}>Save plan</ActionButton>
            <Button onClick={() => setDraft(undefined)}>Cancel editing</Button>
            {changed && <span className="text-[12px] text-mute">Save before you implement.</span>}
          </>
        ) : (
          <>
            <ActionButton variant="primary" busy={busy === "implement"} busyLabel="Starting…" disabled={!!busy} onClick={() => implement()}>Implement plan</ActionButton>
            <Button variant="outline" onClick={() => setDraft(planDraft(plan))}>Edit</Button>
          </>
        )}
        {tools}
      </div>
      <p className="text-[12px] text-mute">Nothing has been changed or run yet.</p>
      {error && <Problem>{error}</Problem>}
      {signIn && <SignInNotice agent={signIn} onRetry={() => implement()} onAnyway={() => implement(true)} />}
      {body}
      <StillToCome run={run} />
    </section>
  );
}
