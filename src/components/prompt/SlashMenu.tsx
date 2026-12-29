// The list the prompt box opens for `/` (skills and commands) and `#` (templates).
import { cn } from "../ui";

export type SlashItem = { key: string; label: string; hint?: string | null; desc: string; tag: string; insert: string };

export function SlashMenu({ items, highlight, onHighlight, onPick, below }: {
  items: SlashItem[]; highlight: number; onHighlight: (i: number) => void; onPick: (insert: string) => void;
  /** Open under the box, where there is no room above it. */
  below?: boolean;
}) {
  return (
    <ul className={cn("absolute inset-x-[5px] z-30 max-h-[32vh] overflow-auto rounded-[14px] border border-line-strong bg-raised p-1.5 shadow-hard", below ? "top-full mt-2" : "bottom-full mb-2")}>
      {items.map((s, i) => (
        <li key={s.key}>
          <button
            // The list scrolls at small sizes; arrow keys must not move the highlight out of view.
            ref={i === highlight ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            aria-current={i === highlight || undefined}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(s.insert);
            }}
            onMouseEnter={() => onHighlight(i)}
            title={`${s.label}\n${s.desc}`}
            className={cn(
              "flex w-full items-baseline gap-3 rounded-[8px] px-2.5 py-1.5 text-left",
              i === highlight && "bg-accent [&_span]:text-accent-fg",
            )}
          >
            <span className="min-w-0 max-w-[75%] shrink-0 truncate text-[12px] font-semibold text-fg">{s.label}</span>
            {s.hint && <span className="shrink-0 text-[11px] text-mute">{s.hint}</span>}
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-mute">{s.desc}</span>
            <span className="shrink-0 text-[10px] uppercase text-mute">{s.tag}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
