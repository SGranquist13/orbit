// Plain words for what a chat is doing and what it needs. Pure, so each sentence is tested.
import type { Approval } from "./ipc";
import { isAuthFailure } from "./signin";
import { toolSummary, type Block, type ToolCallView } from "./transcript";

/** What one unfinished tool call is doing. */
export function doing(call: Pick<ToolCallView, "name" | "input">): string {
  const what = toolSummary(call.name, call.input);
  const on = (verb: string, fallback: string) => (what ? `${verb} ${what}` : fallback);
  switch (call.name) {
    case "Bash":
    case "PowerShell": {
      const command = String((call.input as { command?: unknown } | null)?.command ?? "");
      if (/\b(test|tests|pytest|vitest|jest)\b/i.test(command)) return "Running the tests";
      if (/\b(build|tsc|compile)\b/i.test(command)) return "Building";
      return "Running a command";
    }
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return on("Editing", "Editing files");
    case "Write":
      return on("Writing", "Writing a file");
    case "Read":
    case "ViewImage":
      return on("Reading", "Reading a file");
    case "Grep":
    case "Glob":
      return "Searching the code";
    case "WebSearch":
      return "Searching the web";
    case "WebFetch":
      return "Reading a web page";
    case "Task":
    case "Agent":
      return on("Waiting on a helper:", "Waiting on a helper");
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
    case "TaskList":
    case "TaskGet":
      return "Updating its plan";
    default:
      return `Using ${call.name}`;
  }
}

export function activity(blocks: Block[], replying: boolean): string {
  if (replying) return "Writing a reply";
  const last = blocks.at(-1);
  const call = last?.kind === "tools" ? last.calls.findLast((c) => c.output === undefined) : undefined;
  return call ? doing(call) : "Thinking";
}

/** The first line of a failure that says anything; it is never reworded. */
export const firstLine = (text: string) => text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

export function failureNotice(error: string): { kind: "auth" | "limit" | "exit" | "other"; title: string; line: string } {
  const line = firstLine(error);
  if (isAuthFailure(error)) return { kind: "auth", title: "You're signed out", line };
  if (/hit your (usage )?limit|usage limit|rate.?limit|\b429\b/i.test(error)) return { kind: "limit", title: "It stopped at a usage limit", line };
  if (/^(The )?agent exited\b/i.test(line)) return { kind: "exit", title: "The agent stopped unexpectedly", line };
  return { kind: "other", title: "It stopped with an error", line };
}

export interface ApprovalText {
  title: string;
  consequence: string;
  /** The exact command or path is on screen from the start, not one click away. */
  showCommand: boolean;
}

// Only words git takes literally: no quoting, chaining, substitution or redirection.
const PLAIN_WORD = String.raw`[\w./~^@{}=:+-]+`;
const FLAG = String.raw`(?:-f|-u|--force|--force-with-lease(?:=${PLAIN_WORD})?|--set-upstream)`;
/** `git push`, forced, to at most one remote and one branch: nothing else can hide in it. */
const SIMPLE_FORCE_PUSH = new RegExp(`^git push(?: ${FLAG})*(?: (?![-+])[\\w./-]+)?(?: ${FLAG})*(?: (?![-:])\\+?[\\w./-]+)?(?: ${FLAG})*$`);
const SIMPLE_PUBLISH = /^(?:(?:npm|pnpm|yarn|bun|cargo) publish)(?: --?[\w-]+(?:[= ][\w.-]+)?)*$/;

/** The command as the user reads it: padding that would push the rest out of sight is counted, not drawn. */
export const readable = (command: string) =>
  command.replace(/[^\S\n]{9,}/g, (run) => ` [${run.length} spaces] `).replace(/(?:[^\S\n]*\n){4,}/g, (run) => `\n[${run.split("\n").length - 1} line breaks]\n`);

/** `github`: the workspace's `origin` is on GitHub, so its name may be said. */
export function approvalText(a: Pick<Approval, "kind" | "rule" | "summary" | "detail">, github = false): ApprovalText {
  const command = a.summary.trim();
  const outside = a.rule === "outsideWorktree";
  if (a.kind === "write") {
    return outside
      ? { title: "Can I change files outside the project folder?", consequence: "These are outside this chat's copy of your code, so Ship and Undo don't cover them.", showCommand: true }
      : { title: "Can I change this file?", consequence: "One of your approval rules asks first.", showCommand: true };
  }
  if (a.kind === "tool") return { title: `Can I use ${a.summary}?`, consequence: "One of your approval rules asks first.", showCommand: true };
  if (a.rule === "gitForce") {
    if (SIMPLE_FORCE_PUSH.test(command)) {
      // A push that names another remote than origin may not be GitHub at all.
      const words = command.split(" ").slice(2).filter((w) => !w.startsWith("-"));
      const where = github && (!words[0] || words[0] === "origin") ? "GitHub" : "the server";
      return { title: `Can I overwrite a branch on ${where}?`, consequence: "This is a force push. Anything on that branch that isn't in this copy can be lost.", showCommand: false };
    }
    return { title: "Can I run a command that can throw work away?", consequence: "It forces git to overwrite a branch or reset it. Read all of it first.", showCommand: true };
  }
  if (a.rule === "network") return { title: "Can I use the internet?", consequence: "It can download things, or send data from this PC.", showCommand: true };
  if (outside) return { title: "Can I change something outside the project folder?", consequence: "This reaches past this chat's copy of your code, so Ship and Undo don't cover it.", showCommand: true };
  if (/publish/.test(a.rule) && /\bpublish\b/.test(command)) {
    return { title: "Can I publish a package?", consequence: "Others can download it once it is out, and it often can't be taken back.", showCommand: !SIMPLE_PUBLISH.test(command) };
  }
  if (/^(rm|rmdir|del|erase|rd|remove-item)\b/i.test(command)) return { title: "Can I delete files?", consequence: "Deleted this way, they don't go to the Recycle Bin.", showCommand: true };
  return { title: "Can I run this command?", consequence: "One of your approval rules asks first.", showCommand: true };
}
