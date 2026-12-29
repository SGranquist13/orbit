// Pinned skills with a preview before they run, and the ranking the `/` list shares.
import { useState } from "react";
import { Plus, Zap } from "lucide-react";
import { activeProfile, workspacePackItems, type Skill, type Workspace } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { Button, Popover, agentLabel, cn } from "../ui";

export function rankSkills(skills: Skill[], q: string) {
  const query = q.toLowerCase();
  const score = (s: Skill) => {
    const id = s.id.toLowerCase();
    if (id.startsWith(query)) return 0;
    if (s.name.toLowerCase().startsWith(query)) return 1;
    if (id.includes(query)) return 2;
    if (s.description.toLowerCase().includes(query)) return 3;
    return -1;
  };
  return skills
    .map((s) => [score(s), s] as const)
    .filter(([n]) => n >= 0)
    .sort((a, b) => a[0] - b[0] || a[1].id.localeCompare(b[1].id))
    .map(([, s]) => s);
}

/** `/shipkit:ship` or, when unambiguous, `/ship`. */
export function resolveSkill(skills: Skill[], token: string) {
  const exact = skills.find((s) => s.id === token);
  if (exact) return exact;
  const byName = skills.filter((s) => s.name === token);
  return byName.length === 1 ? byName[0] : undefined;
}

export function SkillChips({ ws, text, onRun }: { ws: Workspace; text: string; onRun: () => void }) {
  const skills = useApp((s) => s.skills);
  const pins = useApp((s) => s.pins);
  const profiles = useApp((s) => s.profiles);
  const [preview, setPreview] = useState<Skill | null>(null);
  // A profile with its own skills replaces the global pins.
  const own = activeProfile(profiles, ws)?.skills ?? [];
  const pinned = workspacePackItems((own.length > 0 ? own : pins).map((id) => skills.find((s) => s.id === id)).filter((s): s is Skill => !!s), ws);
  const args = text.trim();
  const [starting, setStarting] = useState(false);
  const run = async (s: Skill) => {
    setStarting(true);
    if (await useApp.getState().runSkill(ws.id, s.id, text)) {
      setPreview(null);
      onRun();
    }
    setStarting(false);
  };
  return (
    <div className="relative px-3 py-1" onKeyDown={(e) => e.key === "Escape" && setPreview(null)}>
      {preview && (
        <>

          <Popover onDismiss={() => setPreview(null)} className="relative z-20 mb-2 w-full space-y-2.5 rounded-[10px] bg-panel p-3" data-skill-preview={preview.id}>
            <div className="flex items-center gap-2">
              <Zap className="size-3.5 text-accent" strokeWidth={2.75} />
              <span className="text-[13px] font-semibold">{preview.name}</span>
              <span className="text-[12px] text-mute">{preview.kind}</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-dim">{preview.description || "No description."}</p>
            <div>
              <div className="mb-1 text-[12px] text-mute">Will send to {agentLabel[ws.agent]}</div>
              <code className="selectable block whitespace-pre-wrap break-words rounded-lg border border-line bg-bg px-2.5 py-2 text-[12px] leading-relaxed">
                /{preview.id}
                {args ? ` ${args}` : ""}
              </code>
              {!args && preview.argumentHint && <p className="mt-1 text-[11.5px] text-mute">Optional input: {preview.argumentHint}. Type it in the box below first to include it.</p>}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="primary" disabled={starting} onClick={() => void run(preview)}>
                <Zap className="size-3.5" /> Run in this workspace
              </Button>
              <Button variant="ghost" onClick={() => setPreview(null)}>
                Cancel
              </Button>
            </div>
          </Popover>
        </>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12px] text-mute">Pinned</span>
        {pinned.map((s) => (
          <button
            key={s.id}
            title={`${s.description}

Click to preview what it will do before it runs.`}
            onClick={() => setPreview(preview?.id === s.id ? null : s)}
            aria-expanded={preview?.id === s.id}
            className={cn(
              "flex h-7 items-center rounded-full px-2.5 text-[12px] font-medium transition-colors",
              preview?.id === s.id ? "bg-accent text-accent-fg" : "bg-hover text-fg hover:bg-line",
            )}
          >
            {s.name}
          </button>
        ))}
        <button
          onClick={() => useApp.getState().openPlugins()}
          title="Add or manage skill shortcuts"
          aria-label="Add or manage skill shortcuts"
          className="grid size-6 place-items-center rounded-md text-mute hover:bg-hover hover:text-fg"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

