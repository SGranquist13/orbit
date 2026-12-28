// The run list beside the monitor, or the start form.
import { useState } from "react";
import { Plus } from "lucide-react";
import { timeAgo } from "../../lib/attention";
import { needsUser, runTitle } from "../../lib/toolbox/view";
import { useApp } from "../../stores/app";
import { sortedRuns, useToolbox } from "../../stores/toolbox";
import { Button, Skeleton, cn } from "../ui";
import { RunMonitor } from "./RunMonitor";
import { StartForm } from "./StartForm";
import { Problem, StateText, input, quiet } from "./shared";

/** More than this and the list is narrowed by searching. */
const SHOWN = 100;

export function RunsTab() {
  const runs = useToolbox((s) => s.runs);
  const loaded = useToolbox((s) => s.loaded);
  const loadError = useToolbox((s) => s.loadError);
  const selected = useToolbox((s) => (s.selectedRun ? s.runs[s.selectedRun] : undefined));
  const repos = useApp((s) => s.repos);
  const [query, setQuery] = useState("");
  const all = sortedRuns(runs);
  const want = query.trim().toLowerCase();
  const found = want
    ? all.filter((r) => `${r.task} ${r.toolboxName} ${r.id} ${repos.find((x) => x.id === r.repoId)?.name ?? ""}`.toLowerCase().includes(want))
    : all;

  return (
    <div className="@container/runs flex min-h-0 flex-1">
      <aside aria-label="Runs" className="flex w-[232px] shrink-0 flex-col border-r border-line @max-[600px]/runs:w-[180px] @min-[1000px]/runs:w-[300px]">
        <div className="shrink-0 space-y-2 p-2">
          <Button className={cn(quiet, "w-full justify-center")} aria-pressed={!selected} onClick={() => useToolbox.getState().openRun(null)}><Plus className="size-3.5" />New run</Button>
          {all.length > 5 && <input type="search" aria-label="Search runs" placeholder="Search runs" className={input} value={query} onChange={(e) => setQuery(e.target.value)} />}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {loadError && <Problem>Couldn’t load runs. {loadError}{"\n"}<Button className={cn(quiet, "mt-2")} onClick={() => void useToolbox.getState().refresh()}>Retry</Button></Problem>}
          {!loaded && !loadError && <Skeleton label="Loading runs" />}
          {loaded && !all.length && <p className="px-2 py-4 text-center text-[12px] text-mute">No runs yet.</p>}
          {!!all.length && !found.length && <p className="px-2 py-4 text-center text-[12px] text-mute">No matching runs.</p>}
          <ul className="space-y-0.5">
            {found.slice(0, SHOWN).map((r) => (
              <li key={r.id}>
                <button type="button" data-run={r.id} aria-current={selected?.id === r.id || undefined} title={runTitle(r, 300)}
                  onClick={() => useToolbox.getState().openRun(r.id)}
                  className={cn("w-full rounded px-2 py-1.5 text-left hover:bg-hover", selected?.id === r.id && "bg-raised")}>
                  <span className={cn("line-clamp-2 text-[13px] [overflow-wrap:anywhere]", needsUser(r.state) && "font-medium")}>{runTitle(r)}</span>
                  <span className="mt-0.5 flex items-center gap-2">
                    <StateText state={r.state} shipping={r.shipping} />
                    <span className="min-w-0 flex-1 truncate text-right text-[11px] text-mute">{repos.find((x) => x.id === r.repoId)?.name ?? "Project removed"} · {timeAgo(r.updatedAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {found.length > SHOWN && <p className="px-2 py-2 text-[12px] text-mute">{found.length - SHOWN} more. Search to narrow the list.</p>}
        </div>
      </aside>
      {selected ? <RunMonitor key={selected.id} run={selected} /> : <StartForm />}
    </div>
  );
}
