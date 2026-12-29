// Settings > Models: where Orbit's small background model calls run (Claude by default, or a local
// Ollama / OpenAI-compatible server). Coding agents are not affected, except the experimental toggle.
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, LOCAL_KEY_SERVER_CHANGED, type LocalStatus, type LocalTestResult, type Settings } from "../../lib/ipc";
import { Button } from "../ui";
import { Dot, Row, Segmented, Select, SubHeading, TextInput, Toggle, flash, save, useSettings } from "./controls";
import { useApp } from "../../stores/app";

/** Small instruct model that returned valid JSON in our tests, ~2 GB. */
const SUGGESTED_MODEL = "llama3.2:3b";

type TaskField = "modelPostmortem" | "modelDigest" | "modelPairReview" | "modelOrchestratePlan" | "modelGoalJudge" | "modelStackPlan" | "modelReleaseNotes" | "modelHandoffBrief" | "modelMemorySuggest" | "modelSuggestions" | "modelWorkspaceName" | "modelImprovePrompt" | "modelCommitMessage" | "modelRoutineSummary" | "modelPrDescription" | "modelTurnReport" | "modelVoiceTidy";

const TASKS: { field: TaskField; label: string; description: string; optional: boolean }[] = [
  { field: "modelOrchestratePlan", label: "Orchestrator plans", description: "Splits one request into independent parts for Claude and Codex, with dependencies and acceptance checks.", optional: false },
  { field: "modelPairReview", label: "Pair review", description: "Short warnings while the agent edits. Default uses Claude Haiku.", optional: true },
  { field: "modelGoalJudge", label: "Goal completion", description: "Confirms completion when a goal has no acceptance checks. Off trusts the agent DONE marker.", optional: true },
  { field: "modelStackPlan", label: "Stack plans", description: "Proposes how to split a large change into a stack of small PRs. An unusable answer falls back to one layer per folder.", optional: false },
  { field: "modelPostmortem", label: "Run postmortems", description: "Explains failure evidence and proposes lessons for repo memory.", optional: true },
  { field: "modelDigest", label: "Weekly digest summary", description: "Adds one factual paragraph to the weekly digest. Off by default.", optional: true },
  { field: "modelReleaseNotes", label: "Release notes", description: "Tidies the drafted changelog in the Release panel on request. Off keeps the notes exactly as drafted.", optional: true },
  { field: "modelHandoffBrief", label: "Session hand-off brief", description: "Preserves goals, decisions and remaining work when starting a fresh session.", optional: false },
  { field: "modelMemorySuggest", label: "Memory suggestions", description: "Durable notes proposed after substantial agent turns.", optional: true },
  { field: "modelSuggestions", label: "Inbox suggestions", description: "Next-prompt ideas on each inbox item.", optional: true },
  { field: "modelWorkspaceName", label: "Workspace names", description: "A short name from your first prompt. Off keeps the first line of the prompt.", optional: true },
  { field: "modelImprovePrompt", label: "Improve a prompt", description: "The wand in the prompt box, which rewrites your draft when you press it.", optional: true },
  { field: "modelCommitMessage", label: "Commit messages", description: "Save-point messages, when Settings > Git > Save-point messages is Written by a model.", optional: false },
  { field: "modelRoutineSummary", label: "Routine summaries", description: "The one-line summary of each routine run, and whether it had nothing to do.", optional: false },
  { field: "modelPrDescription", label: "PR description drafts", description: "Only used with a local model: on Ship, Orbit drafts the PR title and body from the diff and hands it to the agent as a starting point. At Default the agent writes the PR itself.", optional: false },
  { field: "modelTurnReport", label: "Turn reports", description: "The short report posted back to Slack when a task ends.", optional: false },
  { field: "modelVoiceTidy", label: "Voice tidy-up", description: "Turns dictated speech into a clean prompt: removes filler words, fixes punctuation and file names.", optional: true },
];

