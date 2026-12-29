import { useMemo, useState } from "react";
import { Terminal } from "lucide-react";
import type { Approval } from "../lib/ipc";
import { approvalText, readable } from "../lib/chatText";
import { useRemote } from "../lib/useRemote";
import { useApp } from "../stores/app";
import { Button, Notice, cn } from "./ui";

const field = "h-8 w-full rounded-lg border border-line bg-bg px-2.5 text-[13px] text-fg placeholder:text-mute focus:border-line-strong focus:outline-none";

/** What an agent is waiting to do, asked as a plain question. Used in the inbox and above the composer. */
export function ApprovalCard({ approval, className }: { approval: Approval; className?: string }) {
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"ask" | "deny" | "always">("ask");
  const [pattern, setPattern] = useState(approval.detail.suggestedPattern ?? "");
  const [busy, setBusy] = useState(false);
  const remote = useRemote(approval.workspaceId, approval.rule === "gitForce");
  const text = approvalText(approval, !!remote?.startsWith("github.com/"));
  const [shown, setShown] = useState(false);
  const showCommand = shown || text.showCommand;
  const decide = async (decision: "allow" | "deny" | "always") => {
    setBusy(true);
    await useApp.getState().decideApproval(approval.id, decision, decision === "deny" ? note.trim() || undefined : undefined,
      decision === "always" ? pattern.trim() || undefined : undefined);
    setBusy(false);
  };
  const isCommand = approval.kind === "command";
  const noun = isCommand ? "command" : approval.kind === "write" ? "files" : "tool";
  const quiet = "bg-hover text-fg hover:bg-line";
  return (
    <Notice data-approval={approval.id} className={className} title={text.title}
      actions={step === "ask" ? <>
        <Button variant="primary" disabled={busy} onClick={() => void decide("allow")}>Allow</Button>
        <Button className={quiet} disabled={busy} onClick={() => setStep("deny")}>Don't allow</Button>
        {/* No suggestion means no single rule would stop this being asked again. */}
        {approval.detail.suggestedPattern && <Button disabled={busy} onClick={() => setStep("always")}>Always allow</Button>}
        {!text.showCommand && <Button className="ml-auto text-mute" aria-expanded={shown} onClick={() => setShown(!shown)}>
          <Terminal className="size-3.5" />{shown ? "Hide" : "Show"} {noun}
        </Button>}
      </> : <>
        {step === "deny" ? <Button variant="primary" disabled={busy} onClick={() => void decide("deny")}>Don't allow</Button>
          : <Button variant="primary" disabled={busy || !pattern.trim()} onClick={() => void decide("always")}>Always allow</Button>}
        <Button disabled={busy} onClick={() => setStep("ask")}>Back</Button>
      </>}>
      <p>{text.consequence}</p>
      {showCommand && <>
        <pre data-approval-command className="selectable mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-bg px-3 py-2 font-mono text-[12px] text-fg">{readable(approval.summary)}</pre>
        {approval.detail.why && <p className="mt-1 text-[12px]">{approval.detail.why}</p>}
      </>}
      {step === "deny" && <input autoFocus value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !busy) void decide("deny"); }}
        placeholder="Tell the agent why, or what to do instead (optional)" aria-label="Note to the agent" className={cn(field, "mt-2")} />}
      {step === "always" && <label className="mt-2 block text-[12px]">
        {isCommand ? "Commands that match this (regular expression)" : "Files that match this (glob)"}
        <input autoFocus value={pattern} onChange={(e) => setPattern(e.target.value)} aria-label="Always allow pattern" className={cn(field, "mt-1 font-mono text-[12px]")} />
      </label>}
    </Notice>
  );
}

/** A workspace's pending approvals, oldest first, above its composer. */
export function PendingApprovals({ workspaceId }: { workspaceId: string }) {
  const all = useApp((s) => s.approvals);
  const list = useMemo(() => all.filter((a) => a.workspaceId === workspaceId), [all, workspaceId]);
  return <>{list.map((a) => <ApprovalCard key={a.id} approval={a} />)}</>;
}
