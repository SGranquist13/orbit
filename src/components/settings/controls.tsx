// Small form primitives for the Settings page. Every control saves immediately (no Save button);
// `Row` shows a brief "Saved" tick next to a row whose `field` was just persisted.
import { Check, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import type { Settings } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { cn } from "../ui";

interface SavedState {
  at: Record<string, number>;
}
const useSaved = create<SavedState>(() => ({ at: {} }));

export function flash(keys: string[]) {
  const now = Date.now();
  useSaved.setState((s) => ({ at: { ...s.at, ...Object.fromEntries(keys.map((k) => [k, now])) } }));
  window.setTimeout(() => {
    useSaved.setState((s) => {
      const at = { ...s.at };
      for (const k of keys) if (at[k] === now) delete at[k];
      return { at };
    });
  }, 1500);
}

/** Persists a partial update and flashes "Saved" on the rows for the fields that changed. */
export async function save(patch: Partial<Settings>) {
  if (await useApp.getState().updateSettings(patch)) flash(Object.keys(patch));
}

export function useSettings(): Settings | null {
  return useApp((s) => s.settings);
}

export function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <section id={`settings-${id}`} data-section={id} tabIndex={-1} aria-labelledby={`settings-title-${id}`} className="scroll-mt-4 [overflow-wrap:anywhere] focus:outline-none">
      <h2 id={`settings-title-${id}`} className="text-[24px] font-semibold tracking-tight">{title}</h2>
      {description && <p className="mt-1 text-[14px] text-mute">{description}</p>}
      <div className="mt-6">{children}</div>
    </section>
  );
}

export function SubHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="pb-1 pt-6 text-[13px] font-semibold">{children}</h3>;
}

/** Rare and technical settings, folded away with one line saying what is inside. */
export function Advanced({ label = "Advanced", hint, children }: { label?: string; hint?: string; children: React.ReactNode }) {
  return (
    <details data-advanced className="group/adv mt-4">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg text-[13px] [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-mute transition-transform duration-150 motion-reduce:transition-none group-open/adv:rotate-90" />
        <span className="shrink-0 font-medium">{label}</span>
        {hint && <span data-setting-label={hint} className="min-w-0 truncate text-mute group-open/adv:hidden">{hint}</span>}
      </summary>
      <div className="pb-2 pl-6">{children}</div>
    </details>
  );
}

/** Label + description on the left, control on the right. `field` enables the "Saved" tick. */
export function Row({
  label,
  description,
  field,
  stacked,
  children,
}: {
  label: string;
  description?: React.ReactNode;
  field?: keyof Settings;
  /** Control goes below the text (wide controls such as tag inputs and cards). */
  stacked?: boolean;
  children?: React.ReactNode;
}) {
  const saved = useSaved((s) => (field ? s.at[field] !== undefined : false));
  return (
    <div data-setting={field} data-setting-label={label} className={cn("py-2.5", stacked ? "space-y-2.5" : "flex min-h-12 flex-wrap items-center justify-between gap-x-6 gap-y-2")}>
      <div className="min-w-0 flex-[1_1_208px]">
        <div className="flex flex-wrap items-center gap-x-2 text-[13px] font-medium">
          {label}
          {field && (
            <span
              role="status"
              aria-hidden={!saved}
              className={cn("flex items-center gap-0.5 text-[11px] font-medium text-ok transition-opacity duration-300", saved ? "opacity-100" : "hidden")}
            >
              <Check className="size-3" strokeWidth={3} /> Saved
            </span>
          )}
        </div>
        {description && <div className="mt-0.5 text-[12px] leading-relaxed text-mute">{description}</div>}
      </div>
      {children !== undefined && <div className={cn("flex max-w-full flex-wrap items-center gap-2", stacked && "w-full")}>{children}</div>}
    </div>
  );
}

const field =
  "h-8 max-w-full rounded-lg border border-transparent bg-raised px-2.5 text-[13px] text-fg transition-colors hover:bg-hover focus:border-line-strong";

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40",
        checked ? "bg-accent" : "bg-line-strong",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 size-4 rounded-full transition-[left] duration-150 motion-reduce:transition-none",
          checked ? "left-[18px] bg-accent-fg" : "left-0.5 bg-fg",
        )}
      />
    </button>
  );
}

export interface Option<T extends string> {
  value: T;
  label: string;
}

