// One plain sentence for why a chat is waiting, or what it last said. Shared by the queue and Tasks.
import { formatSnooze, isSnoozed, reasonMeta, type Reason } from "./attention";
import { approvalText } from "./chatText";
import type { Approval, Summary, Workspace } from "./ipc";

/** The last question in a message, without what led up to it. */
export function lastQuestion(text: string): string | null {
  const flat = text.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim();
  const end = flat.lastIndexOf("?");
  if (end < 0) return null;
  const before = flat.slice(0, end);
  const start = Math.max(...[". ", "! ", "? "].map((mark) => before.lastIndexOf(mark) + mark.length * Number(before.includes(mark))), 0);
  const question = flat.slice(start, end + 1).replace(/^[-*>\s]+|\*\*/g, "").trim();
  return question.length > 5 ? question : null;
}

/** One plain sentence for what happened or what is asked. */
export function reasonText(ws: Workspace, summary: Summary | undefined, reason: Reason | null, approval?: Approval, bugs?: number, github = false): string {
  if (approval) return approvalText(approval, github).title;
  const said = (summary?.lastAssistantText ?? "").replace(/\s+/g, " ").trim();
  const then = (start: string, more: string) => more ? `${start} ${more}` : start;
  switch (reason) {
    case "checksFailed": return `${ws.checksCommand ?? "Checks"} failed: ${(ws.checksOutput ?? "").trim().split("\n").pop() ?? ""}`;
    case "needsSync": return `Conflicts with base in ${ws.syncConflicts.join(", ")}.`;
    case "stackRebase": return "A lower pull request merged and the rest of the stack conflicts with the new base.";
    case "comments": return `${ws.commentsNew} unresolved thread${ws.commentsNew === 1 ? "" : "s"} from reviewers.`;
    case "commentsDone": return then("Finished.", ws.commentsNote || "The review comments are answered.");
    case "stale": {
      const days = Math.floor((Date.now() - ws.createdAt) / 86_400_000);
      return `${ws.behind} commit${ws.behind === 1 ? "" : "s"} behind base, open ${days} day${days === 1 ? "" : "s"}.`;
    }
    case "error": return then("Stopped with an error.", (summary?.lastTurnError ?? said).replace(/\s+/g, " "));
    case "question":
    case "goalBlocked": return lastQuestion(summary?.lastAssistantText ?? "") ?? (said || "Asked you a question.");
    case "orchFailed": return "The split stopped with an error.";
    case "toolbox": return "A Toolbox run is waiting for you.";
    case "checks": return "Checks failing on the pull request.";
    case "done": return then("Finished.", said);
    case null: return ws.status === "running" ? "Working." : isSnoozed(ws) ? `Snoozed until ${formatSnooze(ws.snoozedUntil)}.` : said || "Idle.";
    default: return then(`${reasonMeta(reason, bugs).label}.`, said);
  }
}
