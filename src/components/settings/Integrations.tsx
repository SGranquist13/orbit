import { LoaderCircle, Plus, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type IntegrationsStatus, type LinearTeam, type SecretKind, type SecretStatus } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { Button } from "../ui";
import { Dot, Row, Select, SubHeading, TagInput, TextInput, Toggle, save, useSettings } from "./controls";

function useIntegrations() {
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  const [problem, setProblem] = useState("");
  const refresh = useCallback(() => {
    api.integrationsStatus().then(value => {
      setStatus(value);
      setProblem("");
    }, e => setProblem("Couldn’t check integrations. Orbit will retry automatically. " + String(e)));
  }, []);
  useEffect(() => {
    refresh();
    // The Slack connection comes and goes on its own.
    const t = window.setInterval(refresh, 3000);
    return () => window.clearInterval(t);
  }, [refresh]);
  return { status, setStatus, problem };
}

/** A password field that never shows the stored token: "Set, ending abcd" and a field to replace it. */
function SecretField({ kind, label, info, placeholder, onChanged }: { kind: SecretKind; label: string; info: SecretStatus | undefined; placeholder: string; onChanged: (s: IntegrationsStatus) => void }) {
  const [nonce, setNonce] = useState(0);
  const setError = useApp.getState().setError;
  const write = (value: string) => {
    api
      .integrationsSetSecret(kind, value)
      .then((s) => {
        onChanged(s);
        setNonce((n) => n + 1);
      })
      .catch((e) => setError(String(e).replace(/^Error:\s*/, "")));
  };
  return (
    <>
      <span className="shrink-0 text-[11.5px] text-mute" data-secret-state={kind}>
        {info?.set ? (info.last4 ? `Set, ending ${info.last4}` : "Set") : "Not set"}
      </span>
      <TextInput key={nonce} type="password" label={label} value="" className="min-w-0 flex-1" placeholder={info?.set ? "Paste to replace" : placeholder} onCommit={(v) => v.trim() && write(v.trim())} />
      {info?.set && (
        <Button variant="outline" onClick={() => write("")}>
          Clear
        </Button>
      )}
    </>
  );
}

