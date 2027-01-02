import { Fragment } from "react";
import { WeeklyDigestSettings } from "./WeeklyDigestSettings";
import { agentLabel, agentPrefsPatch, isCore, offeredAgents } from "../../lib/agents";
import type { AgentKind } from "../../lib/ipc";
import { defaultEffortFor, defaultModelFor, EFFORT_LABELS, effortsFor, modelLabelFor, modelsFor } from "../../lib/settings";
import { Advanced, NumberInput, Row, Segmented, Select, SubHeading, Toggle, save, useSettings } from "./controls";
import { useApp } from "../../stores/app";

export function General() {
  const modelLists = useApp((s) => s.agentModels);
  const catalog = useApp((a) => a.agents);
  const s = useSettings();
  const profiles = useApp((a) => a.profiles);
  if (!s) return null;

  const agents = offeredAgents(catalog, s.defaultAgent);
  const modelSelect = (agent: AgentKind, part: "model" | "effort") => {
    const current = defaultModelFor(agent, s);
    const options = modelsFor(agent, s, modelLists);
    if (!options.includes(current)) options.push(current);
    const field = agent === "claude" ? "defaultModelClaude" : agent === "codex" ? "defaultModelCodex" : "agentPrefs";
    const name = agentLabel[agent];
    const effortField = agent === "claude" ? "defaultEffortClaude" : agent === "codex" ? "defaultEffortCodex" : "agentPrefs";
    const store = (key: typeof field | typeof effortField, v: string) =>
      void save(isCore(agent) ? { [key]: v } : agentPrefsPatch(s, agent, { [part]: v }));
    const effort = defaultEffortFor(agent, s);
    const efforts = effortsFor(agent, current, modelLists);
    if (effort && !efforts.includes(effort)) efforts.push(effort);
    return part === "model" ? (
        <Row label={`Default ${name} model`} field={field}>
          <Select
            label={`Default ${agent} model`}
            value={current}
            options={options.map((m) => ({ value: m, label: modelLabelFor(agent, m, modelLists) || "Agent default" }))}
            onChange={(v) => store(field, v)}
          />
        </Row>
    ) : (
        <Row label={`Default ${name} effort`} field={effortField} description="How long the model thinks in new chats.">
          <Select
            label={`Default ${agent} effort`}
            value={effort}
            options={["", ...efforts].map((e) => ({ value: e, label: e ? (EFFORT_LABELS[e] ?? e) : "Model default" }))}
            onChange={(v) => store(effortField, v)}
          />
        </Row>
    );
  };

  return (
    <>
      <Row label="Default agent" field="defaultAgent" description="Used when you start something new.">
        <Segmented<AgentKind>
          label="Default agent"
          value={s.defaultAgent}
          options={agents.map((a) => ({ value: a, label: agentLabel[a] }))}
          onChange={(v) => void save({ defaultAgent: v })}
        />
      </Row>
      {agents.map((a) => <Fragment key={a}>{modelSelect(a, "model")}</Fragment>)}
      <Row label="Desktop notifications" field="notifications" description="Notify when an agent finishes a turn or fails.">
        <Toggle label="Desktop notifications" checked={s.notifications} onChange={(v) => void save({ notifications: v })} />
      </Row>
      <Row label="Only when Orbit is not focused" field="notifyOnlyUnfocused" description="Skip notifications while you are looking at the window.">
        <Toggle
          label="Only when Orbit is not focused"
          disabled={!s.notifications}
          checked={s.notifyOnlyUnfocused}
          onChange={(v) => void save({ notifyOnlyUnfocused: v })}
        />
      </Row>
      <Advanced hint="Effort, role, pair mode, preview, memory, weekly digest">
      {agents.map((a) => <Fragment key={a}>{modelSelect(a, "effort")}</Fragment>)}
      <Row label="Default role" field="defaultProfile" description="Pre-selected for new chats.">
        <Select
          label="Default role"
          value={s.defaultProfile}
          options={[{ value: "", label: "No role" }, ...profiles.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(v) => void save({ defaultProfile: v })}
        />
      </Row>
      <SubHeading>Pair mode</SubHeading>
      <Row label="Pair on by default" field="pairDefault" description="A read-only watcher flags concrete issues while an agent edits."><Toggle label="Pair on by default" checked={s.pairDefault} onChange={v => void save({ pairDefault: v })} /></Row>
      <Row label="Reviews per turn" field="pairMaxPerTurn"><NumberInput label="Reviews per turn" min={0} max={20} value={s.pairMaxPerTurn} className="w-24" onCommit={v => void save({ pairMaxPerTurn: v })} /></Row>
      <SubHeading>Preview</SubHeading>
      <Row label="Reload after each turn" field="previewReloadOnTurn">
        <Toggle label="Reload after each turn" checked={s.previewReloadOnTurn} onChange={v => void save({ previewReloadOnTurn: v })} />
      </Row>
      <Row label="Screenshots after turns" field="previewScreenshots" description="Save a preview image in the transcript while the run script is running.">
        <Select label="Screenshots after turns" value={s.previewScreenshots} options={[{ value: "off", label: "Off" }, { value: "changed", label: "When files changed" }, { value: "always", label: "Every turn" }]} onChange={v => void save({ previewScreenshots: v as typeof s.previewScreenshots })} />
      </Row>
      <Row label="Hot reload settle time (ms)" field="previewSettleMs" description="Wait for the dev server before taking the screenshot.">
        <NumberInput label="Hot reload settle time (ms)" min={0} max={30000} step={100} value={s.previewSettleMs} className="w-24" onCommit={v => void save({ previewSettleMs: v })} />
      </Row>
      <SubHeading>Memory</SubHeading>
      <Row label="Give agents your memory" field="memoryEnabled" description="Include your saved notes in agent context.">
        <Toggle label="Give agents your memory" checked={s.memoryEnabled} onChange={(v) => void save({ memoryEnabled: v })} />
      </Row>
      <Row label="Suggestions after a turn" field="memorySuggest">
        <Select label="Suggestions after a turn" value={s.memorySuggest} options={[{ value: "off", label: "Off" }, { value: "suggest", label: "Suggest (you approve)" }, { value: "auto", label: "Save automatically" }]} onChange={(v) => void save({ memorySuggest: v as typeof s.memorySuggest })} />
      </Row>
      <Row label="Brief when starting a new session" field="handoffBrief" description="Carry the goal, decisions and remaining work into the next session.">
        <Toggle label="Brief when starting a new session" checked={s.handoffBrief} onChange={(v) => void save({ handoffBrief: v })} />
      </Row>
      <Row label="Suggest a fresh session at" field="handoffSuggestAt" description="Percent of the context window. Set to 0 to turn suggestions off.">
        <NumberInput label="Suggest a fresh session at" min={0} max={100} value={s.handoffSuggestAt} className="w-20" onCommit={v => void save({ handoffSuggestAt: v })} />
      </Row>
      <SubHeading>Weekly digest</SubHeading>
      <WeeklyDigestSettings />
      </Advanced>
    </>
  );
}
