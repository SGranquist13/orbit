// The toolboxes: yours and the built-in templates, beside the editor.
import { useEffect, useState } from "react";
import { Ellipsis, Plus } from "lucide-react";
import type { Toolbox } from "../../lib/ipc";
import { copyOf } from "../../lib/toolbox/draft";
import { useToolbox } from "../../stores/toolbox";
import { Button, Skeleton, cn, IconButton, Menu } from "../ui";
import { Editor } from "./Editor";
import { ImportDialog } from "./ImportDialog";
import { Problem, input, quiet } from "./shared";

export function LibraryTab() {
  const toolboxes = useToolbox((s) => s.toolboxes);
  const error = useToolbox((s) => s.toolboxesError);
  const editor = useToolbox((s) => s.editor);
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState(false);
  const [menu, setMenu] = useState(false);
  const ask = useToolbox((s) => s.ask);
  useEffect(() => void useToolbox.getState().loadToolboxes(), []);

  const found = toolboxes?.filter((t) => t.name.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const create = () => {
    const generic = toolboxes?.find((t) => t.id === "builtin:generic") ?? toolboxes?.[0];
    if (generic) void useToolbox.getState().edit(copyOf(generic, "New toolbox"));
  };
  useEffect(() => {
    if (!ask || (ask === "new" && !toolboxes)) return;
    useToolbox.setState({ ask: null });
    if (ask === "new") create();
    else setImporting(true);
  }, [ask, toolboxes]);
  const group = (label: string, list: Toolbox[]) => list.length > 0 && (
    <section aria-label={label}>
      <h3 className="px-2 pb-1 pt-2 text-[12px] text-mute">{label}</h3>
      <ul className="space-y-0.5">
        {list.map((t) => (
          <li key={t.id}>
            <button type="button" data-toolbox={t.id} title={t.name} aria-current={editor?.base.id === t.id || undefined} onClick={() => void useToolbox.getState().edit(t)}
              className={cn("flex min-h-8 w-full items-center rounded-lg px-2 py-1 text-left text-[13px] hover:bg-hover", editor?.base.id === t.id && "bg-hover font-medium")}>
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{t.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <div className="@container/library flex min-h-0 flex-1">
      <aside aria-label="Toolbox library" className="flex w-[200px] shrink-0 flex-col @min-[1000px]/library:w-[260px]">
        <div className="shrink-0 space-y-2 p-2">
          <div className="flex gap-1">
            <Button className={cn(quiet, "flex-1 justify-center")} disabled={!toolboxes} onClick={create}><Plus className="size-3.5" />New toolbox</Button>
            <div className="relative">
              <IconButton label="Library actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis className="size-4" /></IconButton>
              {menu && (
                <Menu aria-label="Library actions" onDismiss={() => setMenu(false)} className="absolute left-0 top-full z-20 mt-1 w-44 rounded-[14px] bg-raised p-1.5 shadow-pop">
                  <Button role="menuitem" className="w-full justify-start" onClick={() => { setMenu(false); setImporting(true); }}>Import YAML…</Button>
                </Menu>
              )}
            </div>
          </div>
          <input type="search" aria-label="Search toolboxes" placeholder="Search toolboxes" className={input} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {error && <Problem>{error}{"\n"}<Button className={cn(quiet, "mt-2")} onClick={() => void useToolbox.getState().loadToolboxes()}>Retry</Button></Problem>}
          {!toolboxes && !error && <Skeleton label="Loading toolboxes" />}
          {editor && !editor.base.id && <p aria-current className="rounded bg-raised px-2 py-1.5 text-[13px] font-medium">{editor.name || "New toolbox"} <span className="text-[12px] text-mute">not saved</span></p>}
          {group("Yours", found.filter((t) => !t.builtin))}
          {group("Templates", found.filter((t) => t.builtin))}
          {toolboxes && !found.length && <p className="px-2 py-4 text-center text-[12px] text-mute">No matching toolboxes.</p>}
        </div>
      </aside>
      {editor ? <Editor draft={editor} /> : (
        <div className="m-auto max-w-sm p-6 text-center text-[13px]">
          <p className="font-medium">Pick a toolbox</p>
          <p className="mt-1 text-mute">A toolbox says how a run plans, builds, tests and reviews. Start from a template and save your own copy.</p>
        </div>
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} onImported={async (t) => {
        await useToolbox.getState().loadToolboxes();
        await useToolbox.getState().edit(t);
      }} />}
    </div>
  );
}
