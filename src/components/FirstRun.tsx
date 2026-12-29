// First run: a welcome, three short steps, then one setup page. Skip goes straight to setup, where the
// access choice is made. It can be replayed from Settings > About or the palette.
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { rememberProject } from "../lib/drafts";
import type { Settings } from "../lib/ipc";
import { useApp } from "../stores/app";
import { OrbitHero } from "./OrbitHero";
import { ProjectButtons, ToolList, useTools } from "./SetupTools";
import { Button, StatusDot, WorkingMark, cn } from "./ui";

const steps = [
  { title: "Every task gets its own copy of your code", body: "Agents can’t trip over each other, and your own files stay as they are until you say so.", art: CopiesArt },
  { title: "Run several at once, and see who needs you", body: "Each one shows whether it is working, done, or waiting for your answer.", art: AgentsArt },
  { title: "Check it, then ship it", body: "Read what changed, run your checks, and open a pull request when you are happy.", art: ShipArt },
];

type Access = "ask" | "edits" | "full";
const choices: readonly { id: Access; label: string; detail: string }[] = [
  { id: "ask", label: "Ask me first", detail: "Recommended. You approve force pushes, publishing and changes outside the project." },
  { id: "edits", label: "Edit without asking", detail: "Agents change project files and don’t stop to ask." },
  { id: "full", label: "Just do it", detail: "Any command, anywhere on this PC. Only for work you can easily restore." },
];

/** The choice the saved settings amount to; none when they were tuned by hand. */
function accessOf(s: Settings): Access | undefined {
  if (s.accessPending) return "ask";
  if (s.claudePermissionMode === "bypassPermissions" && s.codexSandbox === "danger-full-access") return "full";
  if (s.claudePermissionMode !== "acceptEdits" || s.codexSandbox !== "workspace-write") return undefined;
  return s.approvalsMode === "rules" ? "ask" : s.approvalsMode === "off" ? "edits" : undefined;
}

