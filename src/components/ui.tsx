import { useKeybindingLabels } from "../lib/useKeybinding";
import claudeLogo from "../assets/agents/claude.png";
import codexDark from "../assets/agents/codex-dark.png";
import codexLight from "../assets/agents/codex-light.png";
import { Moon, Sun } from "lucide-react";
import { cn } from "../lib/cn";
import { agentLabel, isCore } from "../lib/agents";
import type { AgentKind, WorkspaceStatus } from "../lib/ipc";

import { resolvedTheme, useTheme } from "../lib/theme";

import { fitOffset } from "../lib/fitOffset";
import { focusReturn } from "../lib/focusReturn";
import { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";

type SurfaceProps = React.HTMLAttributes<HTMLDivElement> & {
  onDismiss: () => void;
  ref?: React.Ref<HTMLDivElement>;
};

/** Each open surface's openers, nearest first, so a surface opened from it can inherit them. */
const openersOf = new WeakMap<Element, HTMLElement[]>();

function findOpeners(): HTMLElement[] {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return [];
  const surface = active.closest(".orbit-dialog, .orbit-popover");
  return [active, ...((surface && openersOf.get(surface)) ?? [])];
}

function Surface({ onDismiss, ref, onKeyDown, className, modal, ...props }: SurfaceProps & { modal?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [openers] = useState(findOpeners);
  useLayoutEffect(() => {
    const el = root.current!;
    openersOf.set(el, openers);
    const fit = () => {
      if (modal) return;
      el.style.translate = "none";
      const rect = el.getBoundingClientRect();
      const dx = fitOffset(rect.left, rect.right, innerWidth);
      const dy = fitOffset(rect.top, rect.bottom, innerHeight);
      el.style.translate = dx + "px " + dy + "px";
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    // A control that removes or disables itself drops focus to the page, where Esc and Tab no longer reach us.
    const keepFocus = new MutationObserver(() => {
      if (document.activeElement === document.body) el.focus({ preventScroll: true });
    });
    keepFocus.observe(el, { childList: true, subtree: true, attributeFilter: ["disabled"] });
    window.addEventListener("resize", fit);
    fit();
    if (!el.contains(document.activeElement)) (focusTargets(el)[0] ?? el).focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      keepFocus.disconnect();
      window.removeEventListener("resize", fit);
      queueMicrotask(() => {
        if (!el.isConnected && document.activeElement === document.body) focusReturn(openers)?.focus({ preventScroll: true });
      });
    };
  }, [modal, openers]);
  return <div {...props} tabIndex={-1} ref={node => {
    root.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }} className={cn(modal ? "orbit-dialog" : "orbit-popover", className)} onKeyDown={event => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      onDismiss();
    } else if (event.key === "Tab" || (props.role === "menu" && ["ArrowUp","ArrowDown"].includes(event.key))) {
      const items = focusTargets(event.currentTarget);
      const index = items.indexOf(document.activeElement as HTMLElement);
      const direction = event.shiftKey || event.key === "ArrowUp" ? -1 : 1;
      event.preventDefault();
      if (items.length) items[(index + direction + items.length) % items.length].focus();
    }
  }} />;
}

function focusTargets(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select, [tabindex], [contenteditable=true]"))
    .filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
}

export function Dialog(props: SurfaceProps) {
  return <Surface modal role="dialog" aria-modal="true" {...props} onMouseDown={event => {
    if (event.target === event.currentTarget) props.onDismiss();
    props.onMouseDown?.(event);
  }} />;
}
export function Popover(props: SurfaceProps) { return <Surface {...props} />; }
export function Menu(props: SurfaceProps) { return <Surface role="menu" {...props} />; }

