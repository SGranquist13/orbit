import { ArrowUp, Square } from "lucide-react";

const round = "grid size-9 shrink-0 place-items-center rounded-full bg-accent text-accent-fg transition-opacity hover:opacity-90 active:opacity-80 disabled:opacity-30";

export function SendButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={`${label} (Enter)`} disabled={disabled} onClick={onClick} className={round}>
      <ArrowUp className="size-[18px]" strokeWidth={2.5} />
    </button>
  );
}

export function StopButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="Stop" title="Interrupt (Esc)" onClick={onClick} className={round}>
      <Square className="size-3.5 rounded-[3px] fill-current" />
    </button>
  );
}