export function FirstRun() {
  // 0 is the welcome, 1 to 3 the steps, 4 setup.
  const [at, setAt] = useState(0);
  const setup = at > steps.length;
  const step = steps[at - 1];
  useEffect(() => {
    if (setup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "ArrowRight") setAt(n => n + 1);
      else if (e.key === "ArrowLeft") setAt(n => Math.max(0, n - 1));
      else if (e.key === "Escape") setAt(steps.length + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setup]);
  const skip = () => setAt(steps.length + 1);

  if (setup) return <Setup onBack={() => setAt(steps.length)} />;
  return (
    <main data-testid="first-run" data-step={at} className="relative flex h-full flex-col items-center justify-center overflow-y-auto bg-bg p-8">
      {!step ? (
        <div className="m-auto flex flex-col items-center text-center">
          <OrbitHero size={Math.round(Math.min(440, window.innerHeight * 0.46))} />
          <h1 className="text-[40px] font-semibold tracking-tight">Welcome to Orbit</h1>
          <p className="mt-3 max-w-[420px] text-[16px] leading-relaxed text-dim">Hand off work to several coding agents at once, and check it before it ships.</p>
          <Button autoFocus variant="primary" className="mt-6 h-11 rounded-full px-7 text-[14px]" onClick={() => setAt(1)}>Get started</Button>
          <Button className="mt-2" onClick={skip}>Skip</Button>
        </div>
      ) : (
        <div className="m-auto flex w-full max-w-[1040px] flex-wrap items-center justify-center gap-10">
          <div className="w-full max-w-[400px]">
            <Dots at={at - 1} />
            <h1 className="mt-6 text-[30px] font-semibold leading-tight tracking-tight">{step.title}</h1>
            <p className="mt-4 text-[15px] leading-relaxed text-dim">{step.body}</p>
            <div className="mt-7 flex items-center gap-2">
              <Button key={at} autoFocus variant="primary" className="h-10 rounded-full px-6" onClick={() => setAt(at + 1)}>Next</Button>
              <Button onClick={skip}>Skip</Button>
            </div>
          </div>
          <div key={at} aria-hidden className="relative h-[360px] w-[440px] shrink-0 max-[900px]:h-[260px] max-[900px]:scale-75">
            <step.art />
          </div>
        </div>
      )}
    </main>
  );
}

function Dots({ at }: { at: number }) {
  return (
    <div role="img" aria-label={`Step ${at + 1} of ${steps.length + 1}`} className="flex gap-1.5">
      {[...steps, null].map((_, i) => <span key={i} className={cn("h-1.5 rounded-full transition-all", i === at ? "w-6 bg-fg" : "w-1.5 bg-line-strong")} />)}
    </div>
  );
}

const float = (delay: number) => ({ animationDelay: `${delay}s` });
const card = "orbit-float absolute flex items-center gap-2.5 rounded-xl border border-line bg-raised px-4 py-2.5 text-[13px] shadow-pop";

function CopiesArt() {
  return <>
    <svg className="absolute inset-0 text-line-strong" viewBox="0 0 440 360" width="100%" height="100%" fill="none" stroke="currentColor">
      <ellipse cx="220" cy="180" rx="200" ry="112" /><ellipse cx="220" cy="180" rx="124" ry="64" />
    </svg>
    <div className="absolute inset-0 grid place-content-center justify-items-center gap-2">
      <div className="-mb-5 -mt-4"><OrbitHero size={128} /></div><span className="text-[13px] font-medium">Your project</span>
    </div>
    <div className={cn(card, "left-0 top-8")} style={float(0)}><WorkingMark />Fix onboarding crash</div>
    <div className={cn(card, "right-0 top-16")} style={float(-1.6)}><StatusDot status="done" />Billing webhooks</div>
    <div className={cn(card, "bottom-6 left-28")} style={float(-3.2)}><WorkingMark />Refactor sign-in</div>
  </>;
}

function AgentsArt() {
  const row = "orbit-float flex h-14 items-center gap-3 rounded-2xl bg-panel px-4 text-[14px]";
  return (
    <div className="flex h-full flex-col justify-center gap-3">
      <div className={row} style={float(0)}><WorkingMark />Write the tests<span className="ml-auto text-[12px] text-mute">Working</span></div>
      <div className={cn(row, "bg-raised shadow-pop")} style={float(-1.2)}><StatusDot status="idle" needsYou />Update the database
        <span className="ml-auto rounded-full bg-fg px-2.5 py-0.5 text-[12px] font-medium text-bg">Needs you</span></div>
      <div className={row} style={float(-2.4)}><WorkingMark />Tidy the settings page<span className="ml-auto text-[12px] text-mute">Working</span></div>
      <div className={row} style={float(-3.6)}><StatusDot status="done" />Fix the login bug<span className="ml-auto text-[12px] text-mute">Done</span></div>
    </div>
  );
}

function ShipArt() {
  return (
    <div className="flex h-full flex-col justify-center">
      <div className="orbit-float rounded-2xl bg-panel p-5" style={float(0)}>
        <p className="text-[14px] font-medium">Count every item in the cart</p>
        <div className="mt-3 space-y-1.5 rounded-lg bg-bg p-3 font-mono text-[12px]">
          <p className="text-bad">− sum + item.price</p>
          <p className="text-ok">+ sum + item.price * item.quantity</p>
        </div>
        <p className="mt-3 flex items-center gap-2 text-[13px] text-mute"><Check className="size-4 text-ok" />Checks passed</p>
        <span className="mt-4 inline-flex h-8 items-center rounded-lg bg-accent px-4 text-[13px] font-medium text-accent-fg">Ship</span>
      </div>
    </div>
  );
}

function Setup({ onBack }: { onBack: () => void }) {
  const settings = useApp(s => s.settings);
  const hasProject = useApp(s => s.repos.length > 0);
  const error = useApp(s => s.error);
  const tools = useTools(settings?.defaultAgent ?? "claude");
  const [saving, setSaving] = useState(false);
  const chosen = settings && accessOf(settings);

  /** False when it could not be saved; the reason is shown below. */
  const choose = async (id: Access) => {
    setSaving(true);
    await useApp.getState().updateSettings({
      accessPending: false, claudePermissionMode: id === "full" ? "bypassPermissions" : "acceptEdits",
      codexSandbox: id === "full" ? "danger-full-access" : "workspace-write", approvalsMode: id === "ask" ? "rules" : "off",
    });
    setSaving(false);
    return useApp.getState().settings?.accessPending === false;
  };
  // Going on without picking a card takes the highlighted, recommended one.
  const settle = async () => !useApp.getState().settings?.accessPending || choose("ask");
  const finish = () => useApp.setState({ welcomeOpen: false });
  const ready = tools.check?.canAdd && (["claude", "codex"] as const).some(a => tools.info?.[a].version && tools.auth[a] !== "signedOut");

  return (
    <main data-testid="first-run" data-step="setup" className="flex h-full flex-col overflow-y-auto bg-bg px-6 py-8 [@media(max-height:700px)]:py-3">
      <div className="m-auto w-full max-w-[640px]">
        <div className="[@media(max-height:700px)]:hidden"><Dots at={steps.length} /></div>
        <h1 className="mt-5 text-[30px] font-semibold tracking-tight [@media(max-height:700px)]:mt-0 [@media(max-height:700px)]:text-[24px]">Ready when you are</h1>
        <p className="mt-2 text-[15px] text-dim">
          {tools.loading ? "Looking for what Orbit needs." : ready ? "Everything Orbit needs is on this PC." : "Something is missing. You can fix it now or later."}
        </p>
        <div className="mt-5"><ToolList tools={tools} /></div>
        <h2 id="access-title" className="mt-4 text-[14px] font-semibold">When an agent wants to do something risky</h2>
        <div role="group" aria-labelledby="access-title" className="mt-3 grid gap-3 sm:grid-cols-3">
          {choices.map(c => (
            <button type="button" key={c.id} data-access-choice={c.id} aria-pressed={chosen === c.id} disabled={saving}
              autoFocus={c.id === "ask"} onClick={() => void choose(c.id)}
              className={cn("flex flex-col items-start justify-start rounded-2xl border p-4 text-left hover:bg-hover [@media(max-height:700px)]:p-2.5",
                chosen === c.id ? "border-fg bg-raised" : "border-line")}>
              <span className="text-[14px] font-medium">{c.label}</span>
              <span className="mt-1 text-[13px] leading-snug text-mute">{c.detail}</span>
            </button>
          ))}
        </div>
        {saving && <p role="status" className="mt-2 text-[13px] text-mute">Saving your choice…</p>}
        {error && <p role="alert" className="selectable mt-2 whitespace-pre-wrap break-words text-[13px] text-bad">{error}</p>}
        <div className="mt-7 flex flex-wrap items-center gap-3 [@media(max-height:700px)]:mt-3">
          {hasProject ? <>
            <Button variant="primary" className="h-11 rounded-full px-7 text-[14px]" disabled={saving}
              onClick={() => void settle().then(ok => { if (ok) finish(); })}>Done</Button>
          </> : <ProjectButtons gitMissing={tools.check?.canAdd === false} before={settle}
            onAdded={repo => { rememberProject(repo.id); finish(); }} />}
          <span className="flex-1" />
          <Button onClick={onBack}>Back</Button>
        </div>
      </div>
    </main>
  );
}
