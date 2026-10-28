import { Container, Server } from "lucide-react";
import { useEffect } from "react";
import { useTargets } from "../stores/targets";
import { cn } from "./ui";

/** Why a local-only button is off for a workspace that runs on a target. */
export const REMOTE_NOTE = "Not available for remote workspaces yet";

/** Server (ssh) or box (Docker) icon plus the target's name, for workspaces that do not run on this PC. */
export function TargetBadge({ targetId, compact, className }: { targetId: string | null; compact?: boolean; className?: string }) {
  const target = useTargets((s) => s.targets.find((t) => t.id === targetId));
  useEffect(() => {
    if (targetId) void useTargets.getState().load();
  }, [targetId]);
  if (!targetId) return null;
  const Icon = target?.kind === "docker" ? Container : Server;
  const name = target?.name ?? "Remote";
  if (compact) {
    return (
      <span data-target-badge={name} title={`Runs on ${name}`} className={cn("relative shrink-0 text-mute", className)}>
        <Icon className="size-3" />
      </span>
    );
  }
  return (
    <span data-target-badge={name} title={`Runs on ${name}`} className={cn("flex shrink-0 items-center gap-1 rounded-[3px] border border-line px-1.5 py-px text-[10.5px] font-medium text-mute", className)}>
      <Icon className="size-3" strokeWidth={2.5} />
      {name}
    </span>
  );
}
