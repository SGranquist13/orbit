import { useApp } from "../../stores/app";
// The smaller Settings sections: GitHub, Inbox, Keyboard shortcuts, About.
import { showInFolder } from "../../lib/openExternal";
import { reportProblem } from "../../lib/reportProblem";
import { FolderOpen } from "lucide-react";
import pkg from "../../../package.json";
import { Button } from "../ui";
import { Dot, Row, Select, Toggle, save, useSettings } from "./controls";
import { useEnvironment } from "./env";
import { Updates } from "./Updates";

export function GitHub() {
  const s = useSettings();
  const { info } = useEnvironment();
  if (!s) return null;
  const gh = info?.gh;
  const tone = !gh ? "warn" : gh.user ? "ok" : gh.version ? "warn" : "bad";
  const status = !gh
    ? "Checking…"
    : gh.user
      ? `Signed in as ${gh.user}`
      : gh.version
        ? "Not signed in. Run gh auth login in a terminal."
        : "GitHub CLI (gh) not found on PATH";
  return (
    <>
      <Row label="GitHub CLI">
        <span className="flex items-center gap-2 text-[12px] font-medium text-dim">
          <Dot tone={tone} /> {status}
        </span>
      </Row>
      {gh && gh.scopes.length > 0 && (
        <Row label="Token scopes" description="Merging and issue creation need repo.">
          <span className="selectable max-w-[320px] text-right text-[11.5px] text-mute">{gh.scopes.join(", ")}</span>
        </Row>
      )}
    </>
  );
}

export function InboxSettings() {
  const s = useSettings();
  if (!s) return null;
  return (
    <>
      <Row label="Limit on waiting tasks" field="attentionLimit" description="When this many tasks wait for you, Orbit stops starting work by itself: backlog tasks, routines and the next parts of a split. They go on once you catch up. Chats you start and messages you schedule are never held. Tasks untouched for a week don't count.">
        <Select label="Limit on waiting tasks" value={String(s.attentionLimit)}
          options={[...new Set([0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, s.attentionLimit])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: n === 0 ? "No limit" : n === 1 ? "1 task" : `${n} tasks` }))}
          onChange={(v) => void save({ attentionLimit: Number(v) })} />
      </Row>
      <Row label="AI suggestions" field="aiSuggestions" description="Ideas for what to ask next. Costs a fraction of a cent per item.">
        <Toggle label="AI suggestions" checked={s.aiSuggestions} onChange={(v) => void save({ aiSuggestions: v })} />
      </Row>
      <Row label="Suggestion model" description="Choose Claude or a local model.">
        <Button onClick={() => useApp.getState().openSettingsAt("models:modelSuggestions")}>Open Models</Button>
      </Row>
    </>
  );
}

export { Shortcuts } from "./Shortcuts";

export function About() {
  const { info } = useEnvironment();
  const open = (path: string) => void showInFolder(path);
  return (
    <>
      <Row label="Orbit" description="Run coding agents side by side.">
        <span className="text-[12px] font-medium tabular-nums text-dim">v{pkg.version}</span>
        <Button variant="outline" onClick={() => reportProblem()}>Report a problem</Button>
      </Row>
      <Updates />
      <Row label="Welcome" description="The short tour and the setup page.">
        <Button variant="outline" onClick={() => useApp.setState({ welcomeOpen: true })}>Show again</Button>
      </Row>
      <Row label="Data folder" description={<span className="selectable">{info?.orbitHome ?? "Locating…"}</span>}>
        <Button variant="outline" disabled={!info} onClick={() => info && open(info.orbitHome)}>
          <FolderOpen className="size-3.5" /> Open
        </Button>
      </Row>
      <Row label="Worktrees folder" description="Every chat lives in its own copy here.">
        <Button variant="outline" disabled={!info} onClick={() => info && open(`${info.orbitHome}/worktrees`)}>
          <FolderOpen className="size-3.5" /> Open
        </Button>
      </Row>
    </>
  );
}

export { Git } from "./Git";
