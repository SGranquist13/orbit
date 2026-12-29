// Start a run: the project, the task and the toolbox, with what it could cost before anything starts.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, toolboxApi, type ToolboxResolution } from "../../lib/ipc";
import { errorDetail } from "../../lib/actionErrors";
import { copyOf } from "../../lib/toolbox/draft";
import { basis, estimate, limitNote, range } from "../../lib/toolbox/estimate";
import { optionsOf, toOptions, withOptions } from "../../lib/toolbox/options";
import { sourceLabel, worstCase } from "../../lib/toolbox/view";
import { agentTitle, signedOutAgent, toolboxAgents, type AgentName } from "../../lib/signin";
import { UNTRUSTED_NOTE } from "../../lib/trust";
import { useApp } from "../../stores/app";
import { useToolbox } from "../../stores/toolbox";
import { askToTrust } from "../ProjectTrust";
import { pickRepo } from "../Sidebar";
import { SignInNotice } from "../SignIn";
import { Button, Skeleton, cn } from "../ui";
import { ApproveDialog } from "./ApproveDialog";
import { RunOptions } from "./RunOptions";
import { ActionButton, Field, Problem, input, quiet, useAction } from "./shared";

/** The engine's limit on the task text, in bytes. */
const TASK_BYTES = 20_000;

