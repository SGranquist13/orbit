// Earlier prompts to put back in the box, and what is waiting to be sent for this chat.
import { useState } from "react";
import { History } from "lucide-react";
import { Popover } from "../ui";
import { RoundIcon } from "./HeaderChip";

export interface Waiting { id: string; text: string; when: string; action: string; onAction: () => void }

export function HistoryMenu({ prompts, waiting = [], onPick }: { prompts: readonly string[]; waiting?: Waiting[]; onPick: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const heading = "px-2 pb-1 pt-1.5 text-[11px] font-medium text-mute";
  return (
    <div className="relative">
      <RoundIcon data-prompt-history label="Earlier prompts and scheduled messages" aria-expanded={open} onClick={() => setOpen(!open)}>
        <History className="size-4" />
      </RoundIcon>
      {open && <>
        <div className="fixed inset-0 z-20" onMouseDown={() => setOpen(false)} />
        <Popover aria-label="History" onDismiss={() => setOpen(false)} className="absolute bottom-full right-0 z-30 mb-2 max-h-[min(360px,50vh)] w-[340px] overflow-y-auto p-1.5">
          {waiting.length > 0 && <>
            <div className={heading}>Waiting to be sent</div>
            {waiting.map((w) => (
              <div key={w.id} data-waiting className="flex items-center gap-2 rounded px-2 py-1">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px]" title={w.text}>{w.text}</span>
                  <span className="block truncate text-[11px] text-mute">{w.when}</span>
                </span>
                <button type="button" className="shrink-0 rounded px-1.5 py-0.5 text-[12px] font-medium text-dim hover:bg-hover hover:text-fg" onClick={() => { setOpen(false); w.onAction(); }}>{w.action}</button>
              </div>
            ))}
          </>}
          <div className={heading}>Earlier prompts</div>
          {prompts.length === 0 && <p className="px-2 pb-1.5 text-[12px] text-mute">Nothing sent yet.</p>}
          {prompts.map((p) => (
            <button key={p} type="button" data-earlier-prompt title={p} onClick={() => { setOpen(false); onPick(p); }}
              className="block w-full truncate rounded px-2 py-1.5 text-left text-[12.5px] text-fg hover:bg-hover">{p.replace(/\s+/g, " ")}</button>
          ))}
        </Popover>
      </>}
    </div>
  );
}
