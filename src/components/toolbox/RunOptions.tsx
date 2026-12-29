// What can be changed for one run without touching the toolbox it starts from.
import type { Toolbox } from "../../lib/ipc";
import type { limitNote } from "../../lib/toolbox/estimate";
import { laneName } from "../../lib/toolbox/view";
import { preset, presetOf, type OptionsDraft, type Preset } from "../../lib/toolbox/options";
import { Segmented } from "../settings/controls";
import { Button, cn } from "../ui";
import { AgentModel, ConnectedApps, Field, Problem, input, quiet } from "./shared";

interface Props {
  toolbox: Toolbox;
  value: OptionsDraft;
  problems: string[];
  /** Why the test commands are what they are, and the project's check command if it can be added. */
  notes: string[];
  checkCommand: string | null;
  /** What to say beside the token limit when a run may reach it. */
  limit: ReturnType<typeof limitNote>;
  onChange: (next: OptionsDraft) => void;
}

export function RunOptions({ toolbox, value, problems, notes, checkCommand, limit, onChange }: Props) {
  const lines = value.test.split("\n").map((l) => l.trim());
  const set = (patch: Partial<OptionsDraft>) => onChange({ ...value, ...patch });
  const toggle = (id: string) => set({ lanes: value.lanes.includes(id) ? value.lanes.filter((l) => l !== id) : [...value.lanes, id] });
  const number = (label: string, key: "passes" | "tokens" | "minutes", placeholder?: string) => (
    <label className="min-w-[120px] flex-1 space-y-1">
      <span className="block text-[12px] font-medium text-dim">{label}</span>
      <input className={cn(input, "tabular-nums")} inputMode="numeric" value={value[key]} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value })} />
    </label>
  );
  return (
    <section aria-label="Options for this run" className="space-y-3 rounded-md border border-line p-3" data-testid="run-options">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Options for this run</h3>
        <Segmented<Preset | "own"> label="Preset" value={presetOf(toolbox, value) ?? "own"}
          options={[{ value: "quick", label: "Quick" }, { value: "standard", label: "Standard" }, { value: "thorough", label: "Thorough" }]}
          onChange={(kind) => kind !== "own" && onChange(preset(toolbox, kind, value))} />
      </div>
      <fieldset className="space-y-1.5">
        <legend className="mb-1.5 text-[12px] font-medium text-dim">Reviewers</legend>
        <div className="flex flex-wrap gap-1.5">
          {toolbox.lanes.map((l) => {
            const on = value.lanes.includes(l.id);
            return (
              <label key={l.id} title={l.prompt} className={cn("flex cursor-pointer items-center gap-1.5 rounded-[4px] border px-2 py-1 text-[12px]", on ? "border-line-strong bg-hover text-fg" : "border-line text-mute hover:text-dim")}>
                <input type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={on} onChange={() => toggle(l.id)} />
                {laneName(l.id)}
              </label>
            );
          })}
        </div>
        {!value.lanes.length && !value.extraCheck.trim() && <p className="text-[12px] text-warn">No reviewer is chosen, so nobody checks the change.</p>}
      </fieldset>
      <Field label="Also check (optional)">
        <input className={input} value={value.extraCheck} placeholder="For example: error messages stay in plain English" onChange={(e) => set({ extraCheck: e.target.value })} />
      </Field>
      <div className="flex flex-wrap gap-2">
        {number("Passes, at most", "passes")}
        {number("Token limit", "tokens", "No limit")}
        {number("Minutes, at most", "minutes", "No limit")}
      </div>
      {limit && <p className={cn("text-[12px]", limit.warn ? "text-warn" : "text-mute")}>{limit.text}</p>}
      <Field label="Findings to fix">
        <select className={input} value={value.stopThreshold} onChange={(e) => set({ stopThreshold: e.target.value as OptionsDraft["stopThreshold"] })}>
          <option value="none">All of them, nits included</option>
          <option value="nit">Low and above</option>
          <option value="low">Medium and above</option>
          <option value="medium">High and critical only</option>
        </select>
      </Field>
      <AgentModel label="Planner" agent={value.planner.agent} model={value.planner.model} effort={value.planner.effort} onChange={(agent, model, effort) => set({ planner: { agent: agent!, model, effort } })} />
      <AgentModel label="Implementer" agent={value.implementer.agent} model={value.implementer.model} effort={value.implementer.effort} onChange={(agent, model, effort) => set({ implementer: { agent: agent!, model, effort } })} />
      {value.implementer.agent === "claude" && <ConnectedApps checked={value.useConnectedApps} onChange={(useConnectedApps) => set({ useConnectedApps })} />}
      <Field label="Test commands, one per line" hint={value.test.trim() ? "They run on this PC in the run's workspace after each change." : "Without one, nothing is built or tested. Only the reviewers check the change."}>
        <textarea className={cn(input, "font-mono text-[12px]")} rows={Math.min(6, Math.max(2, lines.length))} spellCheck={false} value={value.test} onChange={(e) => set({ test: e.target.value })} />
      </Field>
      {notes.length > 0 && (
        <ul aria-label="How these commands were found" className="space-y-0.5 text-[12px] text-mute">
          {notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      {checkCommand && !lines.includes(checkCommand) && (
        <Button className={quiet} onClick={() => set({ test: [value.test.trim(), checkCommand].filter(Boolean).join("\n") })}>
          Add the check command: <code className="break-all font-mono">{checkCommand}</code>
        </Button>
      )}
      {problems.length > 0 && <Problem>{problems.join("\n")}</Problem>}
    </section>
  );
}
