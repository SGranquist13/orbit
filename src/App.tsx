import { actionFailure, errorDetail, recoveryHint } from "./lib/actionErrors";
import { Button } from "./components/ui";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Postmortem } from "./components/Postmortem";
import { TrustDialog } from "./components/ProjectTrust";
import { ShareRun } from "./components/ShareRun";
import { X } from "lucide-react";
import { Suspense, lazy, useEffect, useState } from "react";
import { Chat } from "./components/Chat";
import { NewWorkspace } from "./components/NewWorkspace";
import { Palette } from "./components/Palette";
import { BulkBar } from "./components/BulkBar";
import { ReleasePanel } from "./components/ReleasePanel";
import { RightPanel } from "./components/RightPanel";
import { Sidebar } from "./components/Sidebar";
import { installKeybindings } from "./lib/keybindingRuntime";
import { VoiceSetup } from "./components/voice/VoiceSetup";
import { initVoice } from "./stores/voice";
import { useApp } from "./stores/app";
import { initMemory } from "./stores/memory";
import { useCode } from "./stores/code";
import { useToolbox } from "./stores/toolbox";
import { installDebugPaste } from "./lib/debugPaste";
import { reportProblem } from "./lib/reportProblem";

const CodeView = lazy(() => import("./components/code/CodeView").then((m) => ({ default: m.CodeView })));

// Heavy views load on first use so the main chunk stays small.
const Inbox = lazy(() => import("./components/Inbox").then((m) => ({ default: m.Inbox })));
const Issues = lazy(() => import("./components/Issues").then((m) => ({ default: m.Issues })));
const NewTicket = lazy(() => import("./components/Issues").then((m) => ({ default: m.NewTicket })));
const Packs = lazy(() => import("./components/Packs").then((m) => ({ default: m.Packs })));
const Settings = lazy(() => import("./components/Settings").then((m) => ({ default: m.Settings })));
const Memory = lazy(() => import("./components/Memory").then((m) => ({ default: m.Memory })));
const Routines = lazy(() => import("./components/Routines").then((m) => ({ default: m.Routines })));
const ReviewView = lazy(() => import("./components/review/ReviewView").then((m) => ({ default: m.ReviewView })));
const Board = lazy(() => import("./components/Board").then((m) => ({ default: m.Board })));
const ToolboxView = lazy(() => import("./components/toolbox/ToolboxView").then((m) => ({ default: m.ToolboxView })));
const Attempts = lazy(() => import("./components/Attempts").then((m) => ({ default: m.Attempts })));
const SimplifyPanel = lazy(() => import("./components/SimplifyPanel").then((m) => ({ default: m.SimplifyPanel })));

/** Quiet placeholder while a lazy view loads, and a message in its place if it cannot be shown. */
function Lazy({ name, children, fallback }: { name: string; children: React.ReactNode; fallback?: React.ReactNode }) {
  return <ErrorBoundary key={name} name={name}><Suspense fallback={fallback === undefined ? <main className="flex-1 bg-bg" /> : fallback}>{children}</Suspense></ErrorBoundary>;
}

function AccessChoice() {
  const [saving, setSaving] = useState(false);
  const error = useApp(s => s.error);
  return <main className="mx-auto flex h-full max-w-xl flex-col justify-center gap-3 overflow-y-auto p-6 text-[13px]">
    <h1 className="text-[15px] font-semibold">Choose agent access</h1>
    {([
      ["Ask before risky actions", "Agents can edit the workspace and pause for actions that match your approval rules.", false, true],
      ["Accept edits", "Agents can edit the workspace without asking for approval.", false, false],
      ["Full access", "Agents can run commands and change files outside the workspace without asking.", true, false],
    ] as const).map(([label, detail, full, ask]) =>
      <button disabled={saving} data-access-choice={full ? "full" : ask ? "ask" : "edits"} key={label} className="rounded-md bg-panel p-4 text-left hover:bg-hover focus-visible:outline-2" onClick={() => {
        setSaving(true);
        void useApp.getState().updateSettings({
          accessPending: false, claudePermissionMode: full ? "bypassPermissions" : "acceptEdits",
          codexSandbox: full ? "danger-full-access" : "workspace-write", approvalsMode: ask ? "rules" : "off",
        }).finally(() => setSaving(false));
      }}><strong className="font-medium">{label}</strong><span className="mt-1 block text-dim">{detail}</span></button>)}
    {saving && <p role="status">Saving your access choice…</p>}
    {error && <p role="alert" className="selectable whitespace-pre-wrap break-words text-bad">{error}</p>}
  </main>;
}

