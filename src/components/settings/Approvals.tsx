import { Trash2 } from "lucide-react";
import { useState } from "react";
import { approvalsApi, type ApprovalRule, type ApprovalRuleAction, type ApprovalRuleKind } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { Button } from "../ui";
import { Cards, Row, Select, SubHeading, TextInput, save, useSettings } from "./controls";

const KIND_LABEL: Record<ApprovalRuleKind, string> = {
  command: "Command matches",
  path: "File written matches",
  outsideWorktree: "Writes outside the worktree",
  network: "Uses the network",
  gitForce: "Force push or hard reset",
};
const KIND_OPTIONS = (Object.keys(KIND_LABEL) as ApprovalRuleKind[]).map((value) => ({ value, label: KIND_LABEL[value] }));
const ACTION_OPTIONS: { value: ApprovalRuleAction; label: string }[] = [
  { value: "ask", label: "Ask me" },
  { value: "deny", label: "Always deny" },
  { value: "allow", label: "Always allow" },
];
const needsPattern = (kind: ApprovalRuleKind) => kind === "command" || kind === "path";
const patternHint = (kind: ApprovalRuleKind) => (kind === "command" ? "Regex, e.g. ^terraform apply" : kind === "path" ? "Glob, e.g. **/.env or .github/workflows/**" : "Built in");

/** Settings > Agents > Approvals: which risky actions pause an agent until you answer. */
export function Approvals() {
  const s = useSettings();
  const [kind, setKind] = useState<ApprovalRuleKind>("command");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<ApprovalRuleAction>("ask");
  if (!s) return null;
  const rules = s.approvalRules;
  const setRules = (next: ApprovalRule[]) => void save({ approvalRules: next });
  const canAdd = !needsPattern(kind) || pattern.trim() !== "";
  return (
    <>
      <SubHeading>Approvals</SubHeading>
      <Row
        stacked
        field="approvalsMode"
        label="Risky actions"
        description="Pause an agent when it tries something your rules flag, and ask you in the inbox. Everything else keeps running unattended. Read-only profiles are not affected. Claude never asks about read-only commands such as echo or ls, so rules only catch actions that change something. Applies to new and restarted sessions."
      >
        <Cards
          label="Approvals mode"
          value={s.approvalsMode}
          options={[
            { value: "off", label: "Off", hint: "Agents run unattended, as set above." },
            { value: "rules", label: "Ask by rules", hint: "Claude runs in default permission mode and Codex asks before anything it does not consider safe. Orbit answers the harmless calls itself." },
          ]}
          onChange={(v) => void save({ approvalsMode: v })}
        />
      </Row>
      {s.approvalsMode === "rules" && (
        <>
          <Row
            field="approvalTimeoutMinutes"
            label="Unanswered requests"
            description="A held action is denied after this long. The agent is told no one answered and can try another way."
          >
            <Select
              label="Approval timeout"
              value={String(s.approvalTimeoutMinutes)}
              options={[...new Set([0, 5, 15, 30, 60, 240, 1440, s.approvalTimeoutMinutes])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: n === 0 ? "Wait until I answer" : n >= 60 ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${n} minutes` }))}
              onChange={(v) => void save({ approvalTimeoutMinutes: Number(v) })}
            />
          </Row>
          <div className="space-y-2 border-b border-line py-3" data-approval-rules>
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[12.5px] font-medium">Rules</div>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-mute">A deny rule wins over everything; an allow rule (what "Always allow" adds) wins over ask. A force push or a write outside the worktree still asks unless the allow rule names the flag or the path.</p>
              </div>
              <Button
                variant="ghost"
                onClick={() => void approvalsApi.defaultRules().then(setRules).catch((e) => useApp.getState().setError(String(e)))}
              >
                Reset to defaults
              </Button>
            </div>
            {rules.length === 0 && <p className="text-[12px] text-mute">No rules: nothing is held.</p>}
            <ul className="space-y-1.5">
              {rules.map((r, i) => (
                <li key={`${r.kind}:${r.pattern}:${i}`} className="flex items-center gap-2 text-[12px]">
                  <span className="w-[200px] shrink-0 font-medium">{KIND_LABEL[r.kind]}</span>
                  <span className="selectable min-w-0 flex-1 truncate font-mono text-[11.5px] text-dim" title={r.pattern}>{needsPattern(r.kind) ? r.pattern : "built in"}</span>
                  <Select
                    label={`Action for rule ${i + 1}`}
                    className="min-w-[120px]"
                    value={r.action}
                    options={ACTION_OPTIONS}
                    onChange={(v) => setRules(rules.map((x, j) => (j === i ? { ...x, action: v } : x)))}
                  />
                  <button
                    aria-label={`Remove rule ${i + 1}`}
                    onClick={() => setRules(rules.filter((_, j) => j !== i))}
                    className="grid size-7 shrink-0 place-items-center rounded-[4px] text-mute hover:bg-hover hover:text-fg"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-2 pt-1">
              <Select label="New rule kind" className="w-[200px]" value={kind} options={KIND_OPTIONS} onChange={(v) => { setKind(v); if (!needsPattern(v)) setPattern(""); }} />
              <TextInput
                label="New rule pattern"
                className="min-w-0 flex-1 font-mono"
                value={pattern}
                placeholder={patternHint(kind)}
                onCommit={setPattern}
                onDraft={setPattern}
              />
              <Select label="New rule action" className="min-w-[120px]" value={action} options={ACTION_OPTIONS} onChange={setAction} />
              <Button
                variant="outline"
                disabled={!canAdd}
                onClick={() => {
                  setRules([...rules, { kind, pattern: needsPattern(kind) ? pattern.trim() : "", action }]);
                  setPattern("");
                }}
              >
                Add rule
              </Button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
