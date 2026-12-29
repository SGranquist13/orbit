import { Advanced } from "./controls";
import { Container, LoaderCircle, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { confirmAction } from "../../lib/confirm";
import { api, type Target, type TargetInput, type TargetTest } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { useTargets } from "../../stores/targets";
import { Button } from "../ui";
import { Dot, Row, Segmented } from "./controls";

const input = "h-7 min-w-0 rounded-lg border-[1.5px] border-line-strong bg-raised px-2 text-[12px] font-medium text-fg placeholder:text-mute focus:border-fg focus:outline-none";

const EMPTY: TargetInput = { kind: "ssh", name: "", sshHost: "", sshPort: null, dockerImage: "", remoteRoot: "~/orbit" };

function detail(t: Target) {
  return t.kind === "ssh"
    ? `${t.sshHost}${t.sshPort ? `:${t.sshPort}` : ""}  ·  ${t.remoteRoot}`
    : `${t.dockerImage}  ·  one container per workspace`;
}

function TargetForm({ initial, onSave, onCancel }: { initial: TargetInput; onSave: (t: TargetInput) => Promise<void>; onCancel: () => void }) {
  const [f, setF] = useState<TargetInput>(initial);
  const [busy, setBusy] = useState(false);
  const editing = initial.name !== "";
  const set = (patch: Partial<TargetInput>) => setF((x) => ({ ...x, ...patch }));
  const ready = f.name.trim() !== "" && (f.kind === "ssh" ? !!f.sshHost?.trim() && !!f.remoteRoot?.trim() : !!f.dockerImage?.trim());
  return (
    <div data-testid="target-form" className="space-y-2.5  py-3">
      {!editing && (
        <Segmented
          label="Kind"
          value={f.kind}
          options={[
            { value: "ssh", label: "SSH host" },
            { value: "docker", label: "Docker sandbox" },
          ]}
          onChange={(kind) => set({ kind, remoteRoot: kind === "ssh" ? "~/orbit" : "" })}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <input aria-label="Target name" data-field="name" className={`${input} w-40`} placeholder="Name" value={f.name} onChange={(e) => set({ name: e.target.value })} />
        {f.kind === "ssh" ? (
          <>
            <input aria-label="SSH host" data-field="sshHost" className={`${input} w-56`} placeholder="devbox or user@host" value={f.sshHost ?? ""} onChange={(e) => set({ sshHost: e.target.value })} />
            <input
              aria-label="SSH port"
              className={`${input} w-20`}
              placeholder="Port"
              inputMode="numeric"
              value={f.sshPort ?? ""}
              onChange={(e) => set({ sshPort: e.target.value.trim() === "" ? null : Number(e.target.value.replace(/\D/g, "")) || null })}
            />
            <input aria-label="Folder on the host" data-field="remoteRoot" className={`${input} w-48`} placeholder="~/orbit" value={f.remoteRoot ?? ""} onChange={(e) => set({ remoteRoot: e.target.value })} />
          </>
        ) : (
          <>
            <input aria-label="Docker image" data-field="dockerImage" className={`${input} w-64`} placeholder="image, e.g. node:22" value={f.dockerImage ?? ""} onChange={(e) => set({ dockerImage: e.target.value })} />
            <input aria-label="Folder in the container" className={`${input} w-40`} placeholder="/work" value={f.remoteRoot ?? ""} onChange={(e) => set({ remoteRoot: e.target.value })} />
          </>
        )}
      </div>
      <p className="text-[11.5px] leading-relaxed text-mute">
        {f.kind === "ssh"
          ? "The host must work without prompts (ssh -o BatchMode=yes), with git installed and your own sign-in to Claude Code or Codex. Repositories are cloned under the folder from each repo's origin."
          : "The image needs git and a signed-in Claude Code or Codex (bake credentials into your image; Orbit never copies them). Your repo is mounted read-only and cloned into the container."}
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          disabled={!ready || busy}
          onClick={() => {
            setBusy(true);
            void onSave(f).finally(() => setBusy(false));
          }}
        >
          {editing ? "Save" : "Add target"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function Remote() {
  const targets = useTargets((s) => s.targets);
  const [editing, setEditing] = useState<Target | "new" | null>(null);
  const [results, setResults] = useState<Record<string, TargetTest | "testing">>({});
  const setError = useApp.getState().setError;
  useEffect(() => {
    void useTargets.getState().load();
  }, []);

  const refresh = async () => useTargets.getState().set(await api.listTargets());

  const save = async (input: TargetInput) => {
    try {
      await api.saveTarget(input, editing && editing !== "new" ? editing.id : null);
      await refresh();
      setEditing(null);
    } catch (e) {
      setError(String(e));
    }
  };
  const test = async (t: Target) => {
    setResults((r) => ({ ...r, [t.id]: "testing" }));
    try {
      const out = await api.testTarget(t.id);
      setResults((r) => ({ ...r, [t.id]: out }));
    } catch (e) {
      setResults((r) => {
        const { [t.id]: _gone, ...rest } = r;
        return rest;
      });
      setError(String(e));
    }
  };
  const remove = async (t: Target) => {
    if (!(await confirmAction(`Remove the target "${t.name}"?`, "Remove"))) return;
    try {
      await api.deleteTarget(t.id);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <>
      <Row
        label="Remote and sandboxed workspaces"
        description="Preview. Run an agent over SSH or in Docker. Sign in there yourself: Orbit never copies credentials."
      >
        <Button variant="outline" data-testid="target-add" onClick={() => setEditing("new")}>
          Add target
        </Button>
      </Row>
      {editing === "new" && <TargetForm initial={EMPTY} onSave={save} onCancel={() => setEditing(null)} />}
      {targets.length === 0 && editing !== "new" && <p className="py-3 text-[13px] text-mute">No targets yet. New workspaces run on this PC.</p>}
      {targets.map((t) =>
        editing !== "new" && editing?.id === t.id ? (
          <TargetForm key={t.id} initial={{ kind: t.kind, name: t.name, sshHost: t.sshHost, sshPort: t.sshPort, dockerImage: t.dockerImage, remoteRoot: t.remoteRoot }} onSave={save} onCancel={() => setEditing(null)} />
        ) : (
          <div key={t.id} data-target={t.name} className=" py-3">
            <div className="flex items-center gap-3">
              {t.kind === "ssh" ? <Server className="size-4 shrink-0 text-mute" /> : <Container className="size-4 shrink-0 text-mute" />}
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium">{t.name}</div>
                <div className="selectable truncate text-[11.5px] text-mute">{detail(t)}</div>
              </div>
              <Button variant="outline" disabled={results[t.id] === "testing"} onClick={() => void test(t)}>
                {results[t.id] === "testing" ? <LoaderCircle className="size-3.5 animate-spin" /> : null} Test
              </Button>
              <Button variant="ghost" onClick={() => setEditing(t)}>
                Edit
              </Button>
              <Button variant="ghost" onClick={() => void remove(t)}>
                Remove
              </Button>
            </div>
            <TestResult result={results[t.id]} />
          </div>
        ),
      )}
      <Advanced label="What works on a target" hint="Chat and Ship do; some tools stay on this PC">
        <p className="text-[13px] leading-relaxed text-mute">Chat, stop, resume, the changes list and Ship work on the target. The Code view, terminal, live preview and setup scripts stay on this PC. Auto-sync and turn checks skip remote chats.</p>
      </Advanced>
    </>
  );
}

function TestResult({ result }: { result: TargetTest | "testing" | undefined }) {
  if (!result || result === "testing") return null;
  const tools = [
    ["git", result.tools.git],
    ["Claude Code", result.tools.claude],
    ["Codex", result.tools.codex],
  ] as const;
  return (
    <div data-testid="target-test" className="mt-2 space-y-1 pl-7 text-[11.5px]">
      <div className="flex items-center gap-2 font-medium text-dim">
        <Dot tone={result.ok ? "ok" : "bad"} /> <span className="selectable">{result.message}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-mute">
        {tools.map(([name, version]) => (
          <span key={name} className="flex items-center gap-1.5">
            <Dot tone={version ? "ok" : "warn"} />
            {name}: {version ?? "not found"}
          </span>
        ))}
      </div>
    </div>
  );
}