export function formatBytes(n: number): string {
  if (n <= 0) return "";
  const gb = n / 1e9;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

function useLocalStatus(deps: unknown[]) {
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setStatus(await api.localModelsStatus());
      setProblem("");
    } catch (e) {
      setStatus(null);
      setProblem("Couldn’t check local models. Check the server address and refresh. " + String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void refresh(), [refresh, ...deps]);
  return { status, loading, refresh, problem };
}

function describe(s: Settings, status: LocalStatus | null, loading: boolean): { tone: "ok" | "warn" | "bad"; text: string } {
  if (!status) return { tone: "warn", text: loading ? "Checking…" : "Status unavailable" };
  if (s.localProvider === "openai") {
    const o = status.openaiCompat;
    return o.reachable
      ? { tone: "ok", text: `Connected · ${o.models.length} ${o.models.length === 1 ? "model" : "models"}` }
      : { tone: "bad", text: `Not reachable at ${o.url}` };
  }
  const o = status.ollama;
  return o.running
    ? { tone: "ok", text: `Connected · Ollama ${o.version ?? ""} · ${o.models.length} ${o.models.length === 1 ? "model" : "models"}` }
    : { tone: "bad", text: "Not running" };
}

function ModelRow({ name, detail, backend }: { name: string; detail: string; backend: "ollama" | "openaiCompat" }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<LocalTestResult | null>(null);
  const test = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await api.testLocalModel(backend, name));
    } catch (e) {
      setResult({ ok: false, latencyMs: 0, output: null, error: String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-3 border-b border-line py-2 text-[12px]">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{name}</div>
        <div className="truncate text-[11.5px] tabular-nums text-mute">{detail}</div>
      </div>
      {result && (
        <span className="flex max-w-[260px] items-center gap-1.5 truncate text-[11.5px] font-medium tabular-nums text-dim" title={result.error ?? result.output ?? ""}>
          <Dot tone={result.ok ? "ok" : "bad"} />
          {result.ok ? `${(result.latencyMs / 1000).toFixed(1)} s` : (result.error ?? "Failed")}
        </span>
      )}
      <Button variant="outline" disabled={busy} onClick={() => void test()} aria-label={`Test ${name}`}>
        {busy && <LoaderCircle className="size-3.5 animate-spin" />}
        Test
      </Button>
    </div>
  );
}

/** The stored key is never sent back, so it can only be replaced or removed. */
function ApiKey({ saved, onSaved }: { saved: boolean; onSaved: () => void }) {
  const [replacing, setReplacing] = useState(false);
  const commit = (localApiKey: string) => void save({ localApiKey }).then(() => { setReplacing(false); onSaved(); });
  if (saved && !replacing) {
    return (
      <>
        <span className="text-[12px] font-medium text-dim">Saved</span>
        <Button variant="outline" aria-label="Replace API key" onClick={() => setReplacing(true)}>Replace</Button>
        <Button variant="outline" aria-label="Remove API key" onClick={() => commit("")}>Remove</Button>
      </>
    );
  }
  return (
    <>
      <TextInput label="API key" type="password" value="" placeholder={saved ? "New key" : "none"} onCommit={commit} />
      {saved && <Button variant="outline" onClick={() => setReplacing(false)}>Cancel</Button>}
    </>
  );
}

/** Shown beside the field when a server change is refused: enter the key again, or remove it. */
function KeyForNewServer({ onKey, onCancel }: { onKey: (localApiKey: string) => void; onCancel: () => void }) {
  const [key, setKey] = useState("");
  return (
    <form className="flex basis-full flex-wrap items-center justify-end gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim()) onKey(key); }}>
      <p role="alert" className="basis-full text-right text-[11.5px] text-bad">{LOCAL_KEY_SERVER_CHANGED}</p>
      <input aria-label="API key for the new server" type="password" autoComplete="off" autoFocus placeholder="Key for the new server" value={key} onChange={(e) => setKey(e.target.value)} className="h-7 w-[220px] max-w-full rounded-[4px] border-[1.5px] border-line-strong bg-raised px-2 text-[12px] placeholder:text-mute focus:border-fg focus:outline-none" />
      <Button type="submit" variant="outline" disabled={!key.trim()}>Change with key</Button>
      <Button type="button" variant="outline" onClick={() => onKey("")}>Remove key and change</Button>
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
    </form>
  );
}

export function Models() {
  const s = useSettings();
  const { status, loading, refresh, problem } = useLocalStatus([s?.localProvider, s?.localUrl, s?.localApiKeySet]);
  // A refused server change, kept so it can be retried with a key decision.
  const [held, setHeld] = useState<{ field: "localProvider" | "localUrl"; patch: Partial<Settings> } | null>(null);
  const [reset, setReset] = useState(0);
  if (!s) return null;
  // Not the store's optimistic update: a refusal must leave the typed URL in its field.
  const changeServer = async (field: "localProvider" | "localUrl", patch: Partial<Settings>) => {
    try {
      useApp.setState({ settings: await api.updateSettings(patch) });
      setHeld(null);
      flash([field]);
    } catch (e) {
      if (String(e).includes(LOCAL_KEY_SERVER_CHANGED)) setHeld({ field, patch });
      else useApp.getState().setError(`Couldn’t save settings. ${String(e)}`);
    }
  };
  const keyPrompt = (field: "localProvider" | "localUrl") => held?.field === field && (
    <KeyForNewServer
      onKey={(localApiKey) => void changeServer(field, { ...held.patch, localApiKey })}
      onCancel={() => { setHeld(null); setReset((n) => n + 1); }}
    />
  );
  const openai = s.localProvider === "openai";
  const state = describe(s, status, loading);
  const installed = openai ? (status?.openaiCompat.models ?? []) : (status?.ollama.models.map((m) => m.name) ?? []);
  const serverUp = openai ? !!status?.openaiCompat.reachable : !!status?.ollama.running;
  const defaultLocal = s.localDefaultModel || installed[0] || "";

  const optionsFor = (field: TaskField, optional: boolean) => {
    const current = s[field] ?? (field === "modelPostmortem" ? "default" : "off");
    const opts = [
      { value: "default", label: `Default (Claude ${field === "modelPairReview" ? "haiku" : s.suggestionModel})` },
      ...installed.map((m) => ({ value: `local:${m}`, label: `Local: ${m}` })),
    ];
    if (current.startsWith("local:") && !installed.includes(current.slice(6))) opts.push({ value: current, label: `Local: ${current.slice(6)} (unavailable)` });
    if (field === "modelPairReview") opts.push({ value: "haiku", label: "Claude Haiku" });
    if (optional) opts.push({ value: "off", label: "Off" });
    return opts;
  };

  const useLocalForAll = () => {
    if (!defaultLocal) return;
    const value = `local:${defaultLocal}`;
    void save({ localDefaultModel: defaultLocal, modelPairReview: value, modelSuggestions: value, modelWorkspaceName: value, modelImprovePrompt: value, modelCommitMessage: value, modelRoutineSummary: value, modelPrDescription: value, modelTurnReport: value, modelVoiceTidy: value, modelMemorySuggest: value, modelHandoffBrief: value });
  };

  return (
    <>
      <p className="py-3 text-[12px] leading-relaxed text-mute">
        Orbit makes small background calls around your agents, like inbox suggestions and commit messages. Run them on a local model and they are free and private, but slower and less accurate than Claude. Coding always stays on Claude or Codex.
      </p>

      <SubHeading>Local server</SubHeading>
      <div className="border-t border-line">
        <Row label="Provider" field="localProvider" description="Ollama, or any server with an OpenAI-compatible API (LM Studio, llama.cpp, vLLM).">
          <Segmented<"ollama" | "openai">
            label="Provider"
            value={s.localProvider}
            options={[
              { value: "ollama", label: "Ollama" },
              { value: "openai", label: "OpenAI-compatible" },
            ]}
            onChange={(v) => void changeServer("localProvider", { localProvider: v, localDefaultModel: "" })}
          />
          {keyPrompt("localProvider")}
        </Row>
        <Row label="URL" field="localUrl" description={`Leave empty for ${openai ? "http://localhost:1234" : "http://localhost:11434"}.`}>
          <TextInput key={reset} label="Server URL" value={s.localUrl} placeholder={openai ? "http://localhost:1234" : "http://localhost:11434"} onCommit={(v) => void changeServer("localUrl", { localUrl: v })} />
          {keyPrompt("localUrl")}
        </Row>
        {openai && (
          <Row label="API key" field="localApiKey" description="Optional. Stored in Orbit's settings database and sent only to this server.">
            <ApiKey saved={s.localApiKeySet} onSaved={() => void refresh()} />
          </Row>
        )}
        <Row label="Timeout" field="localTimeoutSecs" description="After this, a task falls back to its default (or is skipped). The first call after loading a model is slowest.">
          <Select<string>
            label="Timeout"
            value={String(s.localTimeoutSecs)}
            options={[15, 30, 60, 120, 300].map((n) => ({ value: String(n), label: `${n} seconds` }))}
            onChange={(v) => void save({ localTimeoutSecs: Number(v) })}
            className="tabular-nums"
          />
        </Row>
        <Row label="Status" description={problem ? <span role="alert" className="break-words text-bad">{problem}</span> : status?.lastErrors[openai ? "openaiCompat" : "ollama"] ? `Last problem: ${status.lastErrors[openai ? "openaiCompat" : "ollama"]}` : undefined}>
          <span className="flex items-center gap-2 text-[12px] font-medium text-dim">
            <Dot tone={state.tone} /> {state.text}
          </span>
          <Button variant="outline" disabled={loading} onClick={() => void refresh()}>
            <RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} /> Refresh
          </Button>
        </Row>
      </div>

      {serverUp ? (
        <>
          <SubHeading>Installed models</SubHeading>
          <div className="border-t border-line">
            {installed.length === 0 && <p className="border-b border-line py-3 text-[11.5px] text-mute">No models yet. Try <code>ollama pull {SUGGESTED_MODEL}</code>.</p>}
            {!openai &&
              status?.ollama.models.map((m) => (
                <ModelRow
                  key={m.name}
                  name={m.name}
                  backend="ollama"
                  detail={[formatBytes(m.sizeBytes), m.parameterSize && `${m.parameterSize} params`, m.quantization].filter(Boolean).join(" · ")}
                />
              ))}
            {openai && status?.openaiCompat.models.map((m) => <ModelRow key={m} name={m} backend="openaiCompat" detail="" />)}
          </div>
        </>
      ) : (
        status && (
          <p className="border-b border-line py-3 text-[11.5px] leading-relaxed text-mute">
            {openai ? "Start your server and check the URL above." : <>Install Ollama, then run <code>ollama pull {SUGGESTED_MODEL}</code> (about 2 GB).</>}
          </p>
        )
      )}

      <SubHeading>Model per task</SubHeading>
      <div className="border-t border-line">
        <Row label="Default Claude model" field="suggestionModel" description="Used by tasks set to Default, except Pair review which always uses Haiku. Required tasks fall back here when a local model fails.">
          <Segmented<"haiku" | "sonnet">
            label="Default Claude model"
            value={s.suggestionModel}
            options={[
              { value: "haiku", label: "Haiku" },
              { value: "sonnet", label: "Sonnet" },
            ]}
            onChange={(v) => void save({ suggestionModel: v })}
          />
        </Row>
        {TASKS.map((t) => (
          <Row key={t.field} label={t.label} field={t.field} description={t.description}>
            <Select<string> label={t.label} value={s[t.field] ?? (t.field === "modelPostmortem" ? "default" : "off")} options={optionsFor(t.field, t.optional)} onChange={(v) => void save({ [t.field]: v })} className="min-w-[220px]" />
          </Row>
        ))}
        <Row label="Use local for all utility tasks" description="Points every task above at one local model. You can still change them one by one.">
          <Select<string>
            label="Local model for all tasks"
            value={defaultLocal}
            options={installed.length ? installed.map((m) => ({ value: m, label: m })) : [{ value: "", label: "No local models" }]}
            onChange={(v) => void save({ localDefaultModel: v })}
          />
          <Button variant="outline" disabled={!defaultLocal} onClick={useLocalForAll}>
            Apply
          </Button>
        </Row>
      </div>

      <SubHeading>Experimental</SubHeading>
      <div className="border-t border-line">
        <Row
          label="Run agents on local models"
          field="localAgents"
          description="Adds Local models to the model picker in New workspace, for both Claude Code and Codex, through Ollama only. Agents need tool use and a big context window: pick a tool-capable model and start Ollama with OLLAMA_CONTEXT_LENGTH=16384 or more. Small models often fail to call tools."
        >
          <Toggle label="Run agents on local models" checked={s.localAgents} onChange={(v) => void save({ localAgents: v })} />
        </Row>
      </div>
    </>
  );
}
