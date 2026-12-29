// Start a run: the project, the task and the toolbox, with what it could cost before anything starts.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, toolboxApi, type ToolboxResolution } from "../../lib/ipc";
import { errorDetail } from "../../lib/actionErrors";
import { copyOf } from "../../lib/toolbox/draft";
import { basis, estimate, limitNote, range, rough } from "../../lib/toolbox/estimate";
import { optionsOf, preset, presetOf, toOptions, withOptions, type OptionsDraft, type Preset } from "../../lib/toolbox/options";
import { number, sourceLabel, worstCase } from "../../lib/toolbox/view";
import { agentTitle, signedOutAgent, toolboxAgents, type AgentName } from "../../lib/signin";
import { UNTRUSTED_NOTE } from "../../lib/trust";
import { useApp } from "../../stores/app";
import { useToolbox } from "../../stores/toolbox";
import { askToTrust } from "../ProjectTrust";
import { pickRepo } from "../Sidebar";
import { SignInNotice } from "../SignIn";
import { ChevronRight } from "lucide-react";
import { Cards } from "../settings/controls";
import { Button, Notice, PageColumn, PageTitle, Skeleton, cn } from "../ui";
import { ApproveDialog } from "./ApproveDialog";
import { RunOptions } from "./RunOptions";
import { ActionButton, Field, Problem, input, quiet, useAction } from "./shared";

