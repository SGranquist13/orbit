import { useEffect, useMemo } from "react";
import { mergeOrder } from "../lib/forecast";
import { diffTotals, useApp } from "../stores/app";
import { cn } from "./ui";

/** Inbox > All: which live workspaces will conflict, on which files, and the order to merge them in. */
export function Conflicts() {
  const forecast = useApp((s) => s.forecast);
  const workspaces = useApp((s) => s.workspaces);
  const repos = useApp((s) => s.repos);
  const prs = useApp((s) => s.prs);
  const changes = useApp((s) => s.changes);
  useEffect(() => {
    void useApp.getState().refreshForecast();
    const t = window.setInterval(() => void useApp.getState().refreshForecast(), 60_000);
    return () => clearInterval(t);
  }, []);
  const name = (id: string) => workspaces.find((w) => w.id === id)?.name ?? id;
  const groups = useMemo(() => {
    const byRepo = new Map<string, Set<string>>();
    for (const p of forecast) {
      const repoId = workspaces.find((w) => w.id === p.a)?.repoId;
      if (!repoId) continue;
      const set = byRepo.get(repoId) ?? new Set<string>();
      set.add(p.a).add(p.b);
      byRepo.set(repoId, set);
    }
    return [...byRepo].map(([repoId, ids]) => ({
      repoId,
      order: mergeOrder(
        [...ids].map((id) => {
          const t = diffTotals(changes[id]);
          return { id, name: name(id), pr: prs[id], size: t.additions + t.deletions };
        }),
        forecast,
      ),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forecast, workspaces, prs, changes]);
  if (forecast.length === 0) return null;

  return (
    <section data-testid="conflicts" className="mx-auto max-w-[880px] px-6 pt-4">
      <h2 className="px-4 pb-1.5 text-[12px] font-normal text-mute">Conflicts</h2>
      <ul className="space-y-1">
        {forecast.map((p) => {
          const real = p.conflict && p.exact;
          const files = real ? p.conflictFiles : p.files;
          return (
            <li key={`${p.a}:${p.b}`} data-conflict={real ? "yes" : "no"} className="rounded-[14px] px-4 py-2.5 hover:bg-panel">
              <div className="flex items-center gap-2.5 text-[13px] font-medium">
                <span className={cn("size-1.5 shrink-0 rounded-full", real ? "bg-bad" : p.conflict ? "bg-fg" : "bg-line-strong")} />
                <span className="truncate">{name(p.a)}</span>
                <span className="text-mute">and</span>
                <span className="truncate">{name(p.b)}</span>
                <span className={cn("ml-auto shrink-0 text-[11.5px]", real ? "text-bad" : p.conflict ? "text-fg" : "text-mute")}>
                  {real ? "Will conflict" : p.conflict ? "May conflict" : "Same files, merge cleanly"}
                </span>
              </div>
              <p className="mt-0.5 truncate pl-4 text-[12px] text-mute" title={files.join(", ")}>
                {files.slice(0, 4).join(", ")}
                {files.length > 4 ? ` +${files.length - 4}` : ""}
              </p>
            </li>
          );
        })}
      </ul>
      {groups.map((g) => (
        <div key={g.repoId} className="mt-3 px-4" data-testid="merge-order">
          <p className="pb-1 text-[12px] text-mute">Suggested merge order{groups.length > 1 ? ` · ${repos.find((r) => r.id === g.repoId)?.name ?? ""}` : ""}</p>
          <ol className="space-y-0.5 text-[12.5px]">
            {g.order.map((o, i) => (
              <li key={o.workspaceId} className="flex gap-2">
                <span className="w-4 shrink-0 tabular-nums text-mute">{i + 1}</span>
                <button className="truncate font-medium text-dim hover:text-fg" onClick={() => useApp.getState().select(o.workspaceId)}>
                  {name(o.workspaceId)}
                </button>
                <span className="truncate text-mute">{o.reason}</span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