export function Tooltip({ label, children }: { label: string; children: React.ReactNode }) {
  return <span title={label} className="inline-flex shrink-0">{children}</span>;
}
export function IconButton({ label, children, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <Tooltip label={label}><Button type="button" {...props} aria-label={label} className={cn("size-8 justify-center p-0", className)}>{children ?? <X className="size-4" />}</Button></Tooltip>;
}
export function Tabs<T extends string>({ value, options, labels, counts, onChange }: { value: T; options: readonly T[]; labels?: Partial<Record<T, string>>; counts?: Partial<Record<T, number>>; onChange: (next: T) => void }) {
  return <div className="inline-flex gap-1 rounded-[10px] bg-panel p-1">{options.map(option =>
    <Button key={option} aria-pressed={value === option} className={value === option ? "bg-raised text-fg shadow-hard-sm" : ""} onClick={() => onChange(option)} aria-label={option}>
      {labels?.[option] ?? option}{counts?.[option] != null && <span className="tabular-nums text-mute">{counts[option]}</span>}
    </Button>)}</div>;
}
export function ListRow({ className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={cn("flex min-h-8 w-full items-center gap-2 rounded px-2 text-left text-[13px] hover:bg-hover",className)} {...props} />;
}
export function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-md p-6 text-center text-[13px] text-dim">{children}</div>;
}
export function ErrorState({ children }: { children: React.ReactNode }) {
  return <div role="alert" className="break-words p-3 text-[13px] text-bad">{children}</div>;
}
export function Skeleton({ label }: { label: string }) {
  return <div role="status" className="h-6 rounded bg-hover motion-safe:animate-pulse"><span className="sr-only">{label}</span></div>;
}

export { cn };

/** Something is working: the same small planet everywhere. Size 14 in rows, 34 on the live card. */
export function WorkingMark({ size = 14, className }: { size?: number; className?: string }) {
  const large = size > 20;
  return (
    <svg data-working-mark aria-hidden width={size} height={size} viewBox="0 0 24 24" className={cn("shrink-0 text-run", className)}>
      {large && <circle cx="12" cy="12" r="3.6" fill="currentColor" />}
      <g className="orbit-turn">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".4" strokeWidth={large ? 1.4 : 2.4} />
        <circle cx="19.8" cy="7.6" r={large ? 2.4 : 4.4} fill="currentColor" />
      </g>
    </svg>
  );
}

const statusColor: Record<Exclude<WorkspaceStatus, "running">, string> = { idle: "bg-line-strong", done: "bg-ok", error: "bg-bad" };

/** What a chat is doing: the planet while it works, else a dot. `needsYou` is bright white; that is the one to look at. */
export function StatusDot({ status, unread, needsYou }: { status: WorkspaceStatus; unread?: boolean; needsYou?: boolean }) {
  return (
    <span data-status={status} data-unread={unread || undefined} className="inline-flex size-3.5 shrink-0 items-center justify-center">
      {status === "running" && !needsYou ? <WorkingMark /> : <span className={cn("size-2 rounded-full", needsYou ? "bg-fg" : status !== "running" && statusColor[status])} />}
    </span>
  );
}

/** The agents' own logos, as published. Never redrawn or recoloured. An agent Orbit has no logo file for gets its initial. */
export function AgentIcon({ agent, className }: { agent: AgentKind; className?: string }) {
  const css = cn("size-4 shrink-0 object-contain", className);
  if (!isCore(agent)) return (
    <span aria-hidden className={cn(css, "grid place-items-center rounded-[4px] bg-line text-[10px] font-semibold leading-none text-dim")}>{agentLabel[agent][0]}</span>
  );
  return agent === "claude" ? <img src={claudeLogo} alt="" className={css} /> : (
    <>
      <img src={codexDark} alt="" className={cn(css, "on-dark")} />
      <img src={codexLight} alt="" className={cn(css, "on-light")} />
    </>
  );
}

/** A calm block that asks for something or says what happened: a plain sentence, one line of why, then the buttons. */
export function Notice({ title, children, actions, icon, className, ...props }: { title: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode } & Omit<React.HTMLAttributes<HTMLDivElement>, "title">) {
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl bg-panel p-4", className)} {...props}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium text-fg [overflow-wrap:anywhere]">{title}</div>
        {children && <div className="mt-1 text-[13px] leading-relaxed text-mute [overflow-wrap:anywhere]">{children}</div>}
        {actions && <div className="mt-3 flex flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
    </div>
  );
}

/** The opening of a full page: one large plain sentence or name, and at most one line under it. */
export function PageTitle({ children, sub }: { children: React.ReactNode; sub?: React.ReactNode }) {
  return <div><h2 className="text-[24px] font-semibold tracking-tight">{children}</h2>{sub && <p className="mt-1 text-[14px] text-mute">{sub}</p>}</div>;
}

/** The bar on top of every page: its name, then its tabs, then its actions on the right. Same height and edges everywhere. */
export function PageHeader({ title, note, tabs, children }: { title: React.ReactNode; note?: React.ReactNode; tabs?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2" data-tauri-drag-region>
      <h1 className="min-w-0 truncate text-[15px] font-semibold">{title}{note && <span className="ml-2 text-[12px] font-normal text-mute">{note}</span>}</h1>
      {tabs}
      <div className="ml-auto flex min-w-0 grow flex-wrap items-center justify-end gap-2">{children}</div>
    </header>
  );
}

/** The column under it: 760px of content, centred in the space that is left, starting at the same height on every page.
 * With `scroll` it is also the pane that scrolls; the gutter on both sides keeps it centred either way. */
export function PageColumn({ children, className, scroll }: { children: React.ReactNode; className?: string; scroll?: boolean }) {
  const column = <div className={cn("mx-auto w-full max-w-[808px] px-6 pb-10 pt-6", className)}>{children}</div>;
  return scroll ? <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]">{column}</div> : column;
}

