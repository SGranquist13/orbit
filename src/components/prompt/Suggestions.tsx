// Starting points under an empty box: the user's templates, or four of Orbit's own. A chip only fills the box.
import { ArrowUpCircle, BookOpen, Bug, FileText, FlaskConical, GitCompare } from "lucide-react";
import type { Template } from "../../lib/ipc";
import { chipLabel } from "../../lib/completion";
import { fill } from "../../lib/templates";

const tints = ["text-run", "text-ok", "text-info", "text-merged"];
const builtIn = [
  { id: "fix", name: "Fix a bug", text: "Fix this bug, and add a test that would have caught it: " },
  { id: "tests", name: "Write tests", text: "Write tests for " },
  { id: "explain", name: "Explain this code", text: "Explain how this code works, without changing it: " },
  { id: "review", name: "Review my changes", text: "Review my changes. Point out bugs, risks and anything missing before I ship." },
];
const icons = [[/review/i, GitCompare], [/test/i, FlaskConical], [/bug|fix|debug/i, Bug], [/upgrade|update|bump|depend/i, ArrowUpCircle], [/explain|document|docs/i, BookOpen]] as const;
const iconFor = (name: string) => icons.find(([word]) => word.test(name))?.[1] ?? FileText;

export function Suggestions({ templates, onPick }: { templates: readonly Template[]; onPick: (text: string, templateId?: string) => void }) {
  const own = templates.slice(0, 4).map((t) => ({ id: t.id, name: chipLabel(t.name), text: fill(t.body, {}, true), templateId: t.id as string | undefined }));
  const taken = new Set(own.map((t) => t.name.toLowerCase()));
  const items = [...own, ...builtIn.filter((b) => !taken.has(b.name.toLowerCase())).map((b) => ({ ...b, templateId: undefined }))].slice(0, 4);
  return (
    // One row that scrolls; the auto margins centre it while it fits.
    <div data-suggestions className="mx-auto mt-2 flex w-full max-w-[760px] shrink-0 overflow-x-auto p-0.5 [scrollbar-width:none]">
      <div className="mx-auto flex gap-2">
        {items.map((item, i) => {
          const Icon = iconFor(item.name);
          return (
          <button key={item.id} type="button" title={item.templateId ? `Template: ${item.name}` : item.text} onClick={() => onPick(item.text, item.templateId)}
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] border border-line bg-raised px-2.5 text-[12.5px] font-medium text-fg hover:border-line-strong hover:bg-hover">
            <Icon className={`size-3.5 ${tints[i]}`} />
            <span className="max-w-48 truncate">{item.name}</span>
          </button>
          );
        })}
      </div>
    </div>
  );
}
