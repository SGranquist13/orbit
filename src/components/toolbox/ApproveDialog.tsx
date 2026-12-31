// "Use this project's toolbox?": everything the project's file would make Orbit do, before it does it.
import { EFFORT_LABELS } from "../../lib/settings";
import type { ReactNode } from "react";
import type { Toolbox, ToolboxResolution } from "../../lib/ipc";
import { laneName, number } from "../../lib/toolbox/view";
import { hasHidden, visibleDeep } from "../../lib/toolbox/visible";
import { agentLabel, Button } from "../ui";
import { ActionButton, Modal, Problem } from "./shared";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="text-[13px] font-semibold">{title}</h3>
      {children}
    </section>
  );
}

const none = <p className="text-[12px] text-mute">None</p>;
const text = (value: string) => (value.trim() ? <p className="selectable whitespace-pre-wrap text-[12px] text-dim [overflow-wrap:anywhere]">{value}</p> : none);
const mono = (lines: string[]) =>
  lines.length ? <pre className="selectable whitespace-pre-wrap rounded bg-panel px-2 py-1.5 font-mono text-[12px] [overflow-wrap:anywhere]">{lines.join("\n")}</pre> : none;

const stage = (s: Toolbox["planner"]) => [agentLabel[s.agent], s.model, s.effort && `${EFFORT_LABELS[s.effort] ?? s.effort} effort`].filter(Boolean).join(", ");
const failure = { pause: "Stop and keep the changes", wipBranch: "Keep the changes and put them on a local branch", rollback: "Roll the run's copy of the project back" };

export function ApproveDialog({ project, found, busy, error, onApprove, onClose }: {
  project: string; found: ToolboxResolution; busy: boolean; error: string; onApprove: () => void; onClose: () => void;
}) {
  // The file comes from the repository: nothing in it may hide from the person reading it.
  const t = visibleDeep(found.toolbox);
  const warnings = visibleDeep(found.warnings);
  const off = t.lanes.filter((l) => !l.enabled);
  const environment = t.environment;
  return (
    <Modal wide title="Use this project's toolbox?" onClose={onClose} footer={
      <>
        <Button onClick={onClose}>Not now</Button>
        <ActionButton variant="primary" busy={busy} busyLabel="Approving…" onClick={onApprove}>Use this toolbox</ActionButton>
      </>
    }>
      <p className="text-dim">
        <strong className="font-medium text-fg">{project}</strong> ships its own toolbox in <code className="font-mono text-[12px]">.toolbox/config.yaml</code>.
        It comes from the repository, so read it first. Its commands run on this PC. Any change to the file asks you again.
      </p>
      {hasHidden(found.toolbox) && <Problem tone="warn">This file has hidden characters. They are shown as ⟨U+…⟩.</Problem>}
      {warnings.length > 0 && <Problem tone="warn">{warnings.join("\n")}</Problem>}
      <Part title="Setup commands">{mono(environment.setup)}</Part>
      <Part title="Test commands">{mono(environment.test)}</Part>
      <Part title="Teardown commands">{mono(environment.teardown)}</Part>
      <Part title="Guidance">{text(t.guidance)}</Part>
      <Part title={`Planner instructions (${stage(t.planner)})`}>{text(t.planner.instructions)}</Part>
      <Part title={`Implementer instructions (${stage(t.implementer)})`}>{text(t.implementer.instructions)}</Part>
      {t.useConnectedApps && t.implementer.agent === "claude" && (
        <Part title="Connected apps"><p className="text-[12px] text-warn">The implementer can use the connectors in your own Claude setup.</p></Part>
      )}
      <Part title="Review lanes">
        {t.lanes.some((l) => l.enabled) ? (
          <ul className="space-y-1">
            {t.lanes.filter((l) => l.enabled).map((l) => (
              <li key={l.id} className="text-[12px] [overflow-wrap:anywhere]">
                <span className="font-medium">{laneName(l.id)}</span>{" "}
                <span className="selectable text-dim">{l.prompt}</span>
                {(l.agent || l.model || l.effort) && <span className="text-mute"> ({[l.agent && agentLabel[l.agent], l.model, l.effort && `${EFFORT_LABELS[l.effort] ?? l.effort} effort`].filter(Boolean).join(", ")})</span>}
              </li>
            ))}
          </ul>
        ) : none}
      </Part>
      <Part title="Lanes that are off">{text(off.map((l) => laneName(l.id)).join(", "))}</Part>
      <Part title="Files always read">{mono(t.context.includeFiles)}</Part>
      <Part title="Files reviewers do not see">{mono(t.context.excludeGlobs)}</Part>
      <Part title="Limits">
        <p className="text-[12px] text-dim">
          {t.loop.maxIterations} passes, {t.loop.maxTokens == null ? "no token limit" : `${number(t.loop.maxTokens)} tokens`}, {t.loop.maxMinutes == null ? "no time limit" : `${t.loop.maxMinutes} minutes`}.
          Findings above “{t.loop.stopThreshold}” block. If it gives up: {failure[t.onFailure].toLowerCase()}.
        </p>
      </Part>
      {error && <Problem>{error}</Problem>}
    </Modal>
  );
}
