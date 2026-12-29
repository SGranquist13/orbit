// Grey completion and history for the prompt box. All of it works on text already on this PC.
import type { StoredEvent } from "./ipc";

const MAX_OFFER = 160;

/** The rest of the first candidate that starts the way `text` does, up to its first line break or blank. */
export function completion(text: string, candidates: readonly string[]): string {
  // Commands have their own menus.
  if (text.trim().length < 3 || /^[/#]/.test(text)) return "";
  const typed = text.toLowerCase();
  for (const candidate of candidates) {
    if (candidate.length <= text.length || candidate.slice(0, text.length).toLowerCase() !== typed) continue;
    let rest = candidate.slice(text.length).split(/\r?\n|\{\{/)[0];
    if (rest.length > MAX_OFFER) rest = rest.slice(0, Math.max(rest.lastIndexOf(" ", MAX_OFFER), 0));
    if (rest.trim()) return rest.trimEnd();
  }
  return "";
}

/** What the user sent in this chat, newest first and without repeats. A skill reads as it was typed. */
export function earlierPrompts(events: readonly StoredEvent[], limit = 30): string[] {
  const out: string[] = [];
  for (let i = events.length - 1; i >= 0 && out.length < limit; i--) {
    const ev = events[i].event;
    if (ev.type !== "userMessage" || ev.origin || ev.skill?.startsWith("orbit:")) continue;
    const text = (ev.skill ? `/${ev.skill} ${ev.text}` : ev.text).trim();
    if (text && text !== "/compact" && !out.includes(text)) out.push(text);
  }
  return out;
}

/** A template's name as a chip shows it: its blanks dropped and what is left tidied. */
export function chipLabel(name: string): string {
  // A blank in brackets goes with its brackets.
  const text = name.replace(/\s*[([]\s*\{\{[^{}]*\}\}\s*[)\]]/g, "");
  const blank = /\{\{\s*([A-Za-z0-9_-]+)[^{}]*\}\}/.exec(text);
  const clean = (s: string) => s.replace(/[{}]/g, "").replace(/\s+/g, " ").replace(/(\s+(to|for|in|of|on|with|from|the|a|an))+\s*$/i, "").replace(/[\s:,;\-]+$/, "").trim();
  if (!blank) return clean(text) || "Template";
  const head = clean(text.slice(0, blank.index));
  const word = blank[1].replace(/[_-]+/g, " ");
  // One word alone says too little, so the first blank names what it asks for.
  if (head && !head.includes(" ")) return `${head} ${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
  return head || clean(text.replace(/\{\{[^{}]*\}\}/g, "")) || "Template";
}
