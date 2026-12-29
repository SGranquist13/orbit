import { ArrowDown, ArrowUp, GripVertical, Play, Plus, Trash2 } from "lucide-react";
import { UNTRUSTED_NOTE } from "../lib/trust";
import { useCallback, useEffect, useState } from "react";
import { backlogApi, type AgentKind, type BacklogItem } from "../lib/ipc";
import { timeAgo } from "../lib/attention";
import { fill, placeholders } from "../lib/templates";
import { useApp } from "../stores/app";
import { Button, agentLabel, cn } from "./ui";

const inputCls = "rounded-lg border-[1.5px] border-line-strong bg-bg px-2 py-1 text-[12px] font-medium text-fg placeholder:text-mute focus:outline-none";
const statusTone: Record<BacklogItem["status"], string> = { queued: "border border-line-strong", started: "bg-run animate-pulse-dot", done: "bg-ok", dropped: "bg-mute/50" };
const statusLabel: Record<BacklogItem["status"], string> = { queued: "Queued", started: "Running", done: "Done", dropped: "Dropped" };

/** The per-repo list of someday tasks. Orbit starts the top one by itself when the fleet is idle (Settings > Agents). */
export function Backlog() {
  const repos = useApp((s) => s.repos);
  const workspaces = useApp((s) => s.workspaces);
  const repoId = useApp((s) => s.backlogRepo) ?? repos[0]?.id ?? null;
  const settings = useApp((s) => s.settings);
  const [items, setItems] = useState<BacklogItem[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!repoId) return setItems([]);
    try {
      const list = await backlogApi.list(repoId);
      // A slow answer for the repository shown before must not replace this one's.
      if ((useApp.getState().backlogRepo ?? useApp.getState().repos[0]?.id) === repoId) setItems(list);
    } catch (e) {
      useApp.getState().setError(String(e));
    }
  }, [repoId]);
  useEffect(() => {
    void refresh();
    let off: (() => void) | undefined;
    let live = true;
    backlogApi.onChanged(() => void refresh()).then((u) => (live ? (off = u) : u()), e => {
      if (live) useApp.getState().setError("Couldn’t watch backlog changes. Reopen this view to retry. " + String(e));
    });
    return () => {
      live = false;
      off?.();
    };
  }, [refresh]);

  const queued = items.filter((i) => i.status === "queued");
  const earlier = items.filter((i) => i.status !== "queued").sort((a, b) => (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      useApp.getState().setError(String(e));
    }
    setBusy(null);
    void refresh();
  };
  const move = (id: string, delta: number) => {
    if (!repoId) return;
    const order = queued.map((i) => i.id);
    const from = order.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= order.length) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    void act(id, () => backlogApi.reorder(repoId, order));
  };
  const dropOn = (target: string) => {
    if (!repoId || !dragging || dragging === target) return setDragging(null);
    const order = queued.map((i) => i.id).filter((i) => i !== dragging);
    order.splice(order.indexOf(target), 0, dragging);
    const id = dragging;
    setDragging(null);
    void act(id, () => backlogApi.reorder(repoId, order));
  };


  const auto = settings?.backlogAutoStart;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="backlog">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-6 py-2.5 text-[12px] text-mute">
        <select
          aria-label="Repository"
          value={repoId ?? ""}
          onChange={(e) => useApp.setState({ backlogRepo: e.target.value })}
          className="h-7 rounded-lg border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium text-fg focus:outline-none"
        >
          {repos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <span>
          {auto
            ? `Starts the top item by itself after ${settings?.backlogIdleMinutes ?? 20} idle minutes.`
            : "Auto-start is off: items run when you press Start now."}
        </span>
        <button className="font-medium text-dim underline-offset-2 hover:text-fg hover:underline" onClick={() => useApp.getState().openSettingsAt("agents:backlogAutoStart")}>
          Change
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {!repoId ? (
          <p className="text-[13px] text-mute">Add a repository first.</p>
        ) : (
          <div className="mx-auto max-w-[760px] space-y-5">
            <AddItem repoId={repoId} onAdded={() => void refresh()} />
            {repos.find((r) => r.id === repoId)?.trusted === false && (
              <p className="text-[12px] text-warn">{UNTRUSTED_NOTE} Queued items wait here.</p>
            )}
            <section>
              <h2 className="mb-2 text-[13px] font-semibold text-fg">Queue</h2>
              {queued.length === 0 ? (
                <p className="text-[13px] leading-relaxed text-mute">Nothing queued. Add tasks you want done someday; Orbit picks them up when you and your agents are quiet.</p>
              ) : (
                <ul className="space-y-1" data-testid="backlog-queue">
                  {queued.map((it, i) => (
                    <li
                      key={it.id}
                      data-backlog-item={it.id}
                      draggable={editing !== it.id}
                      onDragStart={() => setDragging(it.id)}
                      onDragEnd={() => setDragging(null)}
                      onDragOver={(e) => dragging && e.preventDefault()}
                      onDrop={() => dropOn(it.id)}
                      className={cn("rounded-md bg-panel px-3 py-3", dragging === it.id && "opacity-40")}
                    >
                      <div className="flex items-start gap-2">
                        <GripVertical className="mt-0.5 size-3.5 shrink-0 cursor-grab text-mute" aria-hidden />
                        <span className="mt-0.5 w-4 shrink-0 text-right text-[12px] tabular-nums text-mute">{i + 1}</span>
                        {editing === it.id ? (
                          <EditItem item={it} onDone={() => (setEditing(null), void refresh())} />
                        ) : (
                          <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(it.id)} title="Edit">
                            <div className="line-clamp-2 whitespace-pre-wrap text-[13px] font-medium">{it.text}</div>
                            <div className="mt-0.5 text-[12px] text-mute">
                              {it.agent ? agentLabel[it.agent] : "Default agent"}
                              {it.runAsGoal && " · goal"}
                              {it.templateId && " · from a template"}
                            </div>
                          </button>
                        )}
                        {editing !== it.id && (
                          <div className="flex shrink-0 items-center gap-0.5">
                            <IconButton label="Move up" disabled={i === 0 || busy === it.id} onClick={() => move(it.id, -1)}>
                              <ArrowUp className="size-3.5" />
                            </IconButton>
                            <IconButton label="Move down" disabled={i === queued.length - 1 || busy === it.id} onClick={() => move(it.id, 1)}>
                              <ArrowDown className="size-3.5" />
                            </IconButton>
                            <Button variant="outline" data-action="start-now" disabled={busy === it.id} onClick={() => void act(it.id, async () => { const ws = await backlogApi.startNow(it.id); useApp.getState().upsertWorkspace(ws); })}>
                              <Play className="size-3" /> Start now
                            </Button>
                            <IconButton label="Drop" disabled={busy === it.id} onClick={() => void act(it.id, () => backlogApi.drop(it.id))}>
                              <Trash2 className="size-3.5" />
                            </IconButton>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {earlier.length > 0 && (
              <section>
                <h2 className="mb-2 text-[13px] font-semibold text-fg">Earlier</h2>
                <ul className="space-y-0.5" data-testid="backlog-earlier">
                  {earlier.map((it) => (
                    <li key={it.id} data-backlog-item={it.id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover/70">
                      <span className={cn("size-2 shrink-0", statusTone[it.status])} title={statusLabel[it.status]} />
                      <span className={cn("min-w-0 flex-1 truncate text-[13px]", it.status === "dropped" && "text-mute line-through")}>{it.text.split("\n")[0]}</span>
                      <span className="shrink-0 text-[12px] tabular-nums text-mute">
                        {statusLabel[it.status]}
                        {it.startedAt ? ` · ${timeAgo(it.startedAt)}` : ""}
                      </span>
                      {workspaces.some((w) => w.id === it.workspaceId) && (
                        <button className="shrink-0 text-[12px] font-medium text-dim underline-offset-2 hover:text-fg hover:underline" onClick={() => useApp.getState().select(it.workspaceId)}>
                          Open
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button title={label} aria-label={label} disabled={disabled} onClick={onClick} className="grid size-7 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg disabled:opacity-30">
      {children}
    </button>
  );
}

function EditItem({ item, onDone }: { item: BacklogItem; onDone: () => void }) {
  const [text, setText] = useState(item.text);
  const [agent, setAgent] = useState<AgentKind | "">(item.agent ?? "");
  const [goal, setGoal] = useState(item.runAsGoal);
  const save = async () => {
    try {
      await backlogApi.edit(item.id, text, agent || null, item.model, goal);
      onDone();
    } catch (e) {
      useApp.getState().setError(String(e));
    }
  };
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <textarea autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)} className={cn(inputCls, "block w-full resize-y")} />
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-mute">
        <AgentSelect value={agent} onChange={setAgent} />
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={goal} onChange={(e) => setGoal(e.target.checked)} /> Run as goal
        </label>
        <span className="flex-1" />
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!text.trim()} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </div>
  );
}

function AgentSelect({ value, onChange }: { value: AgentKind | ""; onChange: (v: AgentKind | "") => void }) {
  return (
    <select aria-label="Agent" value={value} onChange={(e) => onChange(e.target.value as AgentKind | "")} className={cn(inputCls, "h-7")}>
      <option value="">Default agent</option>
      <option value="claude">{agentLabel.claude}</option>
      <option value="codex">{agentLabel.codex}</option>
    </select>
  );
}

/** Adds an item from plain text or from a template (its blanks become a small form). */
function AddItem({ repoId, onAdded }: { repoId: string; onAdded: () => void }) {
  const templates = useApp((s) => s.templates);
  const [text, setText] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [vals, setVals] = useState<Record<string, string>>({});
  const [agent, setAgent] = useState<AgentKind | "">("");
  const [goal, setGoal] = useState(false);
  const [busy, setBusy] = useState(false);
  const template = templates.find((t) => t.id === templateId);
  const slots = template ? placeholders(template.body) : [];
  const missing = slots.filter((p) => p.def === null && !vals[p.name]?.trim());
  const preview = template ? fill(template.body, vals, true) : text;

  const pick = (id: string) => {
    const t = templates.find((x) => x.id === id);
    setTemplateId(id);
    setVals({});
    setAgent((t?.agent as AgentKind | null) ?? "");
    setGoal(t?.runAsGoal ?? false);
  };
  const add = async () => {
    if (busy || !preview.trim() || missing.length > 0) return;
    setBusy(true);
    try {
      await backlogApi.add({ repoId, text: template ? null : text, templateId: template?.id ?? null, values: vals, agent: agent || null, runAsGoal: goal });
      setText("");
      setVals({});
      setTemplateId("");
      setAgent("");
      setGoal(false);
      onAdded();
    } catch (e) {
      useApp.getState().setError(String(e));
    }
    setBusy(false);
  };

  return (
    <div className="rounded-[10px] border-[1.5px] border-line-strong bg-raised p-3" data-testid="backlog-add">
      {templates.length > 0 && (
        <div className="mb-2 flex items-center gap-2">
          <span className="label text-mute">From</span>
          <select aria-label="Template" value={templateId} onChange={(e) => pick(e.target.value)} className={cn(inputCls, "h-7 min-w-0 flex-1")}>
            <option value="">Plain text</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {template ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            {slots.map((p) => (
              <label key={p.name} className="min-w-0 text-[12px] font-medium text-mute">
                {p.name}
                <input data-backlog-field={p.name} value={vals[p.name] ?? ""} onChange={(e) => setVals({ ...vals, [p.name]: e.target.value })} placeholder={p.def ?? "required"} className={cn(inputCls, "mt-0.5 block w-full")} />
              </label>
            ))}
          </div>
          <p className="line-clamp-3 whitespace-pre-wrap text-[12px] text-mute">{preview}</p>
        </div>
      ) : (
        <textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void add();
          }}
          placeholder="A task for someday: what should an agent do?"
          className={cn(inputCls, "block w-full resize-y text-[13px]")}
        />
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-mute">
        <AgentSelect value={agent} onChange={setAgent} />
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={goal} onChange={(e) => setGoal(e.target.checked)} /> Run as goal
        </label>
        <span className="flex-1" />
        <Button variant="primary" data-action="backlog-add" disabled={busy || !preview.trim() || missing.length > 0} onClick={() => void add()}>
          <Plus className="size-3.5" /> Add to backlog
        </Button>
      </div>
    </div>
  );
}
