// Settings > Agents: the agents besides Claude and Codex. Each runs through its own program and sign-in.
import { useEffect, useState } from "react";
import { agentPrefsPatch, agentTitle, isCore } from "../../lib/agents";
import type { AgentEntry, Settings } from "../../lib/ipc";
import { api } from "../../lib/ipc";
import { openLink } from "../../lib/openExternal";
import { useApp } from "../../stores/app";
import { SignInNotice } from "../SignIn";
import { AgentIcon, Button } from "../ui";
import { Row, Select, SubHeading, Toggle, save } from "./controls";

export function MoreAgents({ settings, checked }: { settings: Settings; /** Changes with each re-check of the tools. */ checked: unknown }) {
  const agents = useApp((s) => s.agents).filter((a) => !isCore(a.id));
  useEffect(() => { if (checked) void useApp.getState().loadAgents(); }, [checked]);
  if (!agents.length) return null;
  return (
    <>
      <SubHeading>More agents</SubHeading>
      <p className="pb-1 text-[12px] leading-relaxed text-mute">
        For chats, goals, attempts and routines. They can't be held to read-only, so Plan first, read-only roles, Toolbox and splitting into parts stay with Claude and Codex.
      </p>
      {agents.map((agent) => <Agent key={agent.id} agent={agent} settings={settings} />)}
    </>
  );
}

function Agent({ agent, settings }: { agent: AgentEntry; settings: Settings }) {
  const [signedOut, setSignedOut] = useState(false);
  const check = () => api.agentSignInState(agent.id).then((state) => setSignedOut(state === "signedOut"), () => {});
  const on = agent.enabled && !!agent.path;
  useEffect(() => { if (on) void check(); else setSignedOut(false); }, [on]);
  const change = async (patch: Partial<Settings["agentPrefs"][string]>) => {
    await save(agentPrefsPatch(settings, agent.id, patch));
    await useApp.getState().loadAgents();
  };
  const access = settings.agentPrefs[agent.id]?.access ?? "";
  return (
    <div data-agent-settings={agent.id} className="my-2 rounded-2xl bg-panel px-4 py-1">
      <Row label={agentTitle[agent.id]} description={<>
        {agent.path ? <span className="selectable">{agent.path}</span> : agent.error?.includes("not installed") || !agent.error ? "Not installed on this PC." : <span className="selectable">{agent.error}</span>}
        {agent.caution && <span data-agent-caution className="mt-1 block text-fg">{agent.caution}</span>}
        {agent.path && agent.apiKey && <span className="mt-1 block text-fg">{agent.apiKey} is set on this PC, so it may bill that key instead of your plan.</span>}
      </>}>
        <AgentIcon agent={agent.id} />
        {!agent.path && <Button aria-label={`Install help for ${agentTitle[agent.id]}`} onClick={() => void openLink(agent.installUrl)}>Install help</Button>}
        <Toggle label={`Use ${agentTitle[agent.id]}`} checked={agent.enabled} onChange={(enabled) => void change({ enabled })} />
      </Row>
      {on && (
        <Row label="Access" description={`${agentTitle[agent.id]} decides which actions it asks about, and its own settings still apply. Orbit answers only what it asks.`}>
          <Select label={`${agentTitle[agent.id]} access`} value={access}
            options={[{ value: "", label: "Same as Claude and Codex" }, { value: "limited", label: "Edits only" }, { value: "full", label: "Full access" }]}
            onChange={(v) => void change({ access: v as typeof access })} />
        </Row>
      )}
      {signedOut && <div className="py-2"><SignInNotice agent={agent.id} onRetry={check} /></div>}
    </div>
  );
}
