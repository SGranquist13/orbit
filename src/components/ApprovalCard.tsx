import { useMemo, useState } from "react";
import type { Approval } from "../lib/ipc";
import { useApp } from "../stores/app";
import { Button, cn } from "./ui";

/** What an agent is waiting to do, with Allow / Deny / Always allow. Used in the inbox and above the composer. */
export function ApprovalCard({ approval, className }: { approval: Approval; className?: string }) {
  const [note, setNote] = useState("");
  const [always, setAlways] = useState(false);
  const [pattern, setPattern] = useState(approval.detail.suggestedPattern ?? "");
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "allow" | "deny" | "always") => {
    setBusy(true);
    await useApp.getState().decideApproval(approval.id, decision, note.trim() || undefined, decision === "always" ? pattern.trim() || undefined : undefined);
    setBusy(false);
  };
  const isCommand = approval.kind === "command";
  return (
    <div data-approval={approval.id} className={cn("space-y-2.5 rounded-[5px] border-[1.5px] border-warn/60 bg-panel p-3", className)}>
      <div className="flex items-center gap-2 text-[11.5px] font-medium">
        <span className="text-warn">Needs approval</span>
        <span className="truncate text-mute">{approval.rule}</span>
      </div>
      <pre className="selectable max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-[3px] border border-line bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg">{approval.summary}</pre>
      {approval.detail.why && <p className="text-[11.5px] text-mute">{approval.detail.why}</p>}
      {always && (
        <label className="block space-y-1 text-[11.5px] text-mute">
          {isCommand ? "Allow commands matching (regex)" : "Allow writes to (glob)"}
          <input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            aria-label="Always allow pattern"
            className="block h-8 w-full rounded-[4px] border-[1.5px] border-line bg-bg px-2.5 font-mono text-[12px] text-fg focus:border-line-strong focus:outline-none"
          />
        </label>
      )}
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Optional note for the agent if you deny…"
        aria-label="Note to the agent"
        className="h-8 w-full rounded-[4px] border-[1.5px] border-line bg-bg px-2.5 text-[12.5px] placeholder:text-mute focus:border-line-strong focus:outline-none"
      />
      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void decide("allow")}>Allow</Button>
        <Button variant="outline" disabled={busy} onClick={() => void decide("deny")}>Deny</Button>
        {always ? (
          <Button variant="ghost" disabled={busy || !pattern.trim()} onClick={() => void decide("always")}>Always allow this</Button>
        ) : approval.detail.suggestedPattern && (
          // No suggestion means no single rule would stop this being asked again.
          <Button variant="ghost" disabled={busy} onClick={() => setAlways(true)}>Always allow…</Button>
        )}
      </div>
    </div>
  );
}

/** The oldest pending approval of a workspace, as a pinned card above its composer. */
export function PendingApprovals({ workspaceId }: { workspaceId: string }) {
  const all = useApp((s) => s.approvals);
  const list = useMemo(() => all.filter((a) => a.workspaceId === workspaceId), [all, workspaceId]);
  if (!list.length) return null;
  return (
    <div className="space-y-2 border-t-[1.5px] border-line px-6 pt-3">
      {list.map((a) => (
        <ApprovalCard key={a.id} approval={a} />
      ))}
    </div>
  );
}
