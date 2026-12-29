// What the composer and the palette do with the toolbox. Nothing here reaches the agent as a message.
import { toolboxApi, type Workspace } from "../ipc";
import { useApp } from "../../stores/app";
import { sortedRuns, useToolbox } from "../../stores/toolbox";
import { askToTrust } from "../../components/ProjectTrust";
import { errorDetail } from "../actionErrors";
import { signedOutAgent } from "../signin";
import { findProfile, findRun, parseToolbox, shortId } from "./slash";

/** `ok` means the text was dealt with and can leave the box; the message says what happened. */
export interface Handled { ok: boolean; message: string }

/** Plans a task, or shows the start form when something there needs the user first. */
async function plan(repoId: string, task: string, profile: string | null): Promise<Handled> {
  let toolboxId = "";
  if (profile) {
    const list = await toolboxApi.list();
    const project = await toolboxApi.resolve(repoId).catch(() => null);
    const found = findProfile(profile, project?.source === "project" ? [...list, { id: "project", name: project.toolbox.name }] : list);
    if ("error" in found) return { ok: false, message: found.error };
    toolboxId = found.id;
  }
  // False when the user kept what they were already writing there: the command then stays in the chat.
  const form = () => useToolbox.getState().openStart({ repoId, task, toolboxId });
  const kept: Handled = { ok: false, message: "Not planned: New run keeps the task you were writing." };
  const repo = useApp.getState().repos.find((r) => r.id === repoId);
  if (!repo) return { ok: false, message: "This workspace's project is no longer in Orbit." };
  if (!repo.trusted) {
    if (!(await form())) return kept;
    askToTrust(repoId);
    return { ok: true, message: "Trust the project to plan this task." };
  }
  const found = await toolboxApi.resolve(repoId, toolboxId || null);
  if (found.problem || !found.commandsApproved) {
    if (!(await form())) return kept;
    return { ok: true, message: found.problem ?? "Review the project's toolbox to plan this task." };
  }
  let run;
  try {
    run = await toolboxApi.plan(repoId, task, toolboxId || null);
  } catch (e) {
    const refusal = errorDetail(e);
    if (!signedOutAgent(refusal)) throw e;
    // New run has the way back in: sign in, try again or run anyway.
    if (!(await form())) return { ok: false, message: `${refusal} New run keeps the task you were writing. Sign in under Settings > Agents, then send this again.` };
    useToolbox.setState({ planError: refusal });
    return { ok: true, message: `${refusal} Your task is in New run.` };
  }
  useToolbox.setState((s) => ({ runs: s.runs[run.id] ? s.runs : { ...s.runs, [run.id]: run } }));
  useToolbox.getState().openRun(run.id);
  return { ok: true, message: `Planning run ${shortId(run.id)}.` };
}

/** Handles a `/toolbox` message typed in `ws`; null for any other text. */
export async function runToolboxCommand(text: string, ws: Pick<Workspace, "id" | "repoId">): Promise<Handled | null> {
  const command = parseToolbox(text);
  if (!command) return null;
  if (command.kind === "error") return { ok: false, message: command.message };
  try {
    await useToolbox.getState().init();
    if (command.kind === "plan") return await plan(ws.repoId, command.task, command.profile);
    await useToolbox.getState().refresh();
    const failed = useToolbox.getState().loadError;
    if (failed) return { ok: false, message: `Couldn’t load toolbox runs. ${failed}` };
    const found = findRun(command.kind, sortedRuns(useToolbox.getState().runs), { repoId: ws.repoId, workspaceId: ws.id, run: command.run });
    if ("error" in found) return { ok: false, message: found.error };
    const { id } = found.run;
    if (command.kind === "implement" && useToolbox.getState().planEdits[id]) {
      useToolbox.getState().openRun(id);
      return { ok: false, message: "The plan has unsaved edits. Save or discard them, then implement." };
    }
    const ok = await useToolbox.getState().act(id, command.kind, () => (command.kind === "stop" ? toolboxApi.stop(id) : toolboxApi.implement(id)));
    if (!ok) {
      const why = useToolbox.getState().errors[id];
      // The plan has the way back in.
      if (signedOutAgent(why)) useToolbox.getState().openRun(id);
      return { ok: false, message: why ?? "That run is busy." };
    }
    if (command.kind === "implement") useToolbox.getState().openRun(id);
    return { ok: true, message: command.kind === "stop" ? `Stopped run ${shortId(id)}.` : `Implementing run ${shortId(id)}.` };
  } catch (e) {
    return { ok: false, message: errorDetail(e) };
  }
}