export function StartForm() {
  const repos = useApp((s) => s.repos);
  const current = useApp((s) => s.workspaces.find((w) => w.id === s.selectedId)?.repoId);
  const toolboxes = useToolbox((s) => s.toolboxes);
  const form = useToolbox((s) => s.form);
  const repo = repos.find((r) => r.id === form.repoId) ?? repos.find((r) => r.id === current) ?? repos[0];
  const toolboxId = form.toolboxId;
  const [found, setFound] = useState<ToolboxResolution | null>(null);
  const [resolveError, setResolveError] = useState("");
  const [hasProjectFile, setHasProjectFile] = useState(false);
  const [approving, setApproving] = useState(false);
  const planning = useToolbox((s) => s.planning);
  const planError = useToolbox((s) => s.planError);
  const runs = useToolbox((s) => s.runs);
  const approve = useAction();
  const saving = useAction();
  const request = useRef(0);
  const set = (patch: Partial<typeof form>) => useToolbox.setState((s) => ({ form: { ...s.form, ...patch } }));

  const resolve = useCallback(async () => {
    const mine = ++request.current;
    setFound(null);
    setResolveError("");
    if (!repo?.trusted) return;
    try {
      const next = await toolboxApi.resolve(repo.id, toolboxId || null);
      if (mine !== request.current) return;
      setFound(next);
      if (!toolboxId) setHasProjectFile(next.source === "project");
    } catch (e) {
      if (mine === request.current) setResolveError(errorDetail(e));
    }
  }, [repo?.id, repo?.trusted, toolboxId]);
  useEffect(() => void resolve(), [resolve]);
  useEffect(() => setApproving(false), [repo?.id, toolboxId]);
  useEffect(() => void useToolbox.getState().loadToolboxes(), []);
  // Said before Plan is pressed; the backend is what refuses.
  const [signedOut, setSignedOut] = useState<AgentName | null>(null);
  const [checked, setChecked] = useState(0);
  const agents = found && !found.problem ? toolboxAgents(found.toolbox).join() : "";
  useEffect(() => {
    let stale = false;
    setSignedOut(null);
    for (const agent of agents ? (agents.split(",") as AgentName[]) : []) {
      void api.agentSignInState(agent).then((state) => { if (!stale && state === "signedOut") setSignedOut(agent); }, () => {});
    }
    return () => { stale = true; };
  }, [agents, checked, planError]);
  const signIn = signedOutAgent(planError) ?? signedOut;
  // A refusal comes from the button at the bottom of a long form, so bring the way out into view.
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => { if (signedOutAgent(planError)) notice.current?.scrollIntoView({ block: "nearest" }); }, [planError]);

  if (!repos.length) {
    return (
      <div className="m-auto max-w-sm space-y-3 p-6 text-center">
        <p className="text-[13px] font-medium">No projects yet</p>
        <p className="text-[13px] text-mute">A run works on one of your repositories.</p>
        <Button variant="primary" onClick={() => void pickRepo()}>Add repository</Button>
      </div>
    );
  }

  const task = form.task.trim();
  const tooLong = new TextEncoder().encode(task).length > TASK_BYTES;
  const approval = !!found && !found.commandsApproved && !found.problem;
  const usable = found && !found.problem ? found.toolbox : null;
  const draft = usable && (form.options ?? optionsOf(usable));
  const chosen = draft && toOptions(draft);
  const effective = usable && chosen && !chosen.problems.length ? withOptions(usable, chosen.options) : null;
  const worst = effective && worstCase(effective);
  const usual = effective && estimate(effective, repo!.id, Object.values(runs));
  const changed = !!usable && !!effective && JSON.stringify(effective) !== JSON.stringify(withOptions(usable, toOptions(optionsOf(usable)).options));
  const canPlan = !!repo?.trusted && !!effective && !!found?.commandsApproved && !!task && !tooLong;

  const start = (anyway?: boolean) => {
    if (!canPlan) return;
    // The project's file may have changed since it was read.
    void useToolbox.getState().startPlan(repo!.id, task, toolboxId || null, changed ? chosen!.options : null, anyway).catch(() => void resolve());
  };

  const signedIn = () => {
    setChecked((n) => n + 1);
    if (planError) {
      useToolbox.setState({ planError: "" });
      start();
    }
  };

  // Keeps these choices for later runs, as a toolbox of the user's own.
  const keep = () => void saving.run("save", async () => {
    const saved = await toolboxApi.save(copyOf(effective!, `${usable!.name} (${repo!.name})`));
    await useToolbox.getState().loadToolboxes();
    set({ toolboxId: saved.id, options: null });
  });

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <form aria-label="Start a run" className="mx-auto max-w-[640px] space-y-3 px-4 pt-4" onSubmit={(e) => { e.preventDefault(); start(); }}>
        <div>
          <h2 className="text-[15px] font-semibold">New run</h2>
          <p className="text-[13px] text-mute">Orbit plans first and waits for your approval. Then it writes, tests and reviews in a workspace of its own.</p>
        </div>
        {signIn && (
          <div ref={notice}>
            <SignInNotice key={signIn} agent={signIn} message={signedOutAgent(planError) ? planError : `${agentTitle[signIn]} is signed out.`} onRetry={signedIn}
              onAnyway={signedOutAgent(planError) ? () => { useToolbox.setState({ planError: "" }); start(true); } : undefined} />
          </div>
        )}
        <Field label="Project">
          <select className={input} value={repo?.id ?? ""} onChange={(e) => set({ repoId: e.target.value, toolboxId: "", options: null })}>
            {repos.map((r) => <option key={r.id} value={r.id}>{r.name}{r.trusted ? "" : " (not trusted)"}</option>)}
          </select>
        </Field>
        <Field label="Task">
          <textarea className={input} rows={5} autoFocus value={form.task} onChange={(e) => set({ task: e.target.value })} placeholder="Describe the change, or paste the ticket"
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); start(); } }} />
        </Field>
        {tooLong && <p role="alert" className="text-[12px] text-bad">The task is too long. Keep it under 20,000 characters, or point to a file in the project.</p>}
        {!repo?.trusted ? (
          <div className="space-y-2 rounded-md bg-panel p-3 text-[13px]">
            <p className="text-warn">{UNTRUSTED_NOTE}</p>
            <Button className={quiet} onClick={() => askToTrust(repo!.id)}>Trust project…</Button>
          </div>
        ) : (
          <>
            <Field label="Toolbox" hint={found ? sourceLabel(found.source) : undefined}>
              <select className={input} value={toolboxId} onChange={(e) => set({ toolboxId: e.target.value, options: null })}>
                <option value="">{!toolboxId && found ? `Automatic: ${found.toolbox.name}` : "Automatic"}</option>
                {hasProjectFile && <option value="project">The project's own file</option>}
                {toolboxes?.map((t) => <option key={t.id} value={t.id}>{t.name}{t.builtin ? " (template)" : ""}</option>)}
              </select>
            </Field>
            {!found && !resolveError && <Skeleton label="Reading the project's toolbox" />}
            {resolveError && <Problem>{resolveError}{"\n"}<Button className={cn(quiet, "mt-2")} onClick={() => void resolve()}>Retry</Button></Problem>}
            {found?.problem && <Problem>{found.problem}</Problem>}
            {!!found?.warnings.length && <Problem tone="warn">{found.warnings.join("\n")}</Problem>}
            {approval && (
              <div className="space-y-2 rounded-md bg-panel p-3 text-[13px]">
                <p className="text-warn">This project brings its own toolbox. Read and approve it before planning.</p>
                <Button variant="primary" onClick={() => setApproving(true)}>Review project toolbox…</Button>
              </div>
            )}
            {usable && draft && !approval && <RunOptions toolbox={usable} value={draft} problems={chosen!.problems} notes={found!.testNotes} checkCommand={found!.checkCommand} limit={usual && limitNote(usual, effective!.loop.maxTokens)} onChange={(options) => set({ options })} />}
            {changed && !approval && (
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-mute">
                <span>Changed for this run only.</span>
                <ActionButton className={quiet} busy={!!saving.busy} busyLabel="Saving…" onClick={keep}>Save as a toolbox</ActionButton>
                <Button onClick={() => set({ options: null })}>Reset</Button>
              </div>
            )}
            {saving.error && <Problem>{saving.error}</Problem>}
            {worst && (
              <div className="rounded-md bg-panel px-3 py-2 text-[12px] text-dim" data-testid="estimate">
                <p className="font-medium text-fg">Worst case</p>
                <p className="tabular-nums">{worst.text}</p>
                <p className="tabular-nums text-mute">{worst.limits}</p>
              </div>
            )}
          </>
        )}
        {planError && !signedOutAgent(planError) && <Problem>{planError}</Problem>}
        <div className="sticky bottom-0 -mx-4 flex items-center gap-3 border-t border-line bg-bg px-4 py-3">
          <ActionButton type="submit" variant={approval ? "outline" : "primary"} busy={planning} busyLabel="Creating the workspace…" disabled={!canPlan || planning}>Plan</ActionButton>
          <span className="shrink-0 text-[12px] text-mute">Ctrl+Enter</span>
          {usual && !approval && (
            <span className="min-w-0 text-[12px] tabular-nums text-dim" data-testid="usual-tokens">
              This run: {range(usual, effective!.loop.maxIterations)}. <span className="text-mute">{basis(usual)}</span>
            </span>
          )}
        </div>
      </form>
      {approving && found && (
        <ApproveDialog project={repo!.name} found={found} busy={!!approve.busy} error={approve.error} onClose={() => setApproving(false)}
          onApprove={() => void approve.run("approve", async () => {
            try {
              const next = await toolboxApi.approve(repo!.id, found.commandsHash);
              setFound(next);
              setApproving(false);
            } catch (e) {
              // Show what the file says now, so it is that which gets approved.
              void toolboxApi.resolve(repo!.id).then(setFound, () => {});
              throw e;
            }
          })} />
      )}
    </div>
  );
}
