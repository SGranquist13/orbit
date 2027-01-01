// Pieces the Agent Toolbox views share.
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { toolboxApi, type AgentKind, type RunState } from "../../lib/ipc";
import { isTauri } from "../../lib/env";
import { errorDetail } from "../../lib/actionErrors";
import { ModelMenu } from "../ModelMenu";
import { stateLabel, stateTone } from "../../lib/toolbox/view";
import { useApp } from "../../stores/app";
import { usePrReview } from "../../stores/prReview";
import { Button, Dialog, agentLabel, cn } from "../ui";

// Fetched with the page, so a plan or finding never shows its raw markdown first.
const markdown = import("../MarkdownText");
const MarkdownText = lazy(() => markdown);

export const input =
  "w-full min-w-0 rounded-lg border border-transparent bg-raised px-2.5 py-1.5 text-[13px] text-fg placeholder:text-mute focus:border-line-strong disabled:opacity-50";
export const code = "font-mono text-[12px]";
export const quiet = "bg-hover text-fg hover:bg-line";

/** Model and file text is data: the app's markdown renderer, which never navigates the window. */
export function Md({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("prose-chat min-w-0 break-words [overflow-wrap:anywhere]", className)}>
      <Suspense fallback={<p className="whitespace-pre-wrap">{text}</p>}>
        <MarkdownText text={text} />
      </Suspense>
    </div>
  );
}

export function StateText({ state, shipping }: { state: RunState; shipping?: boolean }) {
  return (
    <span data-run-state={state} className={cn("inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium", shipping ? "text-run" : stateTone(state))}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {shipping ? "Opening a draft PR" : stateLabel[state]}
    </span>
  );
}

export function Heading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h3 className="text-[13px] font-semibold">{children}</h3>
      {aside && <span className="text-[12px] text-mute">{aside}</span>}
    </div>
  );
}

/** The line that opens a fold: the same chevron everywhere. */
export function Fold({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <summary className={cn("flex cursor-pointer list-none items-start gap-1 rounded [&::-webkit-details-marker]:hidden", className)}>
      <ChevronRight aria-hidden className="mt-[3px] size-3.5 shrink-0 text-mute [details[open]>summary>&]:rotate-90" />
      <span className="min-w-0">{children}</span>
    </summary>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1">
      <span className="block text-[12px] font-medium text-dim">{label}</span>
      {children}
      {hint && <span className="block text-[12px] text-mute">{hint}</span>}
    </label>
  );
}

/** Only Claude has connectors to leave out, so this is offered for a Claude implementer. */
export function ConnectedApps({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-[13px]">
      <input type="checkbox" className="mt-0.5 size-3.5 accent-[var(--accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Use my connected apps
        <span className="block text-[12px] text-mute">Lets the implementer use the connectors in your own Claude setup. Costs more tokens.</span>
      </span>
    </label>
  );
}

export function AgentModel({ label, agent, model, effort, onChange, inherit }: { label: string; agent: AgentKind | null; model: string | null; effort?: string | null; onChange: (agent: AgentKind | null, model: string | null, effort: string | null) => void; inherit?: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <label className="min-w-[150px] flex-1 space-y-1">
        <span className="block text-[12px] font-medium text-dim">{label} agent</span>
        <select className={input} value={agent ?? ""} onChange={(e) => onChange((e.target.value || null) as AgentKind | null, null, null)}>
          {inherit && <option value="">{inherit}</option>}
          {(["claude", "codex"] as const).map((a) => <option key={a} value={a}>{agentLabel[a]}</option>)}
        </select>
      </label>
      <div className="min-w-[150px] flex-1 space-y-1">
        <span className="block text-[12px] font-medium text-dim">{label} model</span>
        {agent ? (
          <ModelMenu aria-label={`${label} model`} agent={agent} model={model ?? ""} effort={effort ?? ""} defaultName="The agent's default"
            onChange={(m, e) => onChange(agent, m || null, e || null)} className={cn(input, "justify-between")} />
        ) : (
          <input aria-label={`${label} model`} className={input} value={model ?? ""} placeholder="Default" onChange={(e) => onChange(agent, e.target.value || null, effort ?? null)} />
        )}
      </div>
    </div>
  );
}

/** A button for one async action: busy while it runs, so it cannot be sent twice. */
export function ActionButton({ busy, busyLabel, children, disabled, ...props }: React.ComponentProps<typeof Button> & { busy: boolean; busyLabel: string }) {
  return (
    <Button {...props} disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy ? busyLabel : children}
    </Button>
  );
}

/** Runs one async piece of local work at a time and keeps its error. */
export function useAction() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const running = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const run = async (label: string, work: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(label);
    setError("");
    try {
      await work();
      return true;
    } catch (e) {
      if (alive.current) setError(errorDetail(e));
      return false;
    } finally {
      running.current = false;
      if (alive.current) setBusy("");
    }
  };
  return { busy, error, run, setError };
}

export function Problem({ children, tone = "bad" }: { children: ReactNode; tone?: "bad" | "warn" }) {
  return (
    <div role="alert" className="flex items-start gap-2.5 rounded-2xl bg-panel px-4 py-3 text-[13px]">
      <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", tone === "bad" ? "bg-bad" : "bg-fg")} />
      <div className="selectable min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode; wide?: boolean }) {
  return (
    <Dialog aria-label={title} className="fixed inset-0 z-[80] grid place-items-center bg-overlay p-6" onDismiss={onClose}>
      <section className={cn("flex max-h-full w-full flex-col rounded-2xl bg-raised text-[13px] shadow-pop", wide ? "max-w-[680px]" : "max-w-[520px]")}>
        <h2 className="shrink-0 px-5 pb-2 pt-4 text-[15px] font-semibold">{title}</h2>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-3">{children}</div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 py-3">{footer}</div>
      </section>
    </Dialog>
  );
}

/** Copies, and says so on the button. */
export function CopyButton({ text, label, ...props }: { text: () => string | Promise<string>; label: string } & React.ComponentProps<typeof Button>) {
  const [copied, setCopied] = useState(false);
  const { busy, run } = useAction();
  return (
    <ActionButton
      {...props}
      busy={!!busy}
      busyLabel="Copying…"
      onClick={() => void run("copy", async () => {
        await navigator.clipboard.writeText(await text());
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      }).then((ok) => { if (!ok) useApp.getState().setError("Couldn’t copy to the clipboard. Check clipboard access and try again."); })}
    >
      {copied ? "Copied" : label}
    </ActionButton>
  );
}

/** Asks where to save the text. In the browser mock it is a download. */
export async function saveText(name: string, text: string) {
  if (isTauri()) return void (await toolboxApi.saveText(name, text));
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const openChat = (workspaceId: string) => useApp.getState().select(workspaceId);

export function openDiff(workspaceId: string) {
  useApp.getState().setView("review");
  void usePrReview.getState().open({ kind: "local", workspaceId });
}
