// Starting points under an empty box: the user's templates, or four of Orbit's own. A chip only fills the box.
import type { Template } from "../../lib/ipc";
import { chipLabel } from "../../lib/completion";
import { draftText } from "../../lib/templates";

const builtIn = [
  { id: "fix", name: "Fix a bug", text: "Fix this bug, and add a test that would have caught it: " },
  { id: "tests", name: "Write tests", text: "Write tests for " },
  { id: "explain", name: "Explain this code", text: "Explain how this code works, without changing it: " },
  { id: "review", name: "Review my changes", text: "Review my changes. Point out bugs, risks and anything missing before I ship." },
];
export function Suggestions({ templates, onPick }: { templates: readonly Template[]; onPick: (text: string, templateId?: string) => void }) {
  const own = templates.slice(0, 4).map((t) => ({ id: t.id, name: chipLabel(t.name), text: draftText(t.body), templateId: t.id as string | undefined }));
  const taken = new Set(own.map((t) => t.name.toLowerCase()));
  const items = [...own, ...builtIn.filter((b) => !taken.has(b.name.toLowerCase())).map((b) => ({ ...b, templateId: undefined }))].slice(0, 4);
  return (
    // One row that scrolls; the auto margins centre it while it fits.
    <div data-suggestions className="mx-auto mt-2 flex w-full max-w-[760px] shrink-0 overflow-x-auto p-0.5 [scrollbar-width:none]">
      <div className="mx-auto flex gap-1">
        {items.map((item) => (
          <button key={item.id} type="button" title={item.templateId ? `Template: ${item.name}` : item.text} onClick={() => onPick(item.text, item.templateId)}
            className="h-8 shrink-0 rounded-lg px-3 text-[13px] text-mute hover:bg-hover hover:text-fg">
            <span className="block max-w-48 truncate">{item.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