export { agentLabel };

export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="shrink-0 whitespace-nowrap rounded-md border border-line-strong/70 bg-raised px-1 font-sans text-[10px] font-medium leading-4 text-mute">
      {children}
    </kbd>
  );
}

export function DiffStat({ additions, deletions, className }: { additions: number; deletions: number; className?: string }) {
  if (!additions && !deletions) return null;
  return (
    <span className={cn(" text-[11px] font-medium tabular-nums", className)}>
      {additions > 0 && <span className="text-ok">+{additions}</span>}
      {deletions > 0 && <span className="ml-1 text-bad">−{deletions}</span>}
    </span>
  );
}

export function Button({
  variant = "ghost",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" }) {
  // Inside a form a plain button would submit it.
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40",
        // Retain legacy variant names while sharing the new button styles.
        variant === "primary" &&
          "bg-accent text-accent-fg hover:opacity-90 active:opacity-80 disabled:bg-hover disabled:text-mute disabled:opacity-100 disabled:shadow-none",
        variant === "ghost" && "text-dim hover:bg-hover hover:text-fg",
        variant === "outline" && "bg-hover text-fg hover:bg-line",
        className,
      )}
      {...props}
    />
  );
}

/** Dark/light toggle. */
export function ThemeToggle() {
  const keyLabel = useKeybindingLabels();
  const toggle = useTheme((s) => s.toggle);
  useTheme((s) => s.mode); // re-render on mode change
  const dark = resolvedTheme() === "dark";
  return (
    <button
      onClick={toggle}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={`Switch to ${dark ? "light" : "dark"} mode${keyLabel("workbench.theme") ? ` (${keyLabel("workbench.theme")})` : ""}`}
      className="grid size-7 place-items-center rounded-lg text-dim hover:bg-hover hover:text-fg"
    >
      {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
    </button>
  );
}

/** Simplified silhouette for small sizes, with a clear gap across the disk. */
export function OrbitMark({ size, className }: { size: number; className?: string }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 32 32" className={cn("shrink-0 text-fg", className)} fill="currentColor">
      <g transform="rotate(-23 16 16)">
        <path d="M6 16a10 10 0 0 1 20 0c-4 1.9-16 1.9-20 0Zm1 4c4 1.2 14 1.2 18 0a10 10 0 0 1-18 0Z" />
        <path d="M8 12C-5 14 0 20 16 20s21-6 8-8v1.5c8 1.7 6 4.9-8 4.9S0 15.2 8 13.5Z" />
      </g>
    </svg>
  );
}
