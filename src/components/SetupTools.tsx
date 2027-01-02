// What the setup page and "Add your first project" share: is each tool here and signed in, and the
// two ways to get a project. Sign-in runs the agent's own login; Orbit never sees a password or key.
import { Check, Circle, FolderPlus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { actionFailure, errorDetail } from "../lib/actionErrors";
import { toolChecks } from "../lib/firstRun";
import type { CORE_AGENTS } from "../lib/agents";
import { api, type AgentKind, type EnvironmentInfo, type Repo } from "../lib/ipc";
import { openLink } from "../lib/openExternal";
import { useApp } from "../stores/app";
import { askToTrust } from "./ProjectTrust";
import { pickRepo } from "./Sidebar";
import { Button, cn } from "./ui";

/** Setup asks for Claude Code or Codex; other agents are added in Settings > Agents. */
type Core = (typeof CORE_AGENTS)[number];
type SignedIn = "signedIn" | "signedOut" | "unknown";
const installAt = {
  git: "https://git-scm.com/downloads",
  claude: "https://claude.com/claude-code",
  codex: "https://developers.openai.com/codex/cli",
  gh: "https://cli.github.com",
};

export function useTools(preferred: AgentKind) {
  const [info, setInfo] = useState<EnvironmentInfo>();
  const [auth, setAuth] = useState<Partial<Record<Core, SignedIn>>>({});
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    // Deferred past React's first mount check, so only one probe is launched.
    const timer = setTimeout(() => {
      api.environmentInfo().then(result => {
        if (!live) return;
        setInfo(result);
        for (const agent of ["claude", "codex"] as const) {
          if (result[agent].version) api.agentSignInState(agent).then(
            state => { if (live) setAuth(a => ({ ...a, [agent]: state })); }, () => {});
        }
      }, reason => { if (live) setError(errorDetail(reason)); });
    }, 0);
    return () => { live = false; clearTimeout(timer); };
  }, [attempt]);
  const again = useCallback(() => {
    setInfo(undefined); setAuth({}); setError("");
    // Signing in happens in a terminal, so forget what was remembered before looking again.
    void Promise.allSettled([api.agentSignInRetry("claude"), api.agentSignInRetry("codex")]).then(() => setAttempt(n => n + 1));
  }, []);
  return { info, auth, error, again, check: info && toolChecks(info, preferred), loading: !info && !error };
}

function Row({ id, ok, label, detail, children }: { id: string; ok: boolean; label: string; detail: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div data-tool={id} data-ok={ok} className="flex min-h-12 items-center gap-3 py-2 [@media(max-height:700px)]:min-h-10 [@media(max-height:700px)]:py-0.5">
      {ok ? <Check aria-hidden className="size-4 shrink-0 text-ok" /> : <Circle aria-hidden className="size-4 shrink-0 text-mute" />}
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium">{label}</div>
        <div className="text-[13px] text-mute [overflow-wrap:anywhere]">{detail}</div>
      </div>
      {children}
    </div>
  );
}

