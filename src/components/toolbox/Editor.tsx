// The stage editor, in the order a run goes through them.
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Ellipsis, Trash2 } from "lucide-react";
import { toolboxApi, type HandoffAction, type Toolbox } from "../../lib/ipc";
import { confirmAction } from "../../lib/confirm";
import { afterSave, copyOf, fromDraft, isDirty, sectionOf, toDraft, type Draft, type EditorSection } from "../../lib/toolbox/draft";
import { laneName, sourceLabel } from "../../lib/toolbox/view";
import { useApp } from "../../stores/app";
import { useToolbox } from "../../stores/toolbox";
import { askToTrust } from "../ProjectTrust";
import { Segmented } from "../settings/controls";
import { Button, IconButton, cn, Menu, PageColumn } from "../ui";
import { ActionButton, AgentModel, ConnectedApps, CopyButton, Field, Problem, quiet, saveText, useAction, input } from "./shared";

const update = (patch: Partial<Draft>) => useToolbox.setState((s) => ({ editor: s.editor ? { ...s.editor, ...patch } : null }));

/** The engine's own checks, a moment after typing stops. */
function useProblems(draft: Draft) {
  const [problems, setProblems] = useState<string[]>([]);
  const toolbox = JSON.stringify(fromDraft(draft));
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      toolboxApi.validate(JSON.parse(toolbox) as Toolbox).then((list) => live && setProblems(list), (e) => live && setProblems([String(e)]));
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [toolbox]);
  return problems;
}

/** A part of the toolbox. `fold` puts it away until asked for, or until something in it is wrong. */
function Section({ title, problems, hint, fold, children }: { title: string; problems: string[]; hint?: ReactNode; fold?: boolean; children: ReactNode }) {
  const body = (
    <>
      {hint && <p className="text-[12px] text-mute">{hint}</p>}
      {problems.length > 0 && <Problem>{problems.join("\n")}</Problem>}
      {children}
    </>
  );
  if (!fold) {
    return (
      <section aria-label={title} className="space-y-2.5 pt-6">
        <h3 className="text-[13px] font-semibold">{title}</h3>
        {body}
      </section>
    );
  }
  return (
    <section aria-label={title} className="pt-3">
      <details className="group/part" open={problems.length > 0 || undefined}>
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-lg text-[13px] font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="size-4 text-mute transition-transform duration-150 motion-reduce:transition-none group-open/part:rotate-90" />
          {title}
        </summary>
        <div className="space-y-2.5 pb-2 pl-6 pt-1">{body}</div>
      </details>
    </section>
  );
}

const area = (label: string, value: string, onChange: (v: string) => void, opts: { rows?: number; mono?: boolean; hint?: ReactNode; placeholder?: string } = {}) => (
  <Field label={label} hint={opts.hint}>
    <textarea className={cn(input, opts.mono && "font-mono text-[12px]")} rows={opts.rows ?? 3} spellCheck={!opts.mono} value={value} placeholder={opts.placeholder} onChange={(e) => onChange(e.target.value)} />
  </Field>
);

const number = (label: string, value: string, onChange: (v: string) => void, placeholder?: string) => (
  <label className="min-w-[130px] flex-1 space-y-1">
    <span className="block text-[12px] font-medium text-dim">{label}</span>
    <input className={cn(input, "tabular-nums")} inputMode="numeric" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
  </label>
);