export function Select<T extends string>({ value, options, onChange, label, className }: { value: T; options: Option<T>[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <select aria-label={label} title={options.find((o) => o.value === value)?.label} value={value} onChange={(e) => onChange(e.target.value as T)} className={cn(field, "min-w-[150px]", className)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function moveRadio(event: React.KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!step || event.ctrlKey || event.altKey || event.metaKey) return;
  const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:enabled'));
  const index = radios.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const next = radios[(index + step + radios.length) % radios.length];
  next.focus();
  next.click();
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Option<T>[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={moveRadio} className="flex flex-wrap gap-0.5 rounded-[10px] bg-panel p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          tabIndex={value === o.value || (o === options[0] && !options.some((option) => value === option.value)) ? 0 : -1}
          aria-checked={value === o.value}
          onClick={() => value !== o.value && onChange(o.value)}
          className={cn(
            "h-7 rounded-lg px-2.5 text-[13px] font-medium transition-colors",
            value === o.value ? "bg-raised text-fg shadow-hard-sm" : "text-mute hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Saves on blur or Enter; Escape reverts. `onDraft` reports the text while typing (live previews). */
export function TextInput({
  value,
  onCommit,
  onDraft,
  placeholder,
  label,
  className,
  type,
}: {
  value: string;
  onCommit: (v: string) => void;
  onDraft?: (v: string) => void;
  placeholder?: string;
  label: string;
  className?: string;
  type?: "text" | "password" | "number" | "time";
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const discard = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      aria-label={label}
      type={type}
      value={draft}
      placeholder={placeholder}
      spellCheck={false}
      onFocus={() => (focused.current = true)}
      onChange={(e) => {
        setDraft(e.target.value);
        onDraft?.(e.target.value);
      }}
      onBlur={() => {
        focused.current = false;
        if (!discard.current) commit();
        discard.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") {
          e.stopPropagation();
          discard.current = true;
          setDraft(value);
          onDraft?.(value);
          e.currentTarget.blur();
        }
      }}
      className={cn(field, "w-[220px] placeholder:text-mute", className)}
    />
  );
}

/** A whole number in a range. Saves on blur or Enter, so it can be cleared and retyped; anything else reverts. */
export function NumberInput({ value, min, max, step, onCommit, label, className }: { value: number; min: number; max: number; step?: number; onCommit: (v: number) => void; label: string; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = Number(draft);
        if (draft?.trim() && Number.isInteger(next) && next >= min && next <= max && next !== value) onCommit(next);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape" && draft !== null) {
          e.stopPropagation();
          setDraft(null);
        }
      }}
      className={cn(field, className)}
    />
  );
}

/** Chips plus an input: Enter or comma adds, Backspace on empty removes the last, x removes one. */
export function TagInput({ values, onChange, placeholder, label }: { values: string[]; onChange: (v: string[]) => void; placeholder: string; label: string }) {
  const [text, setText] = useState("");
  const discard = useRef(false);
  const add = () => {
    const parts = text.split(/[\s,]+/).filter(Boolean);
    setText("");
    const next = [...new Set([...values, ...parts])];
    if (next.length !== values.length) onChange(next);
  };
  return (
    <div className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-lg border border-transparent bg-raised px-1.5 py-1 focus-within:border-line-strong">
      {values.map((v) => (
        <span key={v} className="flex h-5 items-center gap-1 rounded-md bg-hover pl-1.5 pr-0.5 text-[11.5px] font-medium">
          {v}
          <button aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))} className="grid size-4 place-items-center rounded-[2px] text-mute hover:text-fg">
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        aria-label={label}
        value={text}
        placeholder={values.length ? "" : placeholder}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (!discard.current) add(); discard.current = false; }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !text && values.length) onChange(values.slice(0, -1));
          else if (e.key === "Escape") {
            e.stopPropagation();
            setText("");
            discard.current = true;
            e.currentTarget.blur();
          }
        }}
        className="h-5 min-w-[120px] flex-1 bg-transparent px-1 text-[12px] font-medium placeholder:text-mute focus:outline-none"
      />
    </div>
  );
}

/** Option cards: a choice with a sentence under each title. */
export function Cards<T extends string>({ value, options, onChange, label }: { value: T; options: (Option<T> & { hint: string })[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={moveRadio} className={cn("grid w-full gap-3", options.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          tabIndex={value === o.value || (o === options[0] && !options.some((option) => value === option.value)) ? 0 : -1}
          aria-checked={value === o.value}
          onClick={() => value !== o.value && onChange(o.value)}
          className={cn(
            "flex flex-col items-start rounded-2xl border p-4 text-left transition-colors",
            value === o.value ? "border-fg bg-raised" : "border-line hover:bg-hover",
          )}
        >
          <span className="text-[14px] font-medium">{o.label}</span>
          <span className="mt-1 text-[13px] leading-relaxed text-mute">{o.hint}</span>
        </button>
      ))}
    </div>
  );
}

export function Dot({ tone }: { tone: "ok" | "warn" | "bad" }) {
  return <span className={cn("size-2 shrink-0 rounded-full", tone === "ok" ? "bg-ok" : tone === "bad" ? "bg-bad" : "bg-fg")} />;
}