export function ToolList({ tools }: { tools: ReturnType<typeof useTools> }) {
  const { info, auth, error, again, loading } = tools;
  const [started, setStarted] = useState<{ agent: Core; opened: boolean; command: string }>();
  const [failed, setFailed] = useState("");
  const signIn = async (agent: Core) => {
    setFailed("");
    try { setStarted({ agent, ...await api.agentSignIn(agent) }); }
    catch (e) { setFailed(errorDetail(e)); }
  };
  const help = (key: keyof typeof installAt) =>
    <Button variant="outline" aria-label={`Install help for ${key}`} onClick={() => void openLink(installAt[key])}>Install help</Button>;
  const agentRow = (agent: Core, label: string) => {
    const tool = info![agent];
    const state = auth[agent];
    const other = agent === "claude" ? "codex" : "claude";
    const otherName = other === "claude" ? "Claude" : "Codex";
    const otherReady = !!info![other].version && auth[other] !== "signedOut";
    if (!tool.version) return <Row id={agent} ok={false} label={label}
      detail={(tool.path ? "Orbit couldn’t run it." : "Not installed.") + (otherReady ? ` You can use ${otherName} on its own.` : "")}>{help(agent)}</Row>;
    if (state === "signedOut") return <Row id={agent} ok={false} label={label}
      detail={"Not signed in." + (otherReady ? ` You can use ${otherName} on its own.` : "")}>
      <Button variant="outline" aria-label={`Sign in to ${label}`} onClick={() => void signIn(agent)}>Sign in</Button></Row>;
    return <Row id={agent} ok label={label} detail={state === "signedIn" ? "Signed in" : "Installed"} />;
  };
  const git = info?.git.version;
  const gh = info?.gh;
  return (
    <div aria-live="polite" aria-busy={loading}>
      <div className="rounded-2xl bg-panel px-5 py-2">
        {loading && <p className="py-3 text-[13px] text-mute">Checking this PC…</p>}
        {error && <p role="alert" className="py-3 text-[13px] text-bad">Couldn’t check the tools on this PC. {error}</p>}
        {info && <>
          {agentRow("claude", "Claude Code")}
          {agentRow("codex", "Codex")}
          {!git ? <Row id="git" ok={false} label="Git and GitHub" detail="Git is not installed. Orbit needs it.">{help("git")}</Row>
            : !gh!.version ? <Row id="gh" ok={false} label="Git and GitHub" detail="Git is ready. Add the GitHub CLI if you want pull requests.">{help("gh")}</Row>
            : !gh!.user ? <Row id="gh" ok={false} label="Git and GitHub" detail={<>For pull requests, run <code className="selectable font-mono text-fg">gh auth login</code> in a terminal.</>} />
            : <Row id="gh" ok label="Git and GitHub" detail={`Connected as ${gh!.user}`} />}
        </>}
      </div>
      {started && <p role="status" className="mt-2 text-[13px] text-mute">
        {started.opened ? "Finish signing in in the terminal window that opened, then check again."
          : <>Run <code className="selectable font-mono text-fg">{started.command}</code> in a terminal, then check again.</>}
      </p>}
      {failed && <p role="alert" className="selectable mt-2 text-[13px] text-bad">{failed}</p>}
      <div className="mt-1 flex justify-end">
        <Button disabled={loading} onClick={() => { setStarted(undefined); again(); }}>Check again</Button>
      </div>
    </div>
  );
}

/** "Choose a project folder", or a small sample one. Both ask about trust the same way. */
export function ProjectButtons({ gitMissing, before, onAdded, label = "Choose a project folder" }: {
  gitMissing: boolean;
  /** Runs first; false stops. */
  before?: () => Promise<boolean>;
  onAdded: (repo: Repo) => void;
  label?: string;
}) {
  const [busy, setBusy] = useState<"" | "pick" | "sample">("");
  const add = async (kind: "pick" | "sample") => {
    setBusy(kind);
    try {
      if (before && !await before()) return;
      let repo: Repo | null = null;
      if (kind === "pick") repo = await pickRepo();
      else try {
        repo = await useApp.getState().createSampleProject();
        if (!repo.trusted) askToTrust(repo.id);
      } catch (e) {
        useApp.getState().setError(actionFailure("Couldn’t make the sample project.", e, "Choose a folder of your own instead."));
      }
      if (repo) onAdded(repo);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="primary" className={cn("h-11 rounded-full px-6 text-[14px]")} disabled={!!busy || gitMissing} onClick={() => void add("pick")}>
        <FolderPlus className="size-4" />{label}
      </Button>
      <Button disabled={!!busy || gitMissing} onClick={() => void add("sample")}>
        {busy === "sample" ? "Making the sample…" : "Try it on a sample project"}
      </Button>
      {gitMissing && <p role="status" className="w-full text-[13px] text-mute">Install Git, then close and reopen Orbit.</p>}
    </div>
  );
}
