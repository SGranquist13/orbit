import { Check, Eye } from "lucide-react";
import { api, type Workspace } from "../../lib/ipc";
import { menuRow } from "../../lib/menuRow";
import { useApp } from "../../stores/app";

/** Pair mode: a row in the plus menu, and a named chip in the action row while it is on. */
export function PairChip({ ws, row }: { ws: Workspace; row?: boolean }) {
  const settings = useApp(s => s.settings);
  const on = settings?.pairWorkspaces[ws.id] ?? settings?.pairDefault ?? false;
  if (!row && !on) return null;
  const toggle = () => void api.setPair(ws.id, !on).then(settings => useApp.setState({ settings })).catch(e => useApp.getState().setError(String(e)));
  return (
    <button type="button" data-pair-toggle aria-pressed={on} title="A second agent watches and leaves notes (pair mode)" onClick={toggle}
      className={row ? menuRow : "flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-fg px-2.5 text-[13px] font-medium text-bg"}>
      <Eye className={row ? "size-4 shrink-0 text-mute" : "size-4"} />
      <span className={row ? "flex-1" : "@max-[560px]:sr-only"}>{row ? "Pair mode" : "Pair"}</span>
      {row && on && <Check className="size-4" />}
    </button>
  );
}
