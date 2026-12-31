import { Trash2 } from "lucide-react";
import { useState } from "react";
import { approvalsApi, type ApprovalRule, type ApprovalRuleAction, type ApprovalRuleKind } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { Button } from "../ui";
import { Advanced, Cards, Row, Select, TextInput, save, useSettings } from "./controls";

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
      <Row
        stacked
        field="approvalsMode"
        label="When an agent wants to do something risky"
        description="Applies to new and restarted chats."
      >
        <Cards
          label="Approvals mode"
          value={s.approvalsMode}
          options={[
            { value: "off", label: "Off", hint: "Agents go ahead, within the access below." },
            { value: "rules", label: "Ask by rules", hint: "The agent waits for you when a rule matches, such as a force push." },
          ]}
          onChange={(v) => void save({ approvalsMode: v })}
        />
      </Row>
      {s.approvalsMode === "rules" && (
        <Advanced label="Rules" hint={`${rules.length} ${rules.length === 1 ? "rule" : "rules"}, and how long to wait for you`}>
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
          <div className="space-y-2 py-2" data-approval-rules>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[12px] leading-relaxed text-mute">Deny beats allow, and allow beats ask. A force push or a write outside the chat's folder still asks unless an allow rule names it.</p>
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
                    className="grid size-7 shrink-0 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg"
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
        </Advanced>
      )}
    </>
  );
}
