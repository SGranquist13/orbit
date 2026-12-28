// The palette's Agent Toolbox actions. Run actions act on the run in the open workspace, or the one shown.
import { Command } from "cmdk";
import { Wrench } from "lucide-react";
import { toolboxApi } from "../../lib/ipc";
import { isWorking, runTitle } from "../../lib/toolbox/view";
import { useApp } from "../../stores/app";
import { sortedRuns, useToolbox } from "../../stores/toolbox";

export function ToolboxCommands({ className, item, run }: { className: string; item: string; run: (fn: () => void) => () => void }) {
  const workspace = useApp((s) => s.workspaces.find((w) => w.id === s.selectedId));
  const view = useApp((s) => s.view);
  const runs = useToolbox((s) => s.runs);
  const shown = useToolbox((s) => s.selectedRun);
  const current = view === "toolbox" ? (shown ? runs[shown] : undefined) : sortedRuns(runs).find((r) => r.workspaceId === workspace?.id);
  const entry = (title: string, fn: () => void, about = "") => (
    <Command.Item key={title} className={item} value={`Agent Toolbox: ${title} ${about}`} onSelect={run(fn)}>
      <Wrench className="size-3.5" />
      <span className="shrink-0">{title}</span>
      {about && <span className="min-w-0 flex-1 truncate text-[11.5px] text-mute">{about}</span>}
    </Command.Item>
  );
  // A run action opens the run too, so its result (or why it failed) is in view.
  const act = (label: string, work: (id: string) => Promise<unknown>) => () => {
    const { id } = current!;
    useToolbox.getState().openRun(id);
    // An edited, unsaved plan is not implemented behind the user's back: they see it first.
    if (label === "implement" && useToolbox.getState().planEdits[id]) return;
    void useToolbox.getState().act(id, label, () => work(id));
  };
  const about = current ? runTitle(current) : "";
  return (
    <Command.Group heading="Agent Toolbox" className={className}>
      {entry("New toolbox run", () => useToolbox.getState().openStart(workspace ? { repoId: workspace.repoId } : undefined))}
      {entry("Toolbox library", () => useToolbox.getState().openLibrary())}
      {entry("New toolbox", () => useToolbox.getState().openLibrary("new"))}
      {entry("Import toolbox", () => useToolbox.getState().openLibrary("import"))}
      {current && entry("Open toolbox run", () => useToolbox.getState().openRun(current.id), about)}
      {current?.state === "awaitingApproval" && entry("Implement toolbox plan", act("implement", toolboxApi.implement), about)}
      {current && isWorking(current.state) && entry("Stop toolbox run", act("stop", toolboxApi.stop), about)}
      {current?.canResume && entry("Resume toolbox run", act("resume", toolboxApi.resume), about)}
    </Command.Group>
  );
}