/** The engine's limit on the task text, in bytes. */
const TASK_BYTES = 20_000;
const presetName = { quick: "Quick", standard: "Standard", thorough: "Thorough" } as const;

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
        <p className="text-[13px] text-mute">A run works on one of your projects.</p>
        <Button variant="primary" onClick={() => void pickRepo()}>Add project</Button>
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
  const note = usual && limitNote(usual, effective!.loop.maxTokens);
  const presetHint = (kind: Preset, options: OptionsDraft) => {
    const made = toOptions(options);
    const lanes = options.lanes.length;
    const what = kind === "quick" ? "One pass, one reviewer." : kind === "standard" ? `${lanes} ${lanes === 1 ? "reviewer" : "reviewers"}, up to ${options.passes} passes.` : `Every reviewer, up to ${options.passes} passes.`;
    if (made.problems.length) return what;
    const cost = estimate(withOptions(usable!, made.options), repo!.id, Object.values(runs));
    return `${what} About ${number(rough(cost.low))} to ${number(rough(cost.high))} tokens.`;
  };
  const summary = !effective || !draft ? found?.toolbox.name ?? "" : [
    effective.name,
    draft.lanes.length ? `${draft.lanes.length} ${draft.lanes.length === 1 ? "reviewer" : "reviewers"}` : "no reviewers",
    `up to ${draft.passes} ${draft.passes === "1" ? "pass" : "passes"}`,
    effective.loop.maxTokens != null ? `${number(effective.loop.maxTokens)} token limit` : "no token limit",
    draft.minutes.trim() ? `${draft.minutes} minutes` : "no time limit",
    draft.test.trim() ? "runs your tests" : "no tests",
  ].join(" · ");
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
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]">
      <PageColumn className="pb-0">
      <form aria-label="Start a run" className="space-y-5" onSubmit={(e) => { e.preventDefault(); start(); }}>
        <PageTitle sub="You read the plan before anything is changed.">New run</PageTitle>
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
          <textarea className={cn(input, "rounded-2xl px-4 py-3 text-[15px]")} rows={4} autoFocus value={form.task} onChange={(e) => set({ task: e.target.value })} placeholder="Describe the change, or paste the ticket"
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); start(); } }} />
        </Field>
        {tooLong && <p role="alert" className="text-[12px] text-bad">The task is too long. Keep it under 20,000 characters, or point to a file in the project.</p>}
        {!repo?.trusted ? (
          <Notice title={UNTRUSTED_NOTE} actions={<Button variant="outline" onClick={() => askToTrust(repo!.id)}>Trust project…</Button>} />
        ) : (
          <>
            {!found && !resolveError && <Skeleton label="Reading the project's toolbox" />}
            {resolveError && <Problem>{resolveError}{"\n"}<Button className={cn(quiet, "mt-2")} onClick={() => void resolve()}>Retry</Button></Problem>}
            {found?.problem && <Problem>{found.problem}</Problem>}
            {!!found?.warnings.length && <Problem tone="warn">{found.warnings.join("\n")}</Problem>}
            {approval && (
              <Notice title="This project brings its own toolbox. Read and approve it before planning."
                actions={<Button variant="primary" onClick={() => setApproving(true)}>Review project toolbox…</Button>} />
            )}
            {usable && draft && !approval && (
              <Cards<Preset | "own">
                label="Preset"
                value={presetOf(usable, draft) ?? "own"}
                options={(["quick", "standard", "thorough"] as const).map((kind) => ({ value: kind, label: presetName[kind], hint: presetHint(kind, preset(usable, kind, draft)) }))}
                onChange={(kind) => kind !== "own" && set({ options: preset(usable, kind, draft) })}
              />
            )}
            {usual && !approval && note?.warn && <p className="text-[13px]">{note.text}</p>}
            {!approval && (
              <details className="group/custom" open={!!chosen?.problems.length || !!saving.error || undefined}>
                <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg text-[13px] [&::-webkit-details-marker]:hidden">
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-mute transition-transform duration-150 motion-reduce:transition-none group-open/custom:rotate-90" />
                  <span className="shrink-0 font-medium">Customize</span>
                  <span className="min-w-0 truncate text-mute" title={summary}>{summary}</span>
                </summary>
                <div className="space-y-4 rounded-2xl bg-panel p-4">
                  <Field label="Toolbox" hint={found ? sourceLabel(found.source) : undefined}>
                    <select className={input} value={toolboxId} onChange={(e) => set({ toolboxId: e.target.value, options: null })}>
                      <option value="">{!toolboxId && found ? `Automatic: ${found.toolbox.name}` : "Automatic"}</option>
                      {hasProjectFile && <option value="project">The project's own file</option>}
                      {toolboxes?.map((t) => <option key={t.id} value={t.id}>{t.name}{t.builtin ? " (template)" : ""}</option>)}
                    </select>
                  </Field>
                  {usable && draft && <RunOptions toolbox={usable} value={draft} problems={chosen!.problems} notes={found!.testNotes} checkCommand={found!.checkCommand} limit={note} onChange={(options) => set({ options })} />}
                  {changed && (
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-mute">
                      <span>Changed for this run only.</span>
                      <ActionButton className={quiet} busy={!!saving.busy} busyLabel="Saving…" onClick={keep}>Save as a toolbox</ActionButton>
                      <Button onClick={() => set({ options: null })}>Reset</Button>
                    </div>
                  )}
                  {saving.error && <Problem>{saving.error}</Problem>}
                  {worst && (
                    <div className="text-[12px] text-mute" data-testid="estimate">
                      <p className="font-medium text-fg">Worst case</p>
                      <p className="tabular-nums">{worst.text}</p>
                      <p className="tabular-nums">{worst.limits}</p>
                    </div>
                  )}
                </div>
              </details>
            )}
          </>
        )}
        {planError && !signedOutAgent(planError) && <Problem>{planError}</Problem>}
        <div className="sticky bottom-0 -mx-6 flex items-center gap-4 bg-bg px-6 py-3">
          <ActionButton type="submit" title="Plan (Ctrl+Enter)" variant={approval ? "outline" : "primary"} className="h-10 px-6" busy={planning} busyLabel="Creating the chat…" disabled={!canPlan || planning}>Plan</ActionButton>
          {usual && !approval && (
            <span className="min-w-0 text-[12px] tabular-nums text-mute" data-testid="usual-tokens">
              This run: {range(usual, effective!.loop.maxIterations)}. {basis(usual)}
            </span>
          )}
        </div>
      </form>
      </PageColumn>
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
