import { ArrowLeft, ArrowRight } from "lucide-react";
import { useApp } from "../stores/app";
import { canGo, go, useNavigation } from "../stores/navigation";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { cn } from "./ui";

export function BackForward({ stacked }: { stacked?: boolean }) {
  const keyLabel = useKeybindingLabels();
  const trail = useNavigation();
  // A chat that was archived is no longer a place to go back to.
  useApp(s => s.workspaces.length);
  return <div className={cn("flex", stacked && "flex-col")}>
    {([["Back", -1, ArrowLeft, "workbench.back"], ["Forward", 1, ArrowRight, "workbench.forward"]] as const).map(([label, step, Icon, id]) => {
      const key = keyLabel(id);
      return <button key={label} aria-label={label} title={label + (key ? ` (${key})` : "")} disabled={!canGo(trail, step)} onClick={() => go(step)}
        className="grid size-7 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-35">
        <Icon className="size-4" />
      </button>;
    })}
  </div>;
}
