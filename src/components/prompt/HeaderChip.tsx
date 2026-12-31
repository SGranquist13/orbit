import { ChevronDown } from "lucide-react";
import { cn } from "../ui";

/** A chip in the prompt box's header bar. Give it to the element that holds the control. */
export const chip = "orbit-chip flex h-8 min-w-0 items-center gap-1.5 rounded-[10px] border border-line bg-raised px-2.5 text-[12.5px] font-medium text-fg";
/** The chevron every chip that opens something carries. */
export const chipChevron = "size-3 shrink-0 text-mute";

/** A native select inside a chip: no box or arrow of its own, as wide as what it shows. */
export function ChipSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative flex min-w-0 items-center">
      <select {...props} className="min-w-0 max-w-40 cursor-pointer appearance-none truncate rounded bg-raised pr-[18px] text-[12.5px] font-medium text-fg [field-sizing:content] disabled:cursor-default disabled:text-dim" />
      <ChevronDown aria-hidden className={cn(chipChevron, "pointer-events-none absolute right-0", props.disabled && "opacity-50")} />
    </span>
  );
}

/** A quiet square icon button, 32px: header bar and action row. */
export function RoundIcon({ label, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label}
      className={cn("grid size-8 shrink-0 place-items-center rounded-full text-dim transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40", className)}
      {...props} />
  );
}

/** A toggle in the action row. Off it is an icon; on it is filled and named. The name stays in the
 *  page either way, and hides again where the box is narrow. */
export function ActionToggle({ label, name = label, on, icon, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; name?: string; on?: boolean; icon: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} aria-pressed={on} title={label}
      className={cn("flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-[12.5px] font-medium transition-colors disabled:opacity-40",
        on ? "bg-fg px-2.5 text-bg @max-[520px]:px-0" : "text-dim hover:bg-hover hover:text-fg", className)}
      {...props}>
      {icon}
      <span className={on ? "@max-[520px]:sr-only" : "sr-only"}>{name}</span>
    </button>
  );
}