export default function App() {
  const pending = useApp(s => s.settings?.accessPending);
  const settingsError = useApp(s => s.settingsError);
  const [startupError, setStartupError] = useState("");
  const ws = useApp((s) => s.workspaces.find((w) => w.id === s.selectedId));
  const newOpen = useApp((s) => s.newWorkspaceOpen);
  const paletteOpen = useApp((s) => s.paletteOpen);
  const ticketOpen = useApp((s) => s.ticketOpen);
  const view = useApp((s) => s.view);
  const [codeLoaded, setCodeLoaded] = useState(view === "code");
  useEffect(() => { if (view === "code") setCodeLoaded(true); }, [view]);
  const shipOpen = useApp((s) => s.shipOpen);
  const simplifyOpen = useApp((s) => s.simplifyOpen);
  const focusMode = useApp((s) => s.focusMode);

  useEffect(() => {
    // Last resort for an event handler or native plugin that rejects outside an action boundary.
    const rejected = (event: PromiseRejectionEvent) => useApp.getState().setError(errorDetail(event.reason));
    const failed = (event: ErrorEvent) => useApp.getState().setError(errorDetail(event.error ?? event.message));
    window.addEventListener("unhandledrejection", rejected);
    window.addEventListener("error", failed);
    void initMemory();
    void useCode.getState().init();
    // The sidebar count and a run's chat need the runs from the start.
    void useToolbox.getState().init();
    useApp.getState().init().catch(e => setStartupError(errorDetail(e)));
    return () => {
      window.removeEventListener("unhandledrejection", rejected);
      window.removeEventListener("error", failed);
    };
  }, []);

  const [chordHint, setChordHint] = useState("");
  useEffect(() => pending === false ? installKeybindings(setChordHint) : undefined, [pending]);
  useEffect(() => initVoice(), []);
  useEffect(() => installDebugPaste(), []);

  if (startupError || (pending == null && settingsError)) {
    return <main className="mx-auto flex h-full max-w-lg flex-col items-start justify-center gap-4 p-6">
      <h1 className="text-base font-semibold">{startupError ? "Orbit couldn’t start" : "Couldn’t load your settings"}</h1>
      <p role="alert" className="selectable max-h-[50vh] w-full overflow-auto whitespace-pre-wrap break-words text-bad">
        {actionFailure("Check that Orbit can read your data folder.", startupError || settingsError,
          startupError ? "Reload Orbit to reconnect." : "Retry to load your saved settings.")}
      </p>
      <Button variant="primary" onClick={() => startupError ? location.reload() : void useApp.getState().loadSettings()}>
        {startupError ? "Reload Orbit" : "Retry"}
      </Button>
    </main>;
  }
  if (pending) return <AccessChoice />;
  if (pending == null) return <div role="status" className="grid h-full place-items-center text-dim">Loading settings…<ErrorToast /></div>;
  return (
    <div className="flex h-full">
      {!focusMode && <ErrorBoundary name="The sidebar"><Sidebar /></ErrorBoundary>}
      {(codeLoaded || view === "code") && (
        <div className={view === "code" && !newOpen ? "flex min-w-0 flex-1" : "hidden"}>
          <Lazy name="Code"><CodeView /></Lazy>
        </div>
      )}
      {newOpen ? <ErrorBoundary key="new" name="New chat"><NewWorkspace key="explicit" /></ErrorBoundary> : view === "code" ? null : view === "settings" ? (
        <Lazy name="Settings"><Settings /></Lazy>
      ) : view === "plugins" ? (
        <Lazy name="Plugins"><Packs /></Lazy>
      ) : view === "inbox" ? (
        <Lazy name="Inbox"><Inbox /></Lazy>
      ) : view === "issues" ? (
        <Lazy name="Issues"><Issues /></Lazy>
      ) : view === "memory" ? (
        <Lazy name="Memory"><Memory /></Lazy>
      ) : view === "routines" ? (
        <Lazy name="Routines"><Routines /></Lazy>
      ) : view === "review" ? (
        <Lazy name="Review"><ReviewView /></Lazy>
      ) : view === "board" || view === "control" ? (
        <Lazy name="Mission control"><Board /></Lazy>
      ) : view === "toolbox" ? (
        <Lazy name="Agent Toolbox"><ToolboxView /></Lazy>
      ) : view === "attempts" ? (
        <Lazy name="Attempts"><Attempts /></Lazy>
      ) : ws ? (
        <>
          <ErrorBoundary name="This chat" resetKey={ws.id}><Chat key={ws.id} ws={ws} /></ErrorBoundary>
          {simplifyOpen && !focusMode ? <Lazy name="Simplify" fallback={null}><SimplifyPanel key={`simplify-${ws.id}`} ws={ws} /></Lazy> : shipOpen && !focusMode && <ErrorBoundary name="The Ship panel" resetKey={ws.id}><RightPanel ws={ws} /></ErrorBoundary>}
        </>
      ) : (
        <ErrorBoundary key="start" name="New chat"><NewWorkspace key="start" /></ErrorBoundary>
      )}

      {paletteOpen && <ErrorBoundary quiet name="Search"><Palette /></ErrorBoundary>}
      <ErrorBoundary quiet name="The share dialog"><ShareRun /></ErrorBoundary>
      <ErrorBoundary quiet name="The trust dialog"><TrustDialog /></ErrorBoundary>
      <ErrorBoundary quiet name="The postmortem"><Postmortem /></ErrorBoundary>
      <ErrorBoundary quiet name="The release panel"><ReleasePanel /></ErrorBoundary>
      {ticketOpen && <Lazy name="New ticket" fallback={null}><NewTicket /></Lazy>}
      {chordHint && <div role="status" className="fixed bottom-2 left-2 z-[70] rounded-[4px] border border-line bg-raised px-3 py-2 font-sans text-[12px] text-mute">{chordHint}</div>}
      <ErrorBoundary quiet name="Voice setup"><VoiceSetup /></ErrorBoundary>
      <ErrorBoundary quiet name="The selection bar"><BulkBar /></ErrorBoundary>
      <ErrorToast />
    </div>
  );
}

