// The composer's `/toolbox` commands: parsing, and picking the toolbox or run they mean. Pure.
import type { Toolbox, ToolboxRun } from "../ipc";
import { atWork, runTitle } from "./view";

export const TOOLBOX_USAGE = "Use /toolbox plan [--profile=<name>] <task>, /toolbox implement [--run=<id>] or /toolbox stop.";

export type ToolboxCommand =
  | { kind: "plan"; profile: string | null; task: string }
  | { kind: "implement"; run: string | null }
  | { kind: "stop"; run: string | null }
  | { kind: "error"; message: string };

export function isToolboxCommand(text: string) {
  return /^\s*\/toolbox(\s|$)/i.test(text);
}

const error = (message: string): ToolboxCommand => ({ kind: "error", message });

export function parseToolbox(text: string): ToolboxCommand | null {
  if (!isToolboxCommand(text)) return null;
  const body = text.trim().replace(/^\/toolbox/i, "").trimStart();
  const sub = /^\S*/.exec(body)![0].toLowerCase();
  let rest = body.slice(sub.length).trim();
  if (sub === "plan") {
    let profile: string | null = null;
    // Only flags in front of the task count, so a task may mention `--anything`.
    while (rest.startsWith("--")) {
      const flag = /^--profile=(?:"([^"]*)"|'([^']*)'|(\S*))(?=\s|$)/.exec(rest);
      if (!flag) return error(`Unknown option "${rest.split(/\s/)[0]}". ${TOOLBOX_USAGE}`);
      profile = (flag[1] ?? flag[2] ?? flag[3]).trim();
      if (!profile) return error("Name a toolbox after --profile=, for example --profile=Rust.");
      rest = rest.slice(flag[0].length).trim();
    }
    if (!rest) return error("Describe the task: /toolbox plan <task>");
    return { kind: "plan", profile, task: rest };
  }
  if (sub === "implement" || sub === "stop") {
    if (!rest) return { kind: sub, run: null };
    const flag = /^--run=(\S+)$/.exec(rest);
    if (!flag) return error(`/toolbox ${sub} takes only --run=<id>. ${TOOLBOX_USAGE}`);
    return { kind: sub, run: flag[1] };
  }
  return error(sub ? `Unknown command "/toolbox ${sub}". ${TOOLBOX_USAGE}` : TOOLBOX_USAGE);
}

/** The toolbox `name` means: its id, its exact name, or the one name that contains it. */
export function findProfile(name: string, toolboxes: Pick<Toolbox, "id" | "name">[]): { id: string } | { error: string } {
  const want = name.toLowerCase();
  const exact = toolboxes.filter((t) => t.id.toLowerCase() === want || t.name.toLowerCase() === want);
  const found = exact.length ? exact : toolboxes.filter((t) => t.name.toLowerCase().includes(want));
  if (found.length === 1) return { id: found[0].id };
  if (!found.length) return { error: `No toolbox is called "${name}". You have: ${toolboxes.map((t) => t.name).join(", ")}.` };
  if (exact.length) return { error: `${exact.length} toolboxes are called "${name}". Rename one, or choose it in Agent Toolbox.` };
  return { error: `"${name}" matches several toolboxes: ${found.map((t) => t.name).join(", ")}. Type the whole name.` };
}

export const shortId = (id: string) => id.slice(0, 8);

const list = (runs: ToolboxRun[]) => runs.slice(0, 6).map((r) => `${shortId(r.id)} (${runTitle(r, 40)})`).join(", ");

/** The run `/toolbox implement` or `/toolbox stop` means, from the chat it was typed in. */
export function findRun(
  kind: "implement" | "stop",
  runs: ToolboxRun[],
  at: { repoId: string; workspaceId: string; run: string | null },
): { run: ToolboxRun } | { error: string } {
  const here = runs.filter((r) => r.repoId === at.repoId);
  const fits = (r: ToolboxRun) => (kind === "implement" ? r.state === "awaitingApproval" : atWork(r));
  if (at.run) {
    const want = at.run.toLowerCase();
    const found = here.filter((r) => r.id.toLowerCase().startsWith(want));
    if (!found.length) return { error: `No run in this project starts with "${at.run}".` };
    if (found.length > 1) return { error: `"${at.run}" matches several runs: ${list(found)}. Type more of the id.` };
    if (!fits(found[0])) return { error: kind === "implement" ? "That run has no plan waiting for approval." : "That run is not working, so there is nothing to stop." };
    return { run: found[0] };
  }
  const own = here.find((r) => r.workspaceId === at.workspaceId && fits(r));
  if (own) return { run: own };
  const found = here.filter(fits);
  if (found.length === 1) return { run: found[0] };
  if (!found.length) {
    return { error: kind === "implement" ? "No plan is waiting for approval in this project. Start one with /toolbox plan <task>." : "No toolbox run is working in this project." };
  }
  return { error: `Several runs ${kind === "implement" ? "are waiting" : "are working"}: ${list(found)}. Add --run=<id>.` };
}

/** A /toolbox command in New chat takes only its text: what else was chosen there, and why it was refused. */
export function droppedByToolbox(chosen: { image: boolean; remote: boolean; attempts: number; after: boolean; goal: boolean; orchestrate: boolean }) {
  const names = [
    chosen.image && "the pasted image",
    chosen.remote && "the remote target",
    chosen.attempts > 1 && "several attempts",
    chosen.after && "\"start after\"",
    chosen.goal && "goal mode",
    chosen.orchestrate && "orchestration",
  ].filter(Boolean);
  return names.length ? `A /toolbox command cannot use ${names.join(", ")}. Remove ${names.length > 1 ? "them" : "it"} first, or send an ordinary message.` : null;
}
