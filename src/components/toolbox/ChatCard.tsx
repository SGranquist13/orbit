// What a run's workspace chat shows about its run: a card above the prompt box, and the result in the transcript.
import { Square } from "lucide-react";
import { toolboxApi, type ToolboxRun } from "../../lib/ipc";
import { atWork, needsUser } from "../../lib/toolbox/view";
import { sortedRuns, useToolbox } from "../../stores/toolbox";
import { Button, cn } from "../ui";
import { RunCard, hasCard } from "./RunActions";
import { ActionButton, StateText, quiet } from "./shared";

/** The newest run that used this workspace. */
export const useWorkspaceRun = (workspaceId: string): ToolboxRun | undefined =>
  useToolbox((s) => sortedRuns(s.runs).find((r) => r.workspaceId === workspaceId));

export function RunBar({ wsId }: { wsId: string }) {
  const run = useWorkspaceRun(wsId);
  const busy = useToolbox((s) => (run ? s.busy[run.id] : undefined));
  const error = useToolbox((s) => (run ? s.errors[run.id] : undefined));
  if (!run || run.state === "complete") return null;
  const working = atWork(run);
  return (
    <div aria-label="Toolbox run" data-run-bar={run.state} className="rounded-2xl bg-panel px-4 py-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[14px] font-medium">Agent Toolbox</span>
        <StateText state={run.state} shipping={run.shipping} />
        <span className={cn("min-w-0 flex-1 truncate", needsUser(run.state) && !working ? "text-dim" : "text-mute")}>
          {run.shipping ? "A message here takes the run over and stops it." : working ? `Pass ${run.iteration || 1} of ${run.maxIterations}. A message here takes the run over and stops it.` : run.state === "awaitingApproval" ? "Nothing changes until you approve the plan." : ""}
        </span>
        {error && <span role="alert" className="w-full text-bad [overflow-wrap:anywhere]">{error}</span>}
        {working && (
          <ActionButton className="text-bad" busy={busy === "stop"} busyLabel="Stopping…" onClick={() => void useToolbox.getState().act(run.id, "stop", () => toolboxApi.stop(run.id))}>
            <Square className="size-3 fill-current" />Stop run
          </ActionButton>
        )}
        <Button className={quiet} onClick={() => useToolbox.getState().openRun(run.id)}>{run.state === "awaitingApproval" ? "Review plan" : "Open run"}</Button>
      </div>
    </div>
  );
}

export function ChatResult({ wsId }: { wsId: string }) {
  const run = useWorkspaceRun(wsId);
  return run && hasCard(run) ? <RunCard run={run} detail /> : null;
}