function ErrorToast() {
  const error = useApp((s) => s.error);
  if (!error) return null;
  const hint = recoveryHint(error);
  return (
    <div role="alert" data-action-error className="fixed bottom-4 right-4 z-[120] flex w-[min(440px,calc(100vw-2rem))] items-start gap-3 rounded-[6px] border border-bad bg-raised px-3.5 py-3 shadow-hard">
      <div className="selectable min-w-0 flex-1 text-[13px]">
        <p className="max-h-[36vh] overflow-y-auto whitespace-pre-wrap break-words text-bad">{error}</p>
        {hint && <p className="mt-1.5 text-dim">{hint}</p>}
        {/* Orbit's own faults: an internal error, or a part of the window that could not be shown. */}
        {/^Orbit hit an internal error|^[^\n]* could not be shown\./.test(error) && (
          <Button variant="outline" className="mt-2" onClick={() => { useApp.getState().setError(null); reportProblem(error.split(". ")[0] + "."); }}>Report a problem</Button>
        )}
      </div>
      <button aria-label="Dismiss error" onClick={() => useApp.getState().setError(null)} className="grid size-6 shrink-0 place-items-center rounded text-mute hover:bg-hover hover:text-fg">
        <X className="size-3.5" />
      </button>
    </div>
  );
}
