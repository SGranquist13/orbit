import { LoaderCircle, Lock, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { EnvironmentInfo } from "../../lib/ipc";
import { Button } from "../ui";
import { Cards, Dot, Row, Select, SubHeading, TagInput, TextInput, Toggle, save, useSettings } from "./controls";
import { Approvals } from "./Approvals";
import { useEnvironment } from "./env";
import { useApp } from "../../stores/app";
import { api } from "../../lib/ipc";
import type { AgentName } from "../../lib/signin";
import { SignInNotice } from "../SignIn";

type Tone = "ok" | "warn" | "bad";

function ToolRow({ name, tone, status, detail }: { name: string; tone: Tone; status: string; detail?: string | null }) {
  return (
    <div className="flex items-center gap-3 border-b border-line py-2.5 text-[12px]">
      <Dot tone={tone} />
      <span className="w-24 shrink-0 font-medium">{name}</span>
      <span className="shrink-0 font-medium text-dim">{status}</span>
      {detail && <span className="selectable min-w-0 flex-1 truncate text-right text-[11.5px] text-mute" title={detail}>{detail}</span>}
    </div>
  );
}

export function claudeTone(i: EnvironmentInfo["claude"]): Tone {
  return i.ok ? "ok" : i.path ? "warn" : "bad";
}
export function codexTone(i: EnvironmentInfo["codex"]): Tone {
  return !i.path ? "bad" : i.loggedIn ? "ok" : "warn";
}

const AGENTS: AgentName[] = ["claude", "codex"];

export function Agents() {
  const s = useSettings();
  const modelsLoading = useApp((s) => s.modelsLoading);
  const { info, loading, error, refresh } = useEnvironment();
  const [signIn, setSignIn] = useState<Partial<Record<AgentName, "signedIn" | "signedOut" | "unknown">>>({});
  const check = useCallback((agent: AgentName) => api.agentSignInState(agent).then((state) => setSignIn((all) => ({ ...all, [agent]: state })), () => {}), []);
  // Again with each re-check of the tools.
  useEffect(() => { if (info) AGENTS.forEach((agent) => void check(agent)); }, [info, check]);
  if (!s) return null;
  return (
    <>
      <Row field="allowAutomationFullAccess" label="Use normal access for automation" description="Slack and review comment runs normally have limited access. Enabling this can grant full access if selected below.">
        <Toggle label="Use normal access for automation" checked={s.allowAutomationFullAccess} onChange={v => void save({ allowAutomationFullAccess: v })} />
      </Row>
      <Row
        stacked
        field="claudePermissionMode"
        label="Claude permissions"
        description="How Claude Code treats tool use in non-read-only workspaces. Applies to new and restarted sessions."
      >
        <Cards
          label="Claude permission mode"
          value={s.claudePermissionMode}
          options={[
            { value: "bypassPermissions", label: "Run unattended", hint: "Every tool call is allowed. Fastest, and safe enough inside an isolated worktree." },
            { value: "acceptEdits", label: "Accept edits only", hint: "File edits are allowed; other tools such as shell commands are denied, since nobody is there to approve." },
          ]}
          onChange={(v) => void save({ claudePermissionMode: v })}
        />
      </Row>
      <Row
        stacked
        field="codexSandbox"
        label="Codex sandbox"
        description="How much of your machine Codex can touch in non-read-only workspaces. Applies to new and restarted sessions."
      >
        <Cards
          label="Codex sandbox"
          value={s.codexSandbox}
          options={[
            { value: "danger-full-access", label: "Full access", hint: "No sandbox, network included. Needed for git push and gh from inside the agent." },
            { value: "workspace-write", label: "Workspace write", hint: "Writes limited to the worktree. Pushing and other network use may fail." },
          ]}
          onChange={(v) => void save({ codexSandbox: v })}
        />
      </Row>
      <p className="flex items-center gap-1.5 border-b border-line py-2.5 text-[11.5px] text-mute">
        <Lock className="size-3 shrink-0" /> Read-only profiles (Planner, Reviewer, Ticket writer) are always enforced, whatever is chosen above.
      </p>

      <Approvals />

      <SubHeading>Orchestrator</SubHeading>
      <Row field="orchestratorAgents" label="Agents" description="Agents available when splitting a request into parallel parts.">
        <Select label="Orchestrator agents" value={s.orchestratorAgents} options={[{ value: "both", label: "Claude and Codex" }, { value: "claude", label: "Claude" }, { value: "codex", label: "Codex" }]} onChange={v => void save({ orchestratorAgents: v as typeof s.orchestratorAgents })} />
      </Row>
      <Row field="orchestratorLimitShare" label="Usage threshold" description="Route new parts to the other agent when either the five-hour or weekly usage reaches this percentage and the other has room.">
        <Select label="Orchestrator usage threshold" value={String(s.orchestratorLimitShare)} options={[...new Set([50, 70, 80, 85, 90, 95, 100, s.orchestratorLimitShare])].sort((a, b) => a - b).map(n => ({ value: String(n), label: `${n}%` }))} onChange={v => void save({ orchestratorLimitShare: Number(v) })} />
      </Row>
      <Row field="orchestratorClaudeModel" label="Claude part model" description="Used when a plan does not specify a Claude model.">
        <TextInput label="Orchestrator Claude model" value={s.orchestratorClaudeModel} onCommit={v => void save({ orchestratorClaudeModel: v })} />
      </Row>
      <Row field="orchestratorCodexModel" label="Codex part model" description="Used when a plan does not specify a Codex model.">
        <TextInput label="Orchestrator Codex model" value={s.orchestratorCodexModel} onCommit={v => void save({ orchestratorCodexModel: v })} />
      </Row>
      <Row field="orchestratorPartTurns" label="Turns per part" description="Parts with acceptance checks keep working until they pass or reach this budget.">
        <Select label="Orchestrator part turns" value={String(s.orchestratorPartTurns)} options={[...new Set([1, 4, 8, 12, 20, s.orchestratorPartTurns])].sort((a, b) => a - b).map(n => ({ value: String(n), label: String(n) }))} onChange={v => void save({ orchestratorPartTurns: Number(v) })} />
      </Row>

      <Row field="orchestratorCrossReview" label="Cross-review" description="Have the other available agent review each part in a read-only workspace before merging.">
        <Toggle label="Orchestrator cross-review" checked={s.orchestratorCrossReview} onChange={v => void save({ orchestratorCrossReview: v })} />
      </Row>
      <Row field="orchestratorReviewRounds" label="Review rounds" description="Maximum reviews per part. Findings go back to the part for fixes; zero skips review.">
        <Select label="Orchestrator review rounds" value={String(s.orchestratorReviewRounds)} options={[0, 1, 2, 3].map(n => ({ value: String(n), label: String(n) }))} onChange={v => void save({ orchestratorReviewRounds: Number(v) })} />
      </Row>
      <Row field="orchestratorReviewClaudeModel" label="Claude review model" description="Model used when Claude reviews a part.">
        <TextInput label="Orchestrator Claude review model" value={s.orchestratorReviewClaudeModel} onCommit={v => void save({ orchestratorReviewClaudeModel: v })} />
      </Row>
      <Row field="orchestratorReviewCodexModel" label="Codex review model" description="Model used when Codex reviews a part.">
        <TextInput label="Orchestrator Codex review model" value={s.orchestratorReviewCodexModel} onCommit={v => void save({ orchestratorReviewCodexModel: v })} />
      </Row>
      <Row field="orchestratorFallback" label="Switch on usage limit" description="Continue a part once on the other allowed agent when a usage limit stops it. Keeps the work already done.">
        <Toggle label="Orchestrator limit fallback" checked={s.orchestratorFallback} onChange={v => void save({ orchestratorFallback: v })} />
      </Row>

      <SubHeading>Routines</SubHeading>
      <Row
        field="routineConcurrency"
        label="Concurrent routine runs"
        description="Scheduled runs wait their turn when this many are already going. Routines only run while Orbit is open."
      >
        <Select
          label="Concurrent routine runs"
          className="min-w-[80px]"
          value={String(s.routineConcurrency)}
          options={[1, 2, 3, 4, 6, 8].map((n) => ({ value: String(n), label: String(n) }))}
          onChange={(v) => void save({ routineConcurrency: Number(v) })}
        />
      </Row>

      <SubHeading>Backlog</SubHeading>
      <Row field="backlogAutoStart" label="Start backlog tasks by itself" description="When nothing is running and you have been away, start the top task of a repo's backlog in its own workspace. Waits while either agent is over 85% of its 5-hour limit.">
        <Toggle label="Start backlog tasks by itself" checked={s.backlogAutoStart} onChange={(v) => void save({ backlogAutoStart: v })} />
      </Row>
      <Row field="backlogIdleMinutes" label="Idle time before starting" description="Minutes since you last wrote to an agent (or opened Orbit).">
        <Select
          label="Backlog idle minutes"
          className="min-w-[80px]"
          value={String(s.backlogIdleMinutes)}
          options={[...new Set([5, 10, 20, 30, 60, 120, s.backlogIdleMinutes])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} min` }))}
          onChange={(v) => void save({ backlogIdleMinutes: Number(v) })}
        />
      </Row>
      <Row field="backlogConcurrency" label="Backlog tasks at once" description="Backlog workspaces allowed to run together.">
        <Select
          label="Backlog tasks at once"
          className="min-w-[80px]"
          value={String(s.backlogConcurrency)}
          options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) }))}
          onChange={(v) => void save({ backlogConcurrency: Number(v) })}
        />
      </Row>

      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 pt-5">
        <h3 className="label text-mute">Extra models</h3>
        <Button variant="outline" disabled={modelsLoading} onClick={() => void useApp.getState().loadModels(true)}>
          {modelsLoading ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {modelsLoading ? "Loading models…" : "Refresh models"}
        </Button>
      </div>
      <Row stacked field="extraModelsClaude" label="Claude model ids" description="Added to the model pickers, for example a dated snapshot. Press Enter to add.">
        <TagInput label="Extra Claude models" values={s.extraModelsClaude} placeholder="claude-opus-4-1-20250805" onChange={(v) => void save({ extraModelsClaude: v })} />
      </Row>
      <Row stacked field="extraModelsCodex" label="Codex model ids" description="Added to the model pickers. Press Enter to add.">
        <TagInput label="Extra Codex models" values={s.extraModelsCodex} placeholder="gpt-6-sol-mini" onChange={(v) => void save({ extraModelsCodex: v })} />
      </Row>

      <div className="flex items-center justify-between pb-1 pt-5">
        <h3 className="label text-mute">Diagnostics</h3>
        <Button variant="outline" onClick={() => void refresh()} disabled={loading}>
          {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Re-check
        </Button>
      </div>
      <div className="border-t border-line">
        {error && <p className="py-2.5 text-[12px] text-bad">{error}</p>}
        {!info && !error && <p className="py-2.5 text-[12px] text-mute">Checking installed tools…</p>}
        {info && (
          <>
            <ToolRow
              name="Claude Code"
              tone={info.claude.ok && signIn.claude === "signedOut" ? "warn" : claudeTone(info.claude)}
              status={info.claude.ok ? `v${info.claude.version ?? "?"}${signIn.claude === "signedOut" ? ", not signed in" : signIn.claude === "signedIn" ? ", signed in" : ""}` : info.claude.path ? "Found, but did not run" : info.claude.error ? "Not verified" : "Not found on PATH"}
              detail={info.claude.path ?? info.claude.error}
            />
            <ToolRow
              name="Codex"
              tone={codexTone(info.codex)}
              status={!info.codex.path ? (info.codex.error ? "Not verified" : "Not found on PATH") : `${info.codex.version ? `v${info.codex.version}` : "Installed"}, ${info.codex.loggedIn ? "signed in" : "not signed in"}`}
              detail={info.codex.path ?? info.codex.error}
            />
            {AGENTS.filter((agent) => signIn[agent] === "signedOut").map((agent) => <div key={agent} className="border-b border-line py-2"><SignInNotice agent={agent} onRetry={() => check(agent)} /></div>)}
            <ToolRow name="git" tone={info.git.version ? "ok" : "bad"} status={info.git.version ? `v${info.git.version}` : "Not found on PATH"} detail={info.git.path} />
          </>
        )}
      </div>
    </>
  );
}
