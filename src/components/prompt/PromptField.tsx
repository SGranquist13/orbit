// The text of the prompt box, with the grey completion drawn exactly after it: a mirror of the
// textarea's own box holds the typed text unseen, then the offer.
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { completion } from "../../lib/completion";
import { cn } from "../ui";

// Both boxes must wrap alike, so they share every class that moves a letter.
const text = "px-4 pt-4 pb-1 pr-14 text-[15px] leading-6 whitespace-pre-wrap [overflow-wrap:break-word]";

type Props = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  value: string;
  onValue: (value: string) => void;
  /** Earlier prompts and templates to complete from, best first. */
  candidates: readonly string[];
  /** A menu is open over the box, so nothing is offered. */
  quiet?: boolean;
  /** Shimmers over the empty box while the agent works. */
  busyText?: string;
  "data-composer-input"?: boolean;
};

export const PromptField = forwardRef<HTMLTextAreaElement, Props>(function PromptField(
  { value, onValue, candidates, quiet, busyText, className, onKeyDown, ...props }, outer) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(outer, () => ref.current!, []);
  const mirror = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const offer = atEnd && focused && !composing && !quiet ? completion(value, candidates) : "";

  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const ghost = mirror.current;
    if (ghost) ghost.style.width = `${el.clientWidth}px`;
    // The offer may wrap onto a line the text has not reached yet.
    const height = Math.max(el.scrollHeight, (ghost?.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0);
    el.style.height = `${Math.min(height, window.innerHeight * 0.4)}px`;
    if (ghost) {
      ghost.style.height = el.style.height;
      ghost.style.width = `${el.clientWidth}px`;
      ghost.scrollTop = el.scrollTop;
    }
  };
  useLayoutEffect(fit, [value, offer]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; fit(); } });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const caret = (el: HTMLTextAreaElement) => setAtEnd(el.selectionStart === el.value.length && el.selectionEnd === el.value.length);

  return (
    <div className="relative">
      <textarea
        {...props}
        ref={ref}
        value={value}
        onChange={(e) => { onValue(e.target.value); caret(e.target); }}
        onSelect={(e) => caret(e.currentTarget)}
        onFocus={(e) => { setFocused(true); caret(e.currentTarget); }}
        onBlur={() => setFocused(false)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onScroll={(e) => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }}
        onKeyDown={(e) => {
          const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
          if (offer && plain && !e.nativeEvent.isComposing && (e.key === "Tab" || e.key === "ArrowRight")) {
            e.preventDefault();
            onValue(value + offer);
            return;
          }
          onKeyDown?.(e);
        }}
        className={cn(text, "block w-full resize-none overflow-y-auto bg-transparent text-fg focus:outline-none",
          busyText && !value ? "placeholder:text-transparent" : "placeholder:text-mute", className)}
      />
      {busyText && !value && <span aria-hidden className={cn(text, "pointer-events-none absolute inset-x-0 top-0 truncate")}><span className="prompt-shimmer">{busyText}</span></span>}
      {offer && (
        <div aria-hidden ref={mirror} data-completion className={cn("pointer-events-none absolute left-0 top-0 overflow-hidden")}>
          <div className={text}><span className="invisible">{value}</span><span className="text-mute" data-ghost>{offer}</span></div>
        </div>
      )}
    </div>
  );
});
