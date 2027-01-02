// Everything a chat needs you for, in one calm column above the message box: an approval, a failure,
// a question, a failing check, or a held task.
import { useState } from "react";
import { Brain, CircleAlert, Clock, MessageCircleQuestion } from "lucide-react";
import { api, type Workspace } from "../lib/ipc";
import { asksQuestion, fixChecksPrompt, hasApproval } from "../lib/attention";
import { failureNotice } from "../lib/chatText";
import { isAuthFailure } from "../lib/signin";
import { actionFailure } from "../lib/actionErrors";
import type { Block } from "../lib/transcript";
import { waitingLabel } from "../lib/forecast";
import { cancelWaiting } from "../lib/waiting";
import { useApp } from "../stores/app";
import { useMemory } from "../stores/memory";
import { confirmTakeover } from "../stores/toolbox";
import { PendingApprovals } from "./ApprovalCard";
import { SignInNotice } from "./SignIn";
import { RunBar } from "./toolbox/ChatCard";
import { Button, Notice } from "./ui";

const quiet = "bg-hover text-fg hover:bg-line";

/** The failure the chat is stopped on, if the latest turn ended in one and nothing was said since. */
export function latestFailure(blocks: Block[]): { key: string; error: string } | null {
  const last = blocks.findLast((b) => b.kind === "user" || b.kind === "turnEnd" || b.kind === "error");
  if (last?.kind === "turnEnd") return last.error ? { key: last.key, error: last.error } : null;
  return last?.kind === "error" ? { key: last.key, error: last.message } : null;
}

function Failure({ ws, error }: { ws: Workspace; error: string }) {
  const [details, setDetails] = useState(false);
  const [sending, setSending] = useState(false);
  const { title, line } = failureNotice(error);
  const keepGoing = async () => {
    setSending(true);
    try {
      if (await confirmTakeover(ws.id, false)) await api.sendMessage(ws.id, "Keep going");
    } catch (e) {
      useApp.getState().setError(actionFailure("Couldn’t send the message.", e, "Check the conversation before retrying."));
    } finally {
      setSending(false);
    }
  };
  // A remote target and a local model sign in on their own.
  if (isAuthFailure(error) && !ws.targetId && !ws.model?.startsWith("local:")) return <SignInNotice agent={ws.agent} onRetry={keepGoing} />;
  return (
    <Notice data-failure role="alert" title={title} icon={<CircleAlert className="size-[18px] text-bad" />}
      actions={<>
        <Button variant="primary" disabled={sending} onClick={() => void keepGoing()}>Keep going</Button>
        <Button className={quiet} aria-expanded={details} onClick={() => setDetails(!details)}>Details</Button>
      </>}>
      <p className="selectable line-clamp-3">{line}</p>
      {details && <pre className="selectable mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-bg px-3 py-2 font-mono text-[12px] text-dim">{error}</pre>}
    </Notice>
  );
}

function FailingChecks({ ws }: { ws: Workspace }) {
  const failed = useApp((s) => s.prs[ws.id]?.checks.failed ?? 0);
  if (!failed && !ws.checksFailed) return null;
  const fix = () => {
    const field = document.querySelector<HTMLTextAreaElement>("[data-composer-input]");
    if (!field) return;
    const prompt = ws.checksFailed ? fixChecksPrompt(ws) : "Investigate the failing PR checks and fix them.";
    window.dispatchEvent(new CustomEvent("orbit-set-draft", { detail: { workspaceId: ws.id, text: field.value ? `${field.value}\n\n${prompt}` : prompt } }));
    field.focus();
  };
  return (
    <Notice data-checks-notice icon={<CircleAlert className="size-[18px] text-bad" />}
      title={ws.checksFailed ? "Your checks fail" : failed === 1 ? "One check fails on the pull request" : `${failed} checks fail on the pull request`}
      actions={<>
        <Button variant="primary" onClick={fix}>Fix checks</Button>
        <Button className={quiet} onClick={() => {
          const s = useApp.getState();
          s.setShipOpen(true);
          // The Ship panel sits beside the full chat.
          if (s.view !== "workspace") s.select(ws.id);
        }}>Show details</Button>
      </>}>
      {ws.checksFailed && ws.checksCommand && <code className="font-mono text-[12px]">{ws.checksCommand}</code>}
    </Notice>
  );
}

export function ChatNotices({ ws, blocks, running }: { ws: Workspace; blocks: Block[]; running: boolean }) {
  const summary = useApp((s) => s.summaries[ws.id]);
  const pendingApproval = useApp((s) => hasApproval(s.approvals, ws.id));
  const target = useApp((s) => s.workspaces.find((w) => w.id === ws.afterWorkspaceId));
  const proposals = useMemory((s) => s.proposals);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const pending = proposals.filter((p) => p.workspaceId === ws.id);
  const waiting = waitingLabel(ws, () => target?.name);
  const failure = running ? null : latestFailure(blocks);
  const question = !running && !failure && !(summary && ws.dismissedSeq >= summary.lastSeq) && asksQuestion(summary?.lastAssistantText ?? null);
  const finished = blocks.some((b) => b.kind === "turnEnd");
  return (
    <div data-chat-notices className="mx-auto flex max-h-[45vh] w-full max-w-[760px] shrink-0 flex-col gap-2 overflow-y-auto pb-3 empty:hidden [&>*]:shrink-0">
      <RunBar wsId={ws.id} />
      {waiting && (
        <Notice data-testid="waiting-banner" title={waiting} icon={<Clock className="size-[18px] text-mute" />}
          actions={<Button className={quiet} onClick={() => void cancelWaiting(ws.id).catch((e) => useApp.getState().setError(String(e)))}>Cancel and edit</Button>}>
          <p className="line-clamp-2" title={ws.queuedPrompt ?? ""}>{ws.queuedPrompt}</p>
        </Notice>
      )}
      <PendingApprovals workspaceId={ws.id} />
      {failure && !pendingApproval && <Failure key={failure.key} ws={ws} error={failure.error} />}
      {question && !pendingApproval && (
        <Notice title="It asked you a question" icon={<MessageCircleQuestion className="size-[18px] text-fg" />}
          actions={<Button variant="primary" onClick={() => document.querySelector<HTMLTextAreaElement>("[data-composer-input]")?.focus()}>Reply</Button>} />
      )}
      {!running && !question && !pendingApproval && finished && <FailingChecks ws={ws} />}
      {pending.some((p) => !dismissed.includes(p.id)) && (
        <div className="flex items-center gap-3 pl-4 pr-2 text-[13px] text-mute">
          <Brain className="size-[18px] shrink-0" />
          <span className="mr-auto">{pending.length} memory {pending.length === 1 ? "suggestion" : "suggestions"}</span>
          <Button onClick={() => { useMemory.getState().selectScope(ws.repoId); useApp.getState().setView("memory"); }}>Review</Button>
          <Button aria-label="Dismiss memory suggestions" onClick={() => setDismissed(pending.map((p) => p.id))}>Dismiss</Button>
        </div>
      )}
    </div>
  );
}
