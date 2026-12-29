// The completion card and its buttons. Which buttons show comes from the run's `actions` and
// `canResume`, never from rules of the UI's own.
import { toolboxApi, type HandoffAction, type ToolboxRun } from "../../lib/ipc";
import { confirmAction } from "../../lib/confirm";
import { openLink } from "../../lib/openExternal";
import { commitMessage, laneName, number, openFindings, severityLabel, severityTone, stateLabel } from "../../lib/toolbox/view";
import { signedOutAgent } from "../../lib/signin";
import { useApp } from "../../stores/app";
import { useToolbox, type Finishing } from "../../stores/toolbox";
import { SignInNotice } from "../SignIn";
import { Button, DiffStat, cn } from "../ui";
import { ActionButton, Problem, input, openChat, quiet } from "./shared";

export function ResumeButton({ run, variant = "primary" }: { run: ToolboxRun; variant?: "primary" | "outline" }) {
  const busy = useToolbox((s) => s.busy[run.id]);
  if (!run.canResume) return null;
  return (
    <ActionButton variant={variant} busy={busy === "resume"} busyLabel="Resuming…" disabled={!!busy}
      title={run.state === "escaped" ? "Gives the run one more allowance of passes, tokens and time" : "Carries on from the stage it stopped in"}
      onClick={() => void useToolbox.getState().act(run.id, "resume", () => toolboxApi.resume(run.id))}>
      Resume
    </ActionButton>
  );
}

const nothing: Finishing = { open: null, commit: "", followUp: "" };

