import { Eye } from "lucide-react";
import { api, type Workspace } from "../../lib/ipc";
import { useApp } from "../../stores/app";

export function PairChip({ ws }: { ws: Workspace }) {
  const settings = useApp(s => s.settings);
  const on = settings?.pairWorkspaces[ws.id] ?? settings?.pairDefault ?? false;
  return <button data-pair-toggle aria-pressed={on} title="Toggle pair mode" onClick={() => void api.setPair(ws.id, !on).then(settings => useApp.setState({ settings })).catch(e => useApp.getState().setError(String(e)))} className={`inline-flex items-center gap-1.5 rounded-[4px] px-1.5 py-1 text-[12px] hover:bg-hover ${on ? "text-fg" : "text-mute"}`}><Eye className="size-3.5" />Pair{on && <span className="size-1.5 rounded-full bg-info" />}</button>;
}

