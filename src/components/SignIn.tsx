// The way back when an agent is signed out: its own login in a terminal, then try again.
// Orbit never asks for or sees a password or key.
import { useState } from "react";
import { api } from "../lib/ipc";
import { errorDetail } from "../lib/actionErrors";
import { agentTitle, type AgentName } from "../lib/signin";
import { Button, Notice } from "./ui";

export function SignInNotice({ agent, message, onRetry, onAnyway }: {
  agent: AgentName;
  /** Said above the buttons where nothing else says what is wrong. */
  message?: string;
  /** Retries what failed. Without it there is nothing to retry from here. */
  onRetry?: () => void | Promise<unknown>;
  /** Starts without the signed-out check, for when Orbit has it wrong. Only where a start was refused. */
  onAnyway?: () => void | Promise<unknown>;
}) {
  const [started, setStarted] = useState<{ opened: boolean; command: string } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const signIn = async () => {
    setError("");
    try {
      setStarted(await api.agentSignIn(agent));
    } catch (e) {
      setError(errorDetail(e));
    }
  };
  const anyway = async () => {
    setError("");
    try {
      await onAnyway!();
    } catch (e) {
      setError(errorDetail(e));
    }
  };
  const retry = async () => {
    setError("");
    try {
      await api.agentSignInRetry(agent);
      setStarted(null);
      await onRetry!();
    } catch (e) {
      setError(errorDetail(e));
    }
  };
  const copy = (command: string) => void navigator.clipboard.writeText(command).then(() => setCopied(true), () => setError("Couldn't copy. Select the command and copy it yourself."));
  return (
    <Notice data-sign-in={agent} title={message ?? `You're signed out of ${agentTitle[agent]}`}
      actions={<>
        <Button variant="primary" type="button" onClick={() => void signIn()}>Sign in to {agentTitle[agent]}</Button>
        {onRetry && <Button className="bg-hover text-fg hover:bg-line" type="button" onClick={() => void retry()}>Try again</Button>}
        {onAnyway && <Button type="button" onClick={() => void anyway()}>Run anyway</Button>}
      </>}>
      {started?.opened && <p role="status">Finish signing in in the terminal window that opened{onRetry ? ", then try again." : ", then send your message again."}</p>}
      {started && !started.opened && (
        <div role="status" className="flex flex-wrap items-center gap-2">
          <span>Run this in a terminal:</span>
          <code className="selectable font-mono text-fg">{started.command}</code>
          <Button type="button" onClick={() => copy(started.command)}>{copied ? "Copied" : "Copy"}</Button>
        </div>
      )}
      {error && <p role="alert" className="selectable text-bad">{error}</p>}
    </Notice>
  );
}
