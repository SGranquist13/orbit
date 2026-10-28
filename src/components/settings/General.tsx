import { WeeklyDigestSettings } from "./WeeklyDigestSettings";
import { useKeybindingLabels } from "../../lib/useKeybinding";
import type { AgentKind } from "../../lib/ipc";
import { defaultModelFor, modelLabelFor, modelsFor } from "../../lib/settings";
import { useTheme, type ThemeMode } from "../../lib/theme";
import { Row, Segmented, Select, SubHeading, Toggle, save, useSettings } from "./controls";
import { useApp } from "../../stores/app";

export function General() {
  const modelLists = useApp((s) => s.agentModels);
  const keyLabel = useKeybindingLabels();
  const s = useSettings();
  const mode = useTheme((t) => t.mode);
  const profiles = useApp((a) => a.profiles);
  if (!s) return null;

  const modelSelect = (agent: AgentKind) => {
    const current = defaultModelFor(agent, s);
    const options = modelsFor(agent, s, modelLists);
    if (!options.includes(current)) options.push(current);
    const field = agent === "claude" ? "defaultModelClaude" : "defaultModelCodex";
    return (
      <Row label={`Default ${agent === "claude" ? "Claude" : "Codex"} model`} field={field}>
        <Select
          label={`Default ${agent} model`}
          value={current}
          options={options.map((m) => ({ value: m, label: modelLabelFor(agent, m, modelLists) || "Agent default" }))}
          onChange={(v) => void save({ [field]: v })}
        />
      </Row>
    );
  };

  return (
    <>
      <WeeklyDigestSettings />
      <Row label="Theme" description={"System follows your OS." + (keyLabel("workbench.theme") ? ` ${keyLabel("workbench.theme")} flips between dark and light.` : "")}>
        <Segmented<ThemeMode>
          label="Theme"
          value={mode}
          options={[
            { value: "system", label: "System" },
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
          ]}
          onChange={(v) => useTheme.getState().setMode(v)}
        />
      </Row>
      <Row label="Default agent" field="defaultAgent" description="Pre-selected in New workspace, and used by Issues and New ticket.">
        <Segmented<AgentKind>
          label="Default agent"
          value={s.defaultAgent}
          options={[
            { value: "claude", label: "Claude" },
            { value: "codex", label: "Codex" },
          ]}
          onChange={(v) => void save({ defaultAgent: v })}
        />
      </Row>
      <Row label="Default role" field="defaultProfile" description="Role pre-selected in New workspace. None by default: add a role per workspace when you want one.">
        <Select
          label="Default role"
          value={s.defaultProfile}
          options={[{ value: "", label: "No role" }, ...profiles.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(v) => void save({ defaultProfile: v })}
        />
      </Row>
      {modelSelect("claude")}
      {modelSelect("codex")}
      <SubHeading>Pair mode</SubHeading>
      <Row label="Pair on by default" field="pairDefault" description="A read-only watcher flags concrete issues while an agent edits."><Toggle label="Pair on by default" checked={s.pairDefault} onChange={v => void save({ pairDefault: v })} /></Row>
      <Row label="Reviews per turn" field="pairMaxPerTurn"><input aria-label="Reviews per turn" type="number" min={0} max={20} value={s.pairMaxPerTurn} className="w-24 rounded-[4px] border border-line bg-panel px-2 py-1 text-sm" onChange={e => { const v = e.target.valueAsNumber; if (Number.isInteger(v) && v >= 0 && v <= 20) void save({ pairMaxPerTurn: v }); }} /></Row>
      <SubHeading>Preview</SubHeading>
      <Row label="Reload after each turn" field="previewReloadOnTurn">
        <Toggle label="Reload after each turn" checked={s.previewReloadOnTurn} onChange={v => void save({ previewReloadOnTurn: v })} />
      </Row>
      <Row label="Screenshots after turns" field="previewScreenshots" description="Save a preview image in the transcript while the run script is running.">
        <Select label="Screenshots after turns" value={s.previewScreenshots} options={[{ value: "off", label: "Off" }, { value: "changed", label: "When files changed" }, { value: "always", label: "Every turn" }]} onChange={v => void save({ previewScreenshots: v as typeof s.previewScreenshots })} />
      </Row>
      <Row label="Hot reload settle time (ms)" field="previewSettleMs" description="Wait for the dev server before taking the screenshot.">
        <input aria-label="Hot reload settle time (ms)" type="number" min={0} max={30000} step={100} value={s.previewSettleMs} className="w-24 rounded-[4px] border border-line bg-panel px-2 py-1 text-sm" onChange={e => { const v = e.target.valueAsNumber; if (Number.isInteger(v) && v >= 0 && v <= 30000) void save({ previewSettleMs: v }); }} />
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
        <input aria-label="Suggest a fresh session at" type="number" min={0} max={100} value={s.handoffSuggestAt} className="w-20 rounded-[4px] border border-line bg-panel px-2 py-1 text-sm" onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isInteger(v) && v >= 0 && v <= 100) void save({ handoffSuggestAt: v }); }} />
      </Row>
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
    </>
  );
}