const check = (label: string, checked: boolean, onChange: (v: boolean) => void) => (
  <label className="flex items-center gap-2 text-[13px]">
    <input type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

function Lanes({ draft }: { draft: Draft }) {
  const [open, setOpen] = useState<number | null>(null);
  const [name, setName] = useState("");
  const set = (i: number, patch: Partial<Draft["lanes"][number]>) => update({ lanes: draft.lanes.map((l, n) => (n === i ? { ...l, ...patch } : l)) });
  const id = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  const taken = draft.lanes.some((l) => l.id === id);
  const add = () => {
    if (!id || taken) return;
    update({ lanes: [...draft.lanes, { id, enabled: true, prompt: "", agent: null, model: null }] });
    setOpen(draft.lanes.length);
    setName("");
  };
  return (
    <div className="space-y-2">
      <ul className="space-y-1 rounded-2xl bg-panel p-2">
        {draft.lanes.map((l, i) => (
          <li key={l.id} className="px-3 py-2">
            <div className="flex items-center gap-2">
              <input type="checkbox" className="size-3.5 accent-[var(--accent)]" aria-label={`Run the ${laneName(l.id)} lane`} checked={l.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} />
              <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)} className="flex min-w-0 flex-1 items-baseline gap-2 rounded text-left">
                <span className="shrink-0 text-[13px] font-medium">{laneName(l.id)}</span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-mute">{l.prompt || "No prompt yet"}</span>
                <span className="shrink-0 text-[12px] text-dim">{open === i ? "Close" : "Edit"}</span>
              </button>
              <IconButton label={`Remove the ${laneName(l.id)} lane`} onClick={() => { update({ lanes: draft.lanes.filter((_, n) => n !== i) }); setOpen(null); }}><Trash2 className="size-3.5" /></IconButton>
            </div>
            {open === i && (
              <div className="mt-2 space-y-2">
                {area("What this reviewer looks for", l.prompt, (prompt) => set(i, { prompt }))}
                <AgentModel label="Reviewer" agent={l.agent} model={l.model} effort={l.effort} inherit="Same as the planner" onChange={(agent, model, effort) => set(i, { agent, model, effort })} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input aria-label="New lane name" className={input} placeholder="New reviewer, for example accessibility" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
        <Button className={quiet} disabled={!id || taken} onClick={add}>Add reviewer</Button>
      </div>
      {taken && <p role="alert" className="text-[12px] text-bad">There is already a reviewer called {laneName(id)}.</p>}
    </div>
  );
}

/** "Use for this project": which toolbox a project gets when a run does not name one. */
function Binding({ toolbox, dirty }: { toolbox: Toolbox; dirty: boolean }) {
  const repos = useApp((s) => s.repos);
  const current = useApp((s) => s.workspaces.find((w) => w.id === s.selectedId)?.repoId);
  const [repoId, setRepoId] = useState("");
  const repo = repos.find((r) => r.id === repoId) ?? repos.find((r) => r.id === current) ?? repos[0];
  const [status, setStatus] = useState<{ id: string; name: string; source: "override" | "project" | "binding" | "template" } | null>(null);
  const [tick, setTick] = useState(0);
  const action = useAction();
  useEffect(() => {
    let live = true;
    setStatus(null);
    action.setError("");
    if (!repo?.trusted) return;
    toolboxApi.resolve(repo.id).then(
      (r) => live && setStatus({ id: r.toolbox.id, name: r.toolbox.name, source: r.source }),
      (e) => live && action.setError(String(e)),
    );
    return () => { live = false; };
  }, [repo?.id, repo?.trusted, tick]);
  if (!repo) return <p className="text-[12px] text-mute">Add a project to choose a toolbox for it.</p>;
  const bind = (id: string | null) => void action.run(id ? "bind" : "clear", async () => {
    await toolboxApi.bind(repo.id, id);
    setTick((n) => n + 1);
  });
  const uses = status?.source === "binding" && status.id === toolbox.id;
  return (
    <div className="space-y-1.5 rounded-2xl bg-panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Project to use this toolbox for" className={cn(input, "!w-auto max-w-[220px]")} value={repo.id} onChange={(e) => setRepoId(e.target.value)}>
          {repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        {!repo.trusted ? (
          <Button className={quiet} onClick={() => askToTrust(repo.id)}>Trust project…</Button>
        ) : (
          <>
            <ActionButton className={quiet} busy={action.busy === "bind"} busyLabel="Saving…" disabled={!toolbox.id || uses || !!action.busy} onClick={() => bind(toolbox.id)}>Use for this project</ActionButton>
            {status?.source === "binding" && <ActionButton busy={action.busy === "clear"} busyLabel="Clearing…" disabled={!!action.busy} onClick={() => bind(null)}>Clear choice</ActionButton>}
          </>
        )}
      </div>
      <p className="text-[12px] text-mute">
        {!repo.trusted ? "Trust the project before choosing its toolbox." : status ? `${repo.name} now uses “${status.name}”. ${sourceLabel(status.source)}.` : "Checking…"}
        {status?.source === "project" && " The project's file comes before a choice made here."}
        {!toolbox.id && " Save this toolbox first."}
        {toolbox.id && dirty && " A project gets the saved version."}
      </p>
      {action.error && <Problem>{action.error}</Problem>}
    </div>
  );
}

export function Editor({ draft }: { draft: Draft }) {
  const toolbox = fromDraft(draft);
  const problems = useProblems(draft);
  const dirty = isDirty(draft);
  const builtin = draft.base.builtin;
  const saved = !!draft.base.id && !builtin;
  const action = useAction();
  const [menu, setMenu] = useState(false);
  useEffect(() => action.setError(""), [draft.base.id]);
  const of = (section: EditorSection) => problems.filter((p) => sectionOf(p) === section);
  // An untouched template has nothing of its own to lose.
  const unsaved = dirty && (!builtin || JSON.stringify(toolbox) !== JSON.stringify(fromDraft(toDraft(draft.base))));

  const adopt = async (next: Toolbox | null) => {
    await useToolbox.getState().loadToolboxes();
    useToolbox.setState((s) => ({ editor: next ? afterSave(s.editor, draft, next) : null }));
  };
  const save = () => void action.run("save", async () => {
    // A template is never changed: saving it makes a copy under a name of its own.
    const sameName = builtin && toolbox.name === draft.base.name;
    await adopt(await toolboxApi.save(sameName ? copyOf(toolbox) : toolbox));
  });
  const duplicate = () => void action.run("duplicate", async () => adopt(await toolboxApi.save(copyOf(toolbox))));
  const remove = () => void action.run("delete", async () => {
    if (!(await confirmAction(`Delete the toolbox "${draft.base.name}"? Runs already made with it are not changed.`, "Delete"))) return;
    await toolboxApi.delete(draft.base.id);
    await adopt(null);
  });
  const exportable = !!draft.base.id && (builtin || !unsaved);
  const toggleAction = (a: HandoffAction, on: boolean) => update({ actions: on ? [...draft.actions, a] : draft.actions.filter((x) => x !== a) });

  return (
    <div data-toolbox-editor className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageColumn scroll className="pt-0">
      <header className="sticky top-0 z-10 space-y-2 bg-bg pb-3 pt-6">
        <div className="flex items-center gap-2">
          <input aria-label="Toolbox name" className={cn(input, "!text-[15px] font-semibold")} value={draft.name} onChange={(e) => update({ name: e.target.value })} />
          <ActionButton variant="primary" className="shrink-0 whitespace-nowrap" busy={action.busy === "save"} busyLabel="Saving…" disabled={!!action.busy || problems.length > 0 || (!builtin && !unsaved)} onClick={save}>
            {builtin ? "Save a copy" : "Save"}
          </ActionButton>
          <div className="relative">
            <IconButton label="Toolbox actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis className="size-4" /></IconButton>
            {menu && (
              <Menu aria-label="Toolbox actions" onDismiss={() => setMenu(false)} className="absolute right-0 top-full z-20 mt-1 w-48 rounded-[14px] bg-raised p-1.5 shadow-pop">
                <ActionButton role="menuitem" className="w-full justify-start" busy={action.busy === "duplicate"} busyLabel="Duplicating…" disabled={!!action.busy || problems.length > 0} onClick={() => { setMenu(false); duplicate(); }}>Duplicate</ActionButton>
                <CopyButton role="menuitem" className="w-full justify-start" label="Copy YAML" disabled={!exportable} text={() => toolboxApi.export(draft.base.id)} />
                <ActionButton role="menuitem" className="w-full justify-start" busy={action.busy === "export"} busyLabel="Saving…" disabled={!exportable || !!action.busy}
                  onClick={() => { setMenu(false); void action.run("export", async () => await saveText(`${draft.base.name.replace(/[^\w.-]+/g, "-") || "toolbox"}.yaml`, await toolboxApi.export(draft.base.id))); }}>
                  Save YAML file
                </ActionButton>
                {saved && <ActionButton role="menuitem" className="w-full justify-start" busy={action.busy === "delete"} busyLabel="Deleting…" disabled={!!action.busy} onClick={() => { setMenu(false); remove(); }}>Delete</ActionButton>}
              </Menu>
            )}
          </div>
        </div>
        <p role="status" className="text-[12px] text-mute">
          {builtin ? "A built-in template. Saving makes your own copy." : !draft.base.id ? "Not saved yet." : unsaved ? "You have unsaved changes." : "Saved."}
          {problems.length > 0 && <span className="text-bad"> {problems.length} {problems.length === 1 ? "problem" : "problems"} to fix below.</span>}
        </p>
        {action.error && <Problem>{action.error}</Problem>}
      </header>
          {of("name").length > 0 && <Problem>{of("name").join("\n")}</Problem>}
          <Binding toolbox={toolbox} dirty={unsaved} />

          <Section title="Guidance" problems={of("guidance")}>
            {area("Guidance for every stage", draft.guidance, (guidance) => update({ guidance }), { rows: 4, placeholder: "Rules, conventions and things never to do" })}
          </Section>
          <Section title="Test commands" problems={[]} hint="They run on this PC in the run's copy of the project.">
            {area("Commands to check the change, one per line", draft.test, (test) => update({ test }), { mono: true, hint: draft.test.trim() ? undefined : "Without a test command, nothing is built or tested." })}
          </Section>
          <Section title="Reviewers" problems={of("lanes")} hint="Read-only reviewers that check the diff once the tests pass. More reviewers cost more.">
            <Lanes draft={draft} />
          </Section>
          <Section title="Planner" problems={of("planner")} fold hint="Reads only. Nothing changes until you approve the plan.">
            <AgentModel label="Planner" agent={draft.planner.agent} model={draft.planner.model} effort={draft.planner.effort} onChange={(agent, model, effort) => update({ planner: { ...draft.planner, agent: agent!, model, effort } })} />
            {area("Planner instructions", draft.planner.instructions, (instructions) => update({ planner: { ...draft.planner, instructions } }))}
          </Section>
          <Section title="Implementer" problems={of("implementer")} fold>
            <AgentModel label="Implementer" agent={draft.implementer.agent} model={draft.implementer.model} effort={draft.implementer.effort} onChange={(agent, model, effort) => update({ implementer: { ...draft.implementer, agent: agent!, model, effort } })} />
            {draft.implementer.agent === "claude" && <ConnectedApps checked={draft.useConnectedApps} onChange={(useConnectedApps) => update({ useConnectedApps })} />}
            {area("Implementer instructions", draft.implementer.instructions, (instructions) => update({ implementer: { ...draft.implementer, instructions } }))}
          </Section>
          <Section title="Setup and other commands" problems={of("environment")} fold hint="Commands run on this PC, one per line, in the run's copy of the project.">
            {area("Setup commands", draft.setup, (setup) => update({ setup }), { mono: true })}
            {area("Teardown commands, always run after setup", draft.teardown, (teardown) => update({ teardown }), { mono: true })}
            <div className="flex flex-wrap items-end gap-3">
              {number("Time limit per command (seconds)", draft.timeoutSeconds, (timeoutSeconds) => update({ timeoutSeconds }))}
              {check("Run a failed test once more", draft.retryFailedOnce, (retryFailedOnce) => update({ retryFailedOnce }))}
            </div>
            {area("Command denylist, one per line", draft.denylist, (denylist) => update({ denylist }), { mono: true, hint: "Only catches typos. It is not protection: the same command can be written other ways. Project trust and agent access are the limit." })}
          </Section>
          <Section title="Files" problems={[]} fold>
            {area("Files always read, one per line", draft.includeFiles, (includeFiles) => update({ includeFiles }), { mono: true })}
            {area("Files reviewers do not see, one pattern per line", draft.excludeGlobs, (excludeGlobs) => update({ excludeGlobs }), { mono: true })}
          </Section>
          <Section title="Loop limits" problems={of("loop")} fold>
            <div className="flex flex-wrap gap-2">
              <label className="min-w-[180px] flex-1 space-y-1">
                <span className="block text-[12px] font-medium text-dim">Finish when nothing is left above</span>
                <select className={input} value={draft.stopThreshold} onChange={(e) => update({ stopThreshold: e.target.value as Draft["stopThreshold"] })}>
                  <option value="none">None: fix every finding</option>
                  <option value="nit">Nit</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                </select>
              </label>
              {number("Maximum passes", draft.maxIterations, (maxIterations) => update({ maxIterations }))}
            </div>
            <div className="flex flex-wrap gap-2">
              {number("Token limit", draft.maxTokens, (maxTokens) => update({ maxTokens }), "No limit")}
              {number("Time limit (minutes)", draft.maxMinutes, (maxMinutes) => update({ maxMinutes }), "No limit")}
            </div>
            <div className="space-y-1">
              <span className="block text-[12px] font-medium text-dim">After a fix, review again with</span>
              <Segmented label="Re-review" value={draft.reReview} options={[{ value: "targeted", label: "Reviewers that need it" }, { value: "full", label: "Every reviewer" }]} onChange={(reReview) => update({ reReview })} />
            </div>
          </Section>
          <Section title="If it gives up" problems={of("onFailure")} fold hint="When passes, tokens or time run out, or it goes in circles. Your own checkout is never touched.">
            {([
              ["pause", "Stop and keep the changes", "They stay in the run's copy of the project."],
              ["wipBranch", "Put them on a local branch", "A toolbox/wip branch with the open findings."],
              ["rollback", "Roll back", "The run's copy of the project goes back to where it started. It cannot be resumed."],
            ] as const).map(([value, label, detail]) => (
              <label key={value} className="flex items-start gap-2 text-[13px]">
                <input type="radio" name="on-failure" className="mt-0.5 accent-[var(--accent)]" checked={draft.onFailure === value} onChange={() => update({ onFailure: value })} />
                <span>{label}<span className="block text-[12px] text-mute">{detail}</span></span>
              </label>
            ))}
          </Section>
          <Section title="Handoff" problems={of("handoff")} fold hint="What you can choose when a run finishes. Nothing here happens by itself.">
            {check("Open draft PR", draft.actions.includes("draftPr"), (on) => toggleAction("draftPr", on))}
            {check("Commit on this computer", draft.actions.includes("commitLocal"), (on) => toggleAction("commitLocal", on))}
            {check("Fix remaining findings", draft.actions.includes("fixRemaining"), (on) => toggleAction("fixRemaining", on))}
            {check("Follow up", draft.actions.includes("followUp"), (on) => toggleAction("followUp", on))}
            {check("Use conventional commit messages", draft.conventionalCommits, (conventionalCommits) => update({ conventionalCommits }))}
          </Section>
      </PageColumn>
    </div>
  );
}
