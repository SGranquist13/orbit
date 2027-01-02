import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { offeredAgents } from "../../lib/agents";
import { confirmAction } from "../../lib/confirm";
import { chipLabel } from "../../lib/completion";
import { templateApi, type AgentKind, type Template } from "../../lib/ipc";
import { placeholders } from "../../lib/templates";
import { useApp } from "../../stores/app";
import { Button, agentLabel, cn } from "../ui";
import { Row } from "./controls";

const input = "rounded-lg border border-transparent bg-raised px-2.5 py-1.5 text-[13px] text-fg placeholder:text-mute focus:border-line-strong";

interface Draft {
  id: string | null;
  name: string;
  body: string;
  agent: AgentKind | "";
  model: string;
  profile: string;
  runAsGoal: boolean;
  checks: string;
}
const blank: Draft = { id: null, name: "", body: "", agent: "", model: "", profile: "", runAsGoal: false, checks: "" };
const toDraft = (t: Template): Draft => ({ id: t.id, name: t.name, body: t.body, agent: t.agent ?? "", model: t.model ?? "", profile: t.profile ?? "", runAsGoal: t.runAsGoal, checks: t.goalChecks.join("\n") });

/** Saved prompts with blanks: `{{name}}` or `{{name:default}}`. Used by New chat, the message box's # and the backlog. */
export function Templates() {
  const templates = useApp((s) => s.templates);
  const profiles = useApp((s) => s.profiles);
  const catalog = useApp((s) => s.agents);
  const [draft, setDraft] = useState<Draft>(blank);
  const [saved, setSaved] = useState(false);
  useEffect(() => void useApp.getState().refreshTemplates(), []);

  const slots = placeholders(draft.body);
  const patch = (p: Partial<Draft>) => (setSaved(false), setDraft((d) => ({ ...d, ...p })));
  const save = async () => {
    try {
      const t = await templateApi.save({
        id: draft.id,
        name: draft.name,
        body: draft.body,
        agent: draft.agent || null,
        model: draft.model.trim() || null,
        profile: draft.profile || null,
        runAsGoal: draft.runAsGoal,
        goalChecks: draft.checks.split("\n").map((c) => c.trim()).filter(Boolean),
      });
      await useApp.getState().refreshTemplates();
      setDraft(toDraft(t));
      setSaved(true);
    } catch (e) {
      useApp.getState().setError(String(e));
    }
  };
  const remove = async () => {
    if (!draft.id || !(await confirmAction(`Delete the template "${draft.name}"?`))) return;
    try {
      await templateApi.remove(draft.id);
      await useApp.getState().refreshTemplates();
      setDraft(blank);
    } catch (e) {
      useApp.getState().setError(String(e));
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 py-2.5" data-testid="template-list">
        {templates.map((t) => (
          <button
            key={t.id}
            data-template={t.id}
            title={t.name}
            onClick={() => (setSaved(false), setDraft(toDraft(t)))}
            className={cn(
              "h-8 rounded-[10px] px-3 text-[13px] transition-colors",
              draft.id === t.id ? "bg-fg text-bg" : "bg-raised hover:bg-hover",
            )}
          >
            {chipLabel(t.name)}
          </button>
        ))}
        <Button variant="outline" data-action="template-new" onClick={() => (setSaved(false), setDraft(blank))}>
          <Plus className="size-3.5" /> New template
        </Button>
      </div>
      <Row stacked label={draft.id ? "Edit template" : "New template"} description="Write {{name}} for a blank, or {{name:default}} to give it a default.">
        <div className="w-full space-y-2" data-testid="template-editor">
          <input aria-label="Template name" value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder="Name, for example Add tests for {{path}}" className={cn(input, "block w-full")} />
          <textarea aria-label="Template body" rows={6} value={draft.body} onChange={(e) => patch({ body: e.target.value })} placeholder="What the agent should do. Use {{blanks}} for the parts you fill in each time." className={cn(input, "block w-full resize-y text-[13px]")} />
          {slots.length > 0 && (
            <p className="text-[11.5px] text-mute">
              Blanks: {slots.map((p) => (p.def === null ? p.name : `${p.name} (${p.def})`)).join(", ")}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-mute">
            <select aria-label="Template agent" value={draft.agent} onChange={(e) => patch({ agent: e.target.value as AgentKind | "" })} className={cn(input, "h-8 py-0")}>
              <option value="">Default agent</option>
              {offeredAgents(catalog, draft.agent).map((a) => <option key={a} value={a}>{agentLabel[a]}</option>)}
            </select>
            <input aria-label="Template model" value={draft.model} onChange={(e) => patch({ model: e.target.value })} placeholder="Model (optional)" className={cn(input, "h-8 w-40 py-0")} />
            {profiles.length > 0 && (
              <select aria-label="Template role" value={draft.profile} onChange={(e) => patch({ profile: e.target.value })} className={cn(input, "h-8 py-0")}>
                <option value="">No role</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={draft.runAsGoal} onChange={(e) => patch({ runAsGoal: e.target.checked })} /> Run as goal
            </label>
          </div>
          {draft.runAsGoal && (
            <textarea aria-label="Goal checks" rows={2} value={draft.checks} onChange={(e) => patch({ checks: e.target.value })} placeholder="Acceptance checks, one per line (empty = the project's checks)" className={cn(input, "block w-full resize-y")} />
          )}
          <div className="flex items-center gap-2">
            <Button variant="primary" data-action="template-save" disabled={!draft.name.trim() || !draft.body.trim()} onClick={() => void save()}>
              Save template
            </Button>
            {draft.id && (
              <Button variant="outline" onClick={() => void remove()}>
                <Trash2 className="size-3.5" /> Delete
              </Button>
            )}
            {saved && <span className="text-[12px] font-medium text-mute">Saved</span>}
          </div>
        </div>
      </Row>
    </>
  );
}