function TestButton({ kind, disabled }: { kind: "linear" | "slack"; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const run = () => {
    setBusy(true);
    setResult(null);
    api
      .integrationsTest(kind)
      .then((text) => setResult({ ok: true, text }))
      .catch((e) => setResult({ ok: false, text: String(e).replace(/^Error:\s*/, "") }))
      .finally(() => setBusy(false));
  };
  return (
    <>
      {result && (
        <span role="status" className={`selectable max-w-[260px] text-right text-[11.5px] ${result.ok ? "text-ok" : "text-bad"}`}>
          {result.text}
        </span>
      )}
      <Button variant="outline" disabled={disabled || busy} onClick={run}>
        {busy && <LoaderCircle className="size-3.5 animate-spin" />}
        Test
      </Button>
    </>
  );
}

function RepoMap() {
  const s = useSettings();
  const repos = useApp((a) => a.repos);
  const [key, setKey] = useState("");
  const [repo, setRepo] = useState("");
  if (!s) return null;
  const map = s.linearRepoMap;
  const write = (next: Record<string, string>) => void save({ linearRepoMap: next });
  const add = () => {
    const k = key.trim().toLowerCase();
    const r = repo || repos[0]?.name;
    if (!k || !r) return;
    write({ ...map, [k]: r });
    setKey("");
  };
  return (
    <div className="w-full space-y-1.5" data-linear-map>
      {Object.entries(map).map(([k, r]) => (
        <div key={k} className="flex items-center gap-2 text-[12px]">
          <span className="w-[220px] truncate font-medium">{k}</span>
          <span className="text-mute">goes to</span>
          <span className="min-w-0 flex-1 truncate font-medium">{repos.find((x) => x.id === r || x.name.toLowerCase() === r.toLowerCase())?.name ?? `${r} (not added)`}</span>
          <button
            aria-label={`Remove ${k}`}
            onClick={() => {
              const next = { ...map };
              delete next[k];
              write(next);
            }}
            className="grid size-6 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <TextInput label="Linear team key or project" value={key} onDraft={setKey} onCommit={setKey} placeholder="Team key or project, e.g. ENG" className="w-[220px]" />
        <Select
          label="Orbit repository"
          value={repo || repos[0]?.name || ""}
          onChange={setRepo}
          options={repos.map((r) => ({ value: r.name, label: r.name }))}
        />
        <Button variant="outline" disabled={!key.trim() || repos.length === 0} onClick={add}>
          <Plus className="size-3.5" /> Add
        </Button>
      </div>
    </div>
  );
}

function slackTone(status: string): "ok" | "warn" | "bad" | null {
  if (status === "connected") return "ok";
  if (status === "connecting") return "warn";
  return status.startsWith("error") ? "bad" : null;
}

function slackLabel(status: string): string {
  if (status === "connected") return "Connected";
  if (status === "connecting") return "Connecting…";
  if (status.startsWith("error:")) return status.slice(6).trim() || "Error";
  return "Off";
}

export function Integrations() {
  const s = useSettings();
  const { status, setStatus, problem } = useIntegrations();
  const [teams, setTeams] = useState<LinearTeam[]>([]);
  const linearSet = !!status?.linear.set;
  useEffect(() => {
    if (!linearSet) return setTeams([]);
    let live = true;
    api.linearTeams().then(t => live && setTeams(t), e => {
      if (live) useApp.getState().setError("Couldn’t load Linear teams. Check your API key and reopen Integrations. " + String(e));
    });
    return () => {
      live = false;
    };
  }, [linearSet]);
  if (!s) return null;
  const slack = status?.slack ?? "off";
  const slackReady = !!status?.slackBot.set && !!status?.slackApp.set;
  return (
    <>
      {problem && <p role="alert" className="break-words text-bad">{problem}</p>}
      <SubHeading>Linear</SubHeading>
      <Row label="API key" stacked description={<>A personal API key from Linear (Settings, Security and access, Personal API keys). It stays on this computer. With a key set, the Issues view can switch between GitHub and Linear.</>}>
        <SecretField kind="linear" label="Linear API key" info={status?.linear} placeholder="lin_api_…" onChanged={setStatus} />
        <TestButton kind="linear" disabled={!linearSet} />
      </Row>
      <Row label="Default team" field="linearDefaultTeam" description="The Linear list starts on this team's issues.">
        <Select
          label="Default Linear team"
          value={s.linearDefaultTeam}
          onChange={(v) => void save({ linearDefaultTeam: v })}
          options={[{ value: "", label: "All teams" }, ...teams.map((t) => ({ value: t.key, label: `${t.name} (${t.key})` })), ...(s.linearDefaultTeam && !teams.some((t) => t.key === s.linearDefaultTeam) ? [{ value: s.linearDefaultTeam, label: s.linearDefaultTeam }] : [])]}
        />
      </Row>
      <Row label="Project for each Linear team" field="linearRepoMap" stacked description="Where a Linear issue starts. A Linear project name wins over its team.">
        <RepoMap />
      </Row>
      <Row label="Comment when the pull request opens" field="linearReportBack" description="Orbit adds a comment with the PR link to the Linear issue.">
        <Toggle label="Comment on the Linear issue" checked={s.linearReportBack} onChange={(v) => void save({ linearReportBack: v })} />
      </Row>
      <Row label="Mark the issue done when the PR merges" field="linearAutoComplete" description="Moves it to the team's completed state, such as Done.">
        <Toggle label="Complete the Linear issue on merge" checked={s.linearAutoComplete} onChange={(v) => void save({ linearAutoComplete: v })} />
      </Row>

      <SubHeading>Slack</SubHeading>
      <Row label="Slack intake" field="slackEnabled" description="Mention the Orbit app or message it to start a chat; the result comes back in the thread. Uses Socket Mode, so no public URL is needed.">
        <span className="flex items-center gap-2 text-[12px] font-medium text-dim" data-slack-status={slack}>
          {slackTone(slack) ? <Dot tone={slackTone(slack)!} /> : <span className="size-2 shrink-0 bg-line-strong" />} {slackLabel(slack)}
        </span>
        <Toggle label="Enable Slack intake" checked={s.slackEnabled} onChange={(v) => void save({ slackEnabled: v })} />
      </Row>
      <Row label="Bot token" stacked description="The xoxb- token of your Slack app (scopes: app_mentions:read, chat:write, im:history, im:read, channels:history).">
        <SecretField kind="slackBot" label="Slack bot token" info={status?.slackBot} placeholder="xoxb-…" onChanged={setStatus} />
        <TestButton kind="slack" disabled={!status?.slackBot.set} />
      </Row>
      <Row label="App-level token" stacked description="The xapp- token with connections:write, which opens the Socket Mode connection.">
        <SecretField kind="slackApp" label="Slack app-level token" info={status?.slackApp} placeholder="xapp-…" onChanged={setStatus} />
      </Row>
      <Row label="Allowed channels" field="slackChannels" stacked description={<>Channel ids (C0123ABCD) Orbit may take instructions from. Add <b>dm</b> to allow direct messages. Empty means Orbit ignores everyone.</>}>
        <TagInput label="Allowed Slack channels" values={s.slackChannels} placeholder="C0123ABCD, dm" onChange={(v) => void save({ slackChannels: v })} />
      </Row>
      <Row label="Allowed people" field="slackUsers" stacked description="Optional: Slack member ids (U0123ABCD). Empty means anyone in an allowed channel.">
        <TagInput label="Allowed Slack people" values={s.slackUsers} placeholder="U0123ABCD" onChange={(v) => void save({ slackUsers: v })} />
      </Row>
      {s.slackEnabled && !slackReady && <p className="pt-2 text-[11.5px] text-warn">Add both tokens to connect.</p>}
    </>
  );
}
