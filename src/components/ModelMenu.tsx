// The one model and effort picker: the chat's prompt box, New chat and Toolbox stages.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { agentProblem, offeredAgents } from "../lib/agents";
import type { AgentKind } from "../lib/ipc";
import { chipLabel, EFFORT_LABELS, effortsFor, modelLabelFor, modelsFor, validModelId } from "../lib/settings";
import { useApp } from "../stores/app";
import { AgentIcon, Menu, agentLabel, cn } from "./ui";
import { chipChevron } from "./prompt/HeaderChip";

const row = "flex w-full items-start gap-2 rounded-md px-2.5 py-1 text-left hover:bg-hover";

export function ModelMenu({ agent, model, effort, onChange, local = [], className, defaultName, note, onAgent, ...trigger }: {
  agent: AgentKind;
  /** "" = the agent's default model. */
  model: string;
  /** "" = the model's default effort. */
  effort: string;
  onChange: (model: string, effort: string) => void;
  /** Installed Ollama models to offer. */
  local?: string[];
  /** What "" is called where it doesn't mean the agent's default model. */
  defaultName?: string;
  /** Offers the other agents in the same menu; the button then carries the agent's logo. */
  onAgent?: (agent: AgentKind) => void;
  /** Said under the list, before a model is picked. */
  note?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onChange">) {
  const settings = useApp((s) => s.settings);
  const lists = useApp((s) => s.agentModels);
  const catalog = useApp((s) => s.agents);
  const [at, setAt] = useState<React.CSSProperties | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => { setAt(null); setOther(null); };

  useEffect(() => {
    if (!at) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [at]);

  // Drawn over the page so no scrolling panel or dialog can clip it: above a chip low in the window.
  const open = () => {
    // Line up with the chip around the button, not the text inside it.
    const r = (button.current!.closest("[data-chip]") ?? button.current!).getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    setAt(r.top > below
      ? { left: r.left, bottom: below + r.height + 6, maxHeight: r.top - 10 }
      : { left: r.left, top: r.bottom + 6, maxHeight: below - 14 });
  };

  // Asking one of the newer agents for its models starts it, so only once its menu is open.
  const isOpen = !!at;
  useEffect(() => { if (isOpen) void useApp.getState().loadAgentModels(agent); }, [isOpen, agent]);

  const agents = offeredAgents(catalog, agent);
  const ids = [...new Set([...modelsFor(agent, settings, lists), ...(agentProblem(agent, { remote: true }) ? [] : local).map((m) => `local:${m}`), model])];
  const efforts = effortsFor(agent, model, lists);
  const shown = efforts.includes(effort) ? effort : "";
  const fallbackName = defaultName ?? chipLabel(agent, "", "", lists);
  const label = !model && defaultName
    ? [defaultName, shown && (EFFORT_LABELS[shown] ?? shown)].filter(Boolean).join(" · ")
    : chipLabel(agent, model, effort, lists);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const id = other?.trim() ?? "";
    if (!validModelId(id, agent)) return;
    onChange(id, effort);
    close();
  };

  return (
    <>
      <button type="button" {...trigger} aria-label={`${trigger["aria-label"]}: ${label}`} ref={button} aria-haspopup="menu" aria-expanded={!!at} onClick={() => (at ? close() : open())}
        className={cn("flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-fg disabled:text-dim", className)}>
        {onAgent && <AgentIcon agent={agent} className="size-3.5" />}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown aria-hidden className={cn(chipChevron, trigger.disabled && "opacity-50")} />
      </button>
      {at && !trigger.disabled && createPortal(
        <Menu ref={menu} onDismiss={close} aria-label="Model and effort" data-model-menu style={at}
          className="fixed z-[70] flex w-[372px] flex-col overflow-hidden rounded-[10px] border-[1.5px] border-line-strong bg-raised p-1 shadow-hard">
          {onAgent && (
            <div role="group" aria-label="Agent" className="mb-1 flex shrink-0 flex-wrap gap-1 border-b border-line pb-1">
              {agents.map((a) => (
                <button type="button" key={a} role="menuitemradio" aria-checked={a === agent} data-agent={a} onClick={() => { if (a !== agent) { setOther(null); onAgent(a); } }}
                  className={cn("flex h-8 flex-1 items-center justify-center gap-2 rounded-lg px-2 text-[12.5px] font-medium", a === agent ? "bg-hover text-fg" : "text-mute hover:text-fg")}>
                  <AgentIcon agent={a} className="size-3.5" />{agentLabel[a]}
                </button>
              ))}
            </div>
          )}
          {/* The list scrolls; the effort row under it stays in view. */}
          <div className="min-h-[72px] overflow-y-auto">
            {ids.map((id) => {
              const info = lists[agent]?.find((m) => m.id === id);
              const name = !id ? fallbackName : id.startsWith("local:") ? `Local: ${id.slice(6)} (experimental)` : modelLabelFor(agent, id, lists);
              return (
                <button type="button" key={id} role="menuitemradio" aria-checked={id === model} data-model={id}
                  autoFocus={id === model} onClick={() => onChange(id, effort)} className={cn(row, id === model && "bg-hover")}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-fg">{name}</span>
                    {info?.description && <span title={info.description} className="block truncate text-[12px] font-normal text-mute">{info.description}</span>}
                  </span>
                  {id === model && <Check aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
                </button>
              );
            })}
            {other === null ? (
              <button type="button" role="menuitem" onClick={() => setOther("")} className={cn(row, "text-[12px] font-medium text-dim")}>Other model…</button>
            ) : (
              <form onSubmit={submit} className="px-2.5 py-1.5">
                <input autoFocus aria-label="Model ID" value={other} onChange={(e) => setOther(e.target.value)} placeholder="Exact model ID, then Enter"
                  className="h-7 w-full rounded-lg border-[1.5px] border-line-strong bg-bg px-2 text-[12px] text-fg" />
                {other.trim() && !validModelId(other.trim(), agent) && (
                  <p role="alert" className="mt-1 text-[11px] text-warn">Use letters, numbers and . _ - [ ] : / @ only, not starting with -.</p>
                )}
              </form>
            )}
          </div>
          {note && <p data-model-note className="shrink-0 border-t border-line px-2.5 py-1.5 text-[11px] text-mute">{note}</p>}
          {efforts.length > 0 && (
            <div role="group" aria-label="Effort" className="mt-1 shrink-0 border-t border-line px-3 pb-2.5 pt-2.5">
              <p className="mb-2 text-[12px] font-medium text-mute">Effort</p>
              <div className={cn("grid gap-1.5", efforts.length < 6 ? "grid-cols-3" : "grid-cols-4")}>
                {["", ...efforts].map((level) => (
                  <button type="button" key={level} role="menuitemradio" aria-checked={level === shown} data-effort={level}
                    onClick={() => { onChange(model, level); close(); }}
                    className={cn("h-8 whitespace-nowrap rounded-lg px-1 text-[13px] font-medium", level === shown ? "bg-fg text-bg" : "bg-hover text-dim hover:text-fg")}>
                    {level ? (EFFORT_LABELS[level] ?? level) : "Default"}
                  </button>
                ))}
              </div>
            </div>
          )}
        </Menu>,
        document.body,
      )}
    </>
  );
}
