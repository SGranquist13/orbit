import { CheckCircle2, CircleAlert, FolderPlus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toolChecks } from "../lib/firstRun";
import { api, type AgentKind, type EnvironmentInfo } from "../lib/ipc";
import { pickRepo } from "./Sidebar";
import { Button, IconButton, OrbitMark } from "./ui";

export function FirstProject({ preferred, onAdd, onClose }: {
  preferred: AgentKind;
  onAdd: (id: string, agent: AgentKind | null) => void;
  onClose?: () => void;
}) {
  const [info, setInfo] = useState<EnvironmentInfo>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    let live = true;
    // Defer through React's initial mount check so only one probe is launched.
    const timer = setTimeout(() => {
      api.environmentInfo(true).then(result => {
        if (live) setInfo(result);
      }, reason => {
        if (live) setError(String(reason));
      });
    }, 0);
    return () => { live = false; clearTimeout(timer); };
  }, [attempt]);
  const check = info && toolChecks(info, preferred);
  const loading = !info && !error;

  return <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto bg-bg p-6"
    onKeyDown={e => { if (e.key === "Escape") onClose?.(); }} data-testid="first-project">
    {onClose && <IconButton label="Close new chat" className="absolute right-4 top-4" onClick={onClose} />}
    <div className="m-auto w-full max-w-[540px]">
      <OrbitMark size={44} />
      <h1 className="mt-4 text-xl font-semibold tracking-tight">Add your first project</h1>
      <p className="mt-1 text-dim">Choose a local Git repository. You’ll need Claude Code or Codex to run a task.</p>
      <div className="mt-6 flex items-center justify-between">
        <h2 className="font-medium">Local tools</h2>
        <Button disabled={loading || adding} onClick={() => { setInfo(undefined); setError(""); setAttempt(n => n + 1); }}>
          <RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />{loading ? "Checking…" : "Check again"}
        </Button>
      </div>
      <div aria-live="polite" aria-busy={loading} className="mt-2 border-y border-line">
        {error && <p role="alert" className="py-3 text-bad">Couldn’t check local tools. {error} Try again or add a repository manually.</p>}
        {check?.rows.map(row => <div key={row.key} data-tool={row.key} className="flex items-start gap-3 border-b border-line py-3 last:border-0">
          {row.version ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-warn" />}
          <div className="min-w-0 flex-1">
            <div className="flex justify-between gap-4">
              <span>{row.label}{row.key === "gh" && <span className="ml-2 text-dim">Optional</span>}</span>
              <span title={row.path ?? undefined} className={row.version ? "font-mono text-xs text-dim" : "text-warn"}>
                {row.version ?? (row.path ? "Version unavailable" : "Missing")}
              </span>
            </div>
            {!row.version && <p className="mt-1 text-dim">{row.fix}</p>}
          </div>
        </div>)}
      </div>
      <div className="mt-5 flex items-center justify-between gap-4">
        <p className="text-dim">{check?.canAdd === false ? "Install Git before adding a project." : check?.agent === null ? "Install an agent before starting a local task." : "Next, describe your first task."}</p>
        <Button variant="primary" className="shrink-0" disabled={adding || loading || check?.canAdd === false} onClick={async () => {
          setAdding(true);
          const repo = await pickRepo();
          if (repo) onAdd(repo.id, check?.agent ?? null);
          setAdding(false);
        }}><FolderPlus className="size-4" />Add project</Button>
      </div>
    </div>
  </main>;
}
