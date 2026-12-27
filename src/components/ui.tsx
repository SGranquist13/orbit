import { useKeybindingLabels } from "../lib/useKeybinding";
import { Hexagon, Moon, Sun } from "lucide-react";
import { cn } from "../lib/cn";
import type { AgentKind, WorkspaceStatus } from "../lib/ipc";

import { resolvedTheme, useTheme } from "../lib/theme";

export { cn };

const statusColor: Record<WorkspaceStatus, string> = {
  idle: "bg-mute/50",
  running: "bg-run animate-pulse-dot",
  done: "bg-ok",
  error: "bg-bad",
};

/** Square "pixel" status marker. */
export function StatusDot({ status, unread }: { status: WorkspaceStatus; unread?: boolean }) {
  return (
    <span data-status={status} className="relative inline-flex size-2 shrink-0">
      <span className={cn("size-2", statusColor[status])} />
      {unread && <span data-unread className="absolute -right-1 -top-1 size-1.5 bg-info ring-2 ring-panel" />}
    </span>
  );
}

export function ClaudeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-3.5 text-accent", className)} fill="currentColor" aria-hidden>
      <path d="M12 2.5l1.6 6.2 5.6-3.2-3.2 5.6 6.2 1.6-6.2 1.6 3.2 5.6-5.6-3.2L12 22.9l-1.6-6.2-5.6 3.2 3.2-5.6-6.2-1.6 6.2-1.6-3.2-5.6 5.6 3.2z" />
    </svg>
  );
}

export function AgentIcon({ agent, className }: { agent: AgentKind; className?: string }) {
  return agent === "claude" ? (
    <ClaudeMark className={className} />
  ) : (
    <Hexagon className={cn("size-3.5 text-fg", className)} strokeWidth={2.25} />
  );
}

export const agentLabel: Record<AgentKind, string> = { claude: "Claude", codex: "Codex" };

export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="shrink-0 whitespace-nowrap rounded-[3px] border border-line-strong/70 bg-raised px-1 font-sans text-[10px] font-medium leading-4 text-mute">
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
  return (
    <button
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-[4px] px-2.5 text-[12px] font-medium transition-[background-color,color,box-shadow,transform] duration-100 disabled:pointer-events-none disabled:opacity-40",
        // Primary buttons sit on a hard shadow and press down into it; disabled ones go flat.
        variant === "primary" &&
          "bg-accent text-accent-fg shadow-hard-sm hover:brightness-110 active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:bg-hover disabled:text-mute disabled:opacity-100 disabled:shadow-none",
        variant === "ghost" && "text-dim hover:bg-hover hover:text-fg",
        variant === "outline" && "border-[1.5px] border-line-strong text-fg hover:bg-fg hover:text-bg",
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
      title={`Switch to ${dark ? "light" : "dark"} mode${keyLabel("workbench.theme") ? ` (${keyLabel("workbench.theme")})` : ""}`}
      className="grid size-7 place-items-center rounded-[4px] text-dim hover:bg-hover hover:text-fg"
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