function Actions({ run, openRun }: { run: ToolboxRun; openRun?: React.ReactNode }) {
  const busy = useToolbox((s) => s.busy[run.id]);
  const conventional = useToolbox((s) => s.toolboxes?.find((t) => t.id === run.toolboxId)?.handoff.conventionalCommits ?? true);
  // In the store, so leaving the page or looking at another run loses nothing.
  const { open, commit: message, followUp } = useToolbox((s) => s.finishing[run.id]) ?? nothing;
  const patch = (next: Partial<Finishing>) => useToolbox.setState((s) => ({ finishing: { ...s.finishing, [run.id]: { ...nothing, ...s.finishing[run.id], ...next } } }));
  const setOpen = (open: Finishing["open"]) => patch({ open });
  const has = (action: HandoffAction) => run.actions.includes(action);
  const finish = (action: HandoffAction, text?: string) => useToolbox.getState().act(run.id, action, () => toolboxApi.finish(run.id, action, text));

  const draftPr = async () => {
    if (await confirmAction("Open a draft PR? This pushes the run's branch to the remote.", "Push and open draft PR")) await finish("draftPr");
  };
  const commit = async () => {
    if (await finish("commitLocal", message.trim())) setOpen(null);
  };
  const send = async () => {
    if (!followUp.trim()) return;
    const sent = followUp;
    if (await finish("followUp", sent.trim())) {
      // Anything typed since it was sent is kept.
      if (useToolbox.getState().finishing[run.id]?.followUp === sent) patch({ open: null, followUp: "" });
      if (run.workspaceId) openChat(run.workspaceId);
    }
  };

  if (!run.actions.length && !run.canResume) return openRun ?? null;
  // Resume is the main step for a run that did not finish; a draft PR for one that did.
  const main = run.canResume ? null : has("draftPr") ? "draftPr" : "commitLocal";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <ResumeButton run={run} />
        {has("draftPr") && <ActionButton variant={main === "draftPr" ? "primary" : "outline"} busy={busy === "draftPr"} busyLabel="Starting…" disabled={!!busy} onClick={() => void draftPr()}>Open draft PR</ActionButton>}
        {has("commitLocal") && <Button variant={main === "commitLocal" ? "primary" : "outline"} disabled={!!busy} aria-expanded={open === "commitLocal"}
          onClick={() => patch({ commit: message || commitMessage(run.task, conventional), open: open === "commitLocal" ? null : "commitLocal" })}>Commit on this computer</Button>}
        {has("fixRemaining") && <ActionButton variant="outline" busy={busy === "fixRemaining"} busyLabel="Starting…" disabled={!!busy} title="One more pass over the open findings" onClick={() => void finish("fixRemaining")}>Fix remaining</ActionButton>}
        {has("followUp") && <Button variant="outline" disabled={!!busy} aria-expanded={open === "followUp"} onClick={() => setOpen(open === "followUp" ? null : "followUp")}>Follow up</Button>}
        {openRun}
      </div>
      {open === "commitLocal" && has("commitLocal") && (
        <div className="space-y-2">
          <textarea aria-label="Commit message" autoFocus rows={2} value={message} onChange={(e) => patch({ commit: e.target.value })} className={cn(input, "font-mono text-[12px]")} />
          <div className="flex items-center gap-2">
            <ActionButton variant="primary" busy={busy === "commitLocal"} busyLabel="Committing…" disabled={!message.trim() || !!busy} onClick={() => void commit()}>Commit</ActionButton>
            <Button onClick={() => setOpen(null)}>Cancel</Button>
            <span className="text-[12px] text-mute">Nothing is pushed.</span>
          </div>
        </div>
      )}
      {open === "followUp" && has("followUp") && (
        <div className="space-y-2">
          <textarea aria-label="Follow-up message" autoFocus rows={3} value={followUp} onChange={(e) => patch({ followUp: e.target.value })} placeholder="What should the agent do next?" className={input} />
          <div className="flex items-center gap-2">
            <ActionButton variant="primary" busy={busy === "followUp"} busyLabel="Sending…" disabled={!followUp.trim() || !!busy} onClick={() => void send()}>Send</ActionButton>
            <Button onClick={() => setOpen(null)}>Cancel</Button>
            <span className="text-[12px] text-mute">Goes to the run's chat, which becomes an ordinary chat.</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Which lanes looked at the change, said plainly: a lane with no result never reads as a pass. */
export function laneSummary(run: ToolboxRun) {
  const ran = run.lanes.filter((l) => l.status === "passed" || l.status === "findings");
  const skipped = run.lanes.filter((l) => l.status === "skipped");
  const failed = run.lanes.filter((l) => l.status === "failed");
  const names = (list: ToolboxRun["lanes"]) => list.map((l) => laneName(l.id)).join(", ");
  return [
    ["Reviewed by", ran.length ? names(ran) : "No lane"],
    ...(skipped.length ? [["Skipped", names(skipped)]] : []),
    ...(failed.length ? [["No result", names(failed)]] : []),
  ] as [string, string][];
}

const headline: Partial<Record<ToolboxRun["state"], string>> = {
  handoff: "Ready for you",
  complete: "Done",
  escaped: "The run gave up",
  stopped: "Run stopped",
  failed: "Run failed",
  interrupted: "Run interrupted",
};

export const hasCard = (run: ToolboxRun) => run.state in headline;

const next: Partial<Record<ToolboxRun["state"], string>> = {
  escaped: "Read the findings and the diff, then choose below, or carry on yourself in the run's chat.",
  stopped: "Resume, carry on in the run's chat, or dismiss the run.",
  failed: "Fix what stopped it, then resume.",
  interrupted: "Resume to carry on from the same stage.",
};

// A run that gave up and cannot be resumed was rolled back: there is no diff to read.
const ROLLED_BACK = "This run cannot be resumed. Read its findings, then plan the task again, or carry on in the run's chat.";

/** `detail` lists the findings too, for places without the monitor's own sections. */
export function RunCard({ run, detail }: { run: ToolboxRun; detail?: boolean }) {
  const error = useToolbox((s) => s.errors[run.id]);
  const hasWorkspace = useApp((s) => s.workspaces.some((w) => w.id === run.workspaceId));
  const findings = openFindings(run.findings);
  const count = findings.reduce((n, g) => n + g.items.length, 0);
  const flat = findings.flatMap((g) => g.items);
  const reviewed = run.lanes.length > 0;
  const refused = signedOutAgent(error);
  const signIn = refused ?? run.signIn;
  const resume = (anyway?: boolean) => useToolbox.getState().act(run.id, "resume", () => toolboxApi.resume(run.id, anyway));
  return (
    <section aria-label="Run result" data-run-card={run.state} className="space-y-3 rounded-2xl bg-panel p-4 text-[13px]">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 data-run-state={run.state} className="text-[15px] font-semibold">{run.shipping ? "Opening a draft PR" : headline[run.state] ?? stateLabel[run.state]}</h3>
        <DiffStat additions={run.additions} deletions={run.deletions} />
        {run.files > 0 && <span className="text-[12px] tabular-nums text-mute">{run.files} {run.files === 1 ? "file" : "files"}</span>}
      </div>
      {/* The link below carries the address, so the sentence does not repeat it. */}
      {run.reason && <p className="selectable whitespace-pre-wrap text-dim [overflow-wrap:anywhere]">{run.prUrl ? run.reason.replace(`: ${run.prUrl}`, ".") : run.reason}</p>}
      {run.prUrl && <p><button className="break-all text-left underline underline-offset-2 hover:text-fg" onClick={() => void openLink(run.prUrl!)}>{run.prUrl}</button></p>}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[12px]">
        {run.tests && <><dt className="text-mute">Tests</dt><dd className={run.tests.ok ? "text-ok" : "text-bad"}>{run.tests.ok ? "Last run passed" : "Failing"} <code className="selectable font-mono text-dim [overflow-wrap:anywhere]">{run.tests.command}</code></dd></>}
        {reviewed && laneSummary(run).map(([label, value]) => <div key={label} className="contents"><dt className="text-mute">{label}</dt><dd className={label === "No result" ? "text-bad" : "text-dim"}>{value}</dd></div>)}
        {reviewed && <><dt className="text-mute">Open findings</dt><dd className="text-dim">{count ? findings.map((g) => `${g.items.length} ${severityLabel[g.severity].toLowerCase()}`).join(", ") : "None reported"}</dd></>}
        {run.tokensUsed > 0 && <><dt className="text-mute">Tokens</dt><dd className="tabular-nums text-dim">{number(run.tokensUsed)}</dd></>}
      </dl>
      {detail && flat.length > 0 && (
        <ul className="space-y-1 text-[12px]">
          {flat.slice(0, 5).map((f) => (
            <li key={f.signature} className="[overflow-wrap:anywhere]">
              <span className={cn("font-medium", severityTone[f.severity])}>{severityLabel[f.severity]}</span> {f.title}{" "}
              <code className="selectable font-mono text-[11px] text-mute">{f.file}{f.line == null ? "" : `:${f.line}`}</code>
            </li>
          ))}
          {flat.length > 5 && <li className="text-mute">and {flat.length - 5} more in the run.</li>}
        </ul>
      )}
      {next[run.state] && <p className="text-[12px] text-mute">{run.state === "escaped" && !run.canResume ? ROLLED_BACK : next[run.state]}</p>}
      {!hasWorkspace && run.state !== "complete" && <p className="text-[12px] text-fg">The run's workspace was archived or removed, so it cannot be resumed or finished here.</p>}
      {error && <Problem>{error}</Problem>}
      {signIn && run.canResume && <SignInNotice agent={signIn} onRetry={() => resume()} onAnyway={refused ? () => resume(true) : undefined} />}
      {/* An unfinished run already has this in the bar above the chat. */}
      <Actions run={run} openRun={detail && run.state === "complete" && <Button className={quiet} onClick={() => useToolbox.getState().openRun(run.id)}>Open run</Button>} />
    </section>
  );
}
