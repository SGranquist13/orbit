// Text someone is asked to approve must read as what it is. Characters that draw nothing or reorder
// what is around them are shown by their code, except the joiners and selectors that emoji and some
// scripts need. The same ones as `hidden` in toolbox/config.rs; both are tested on hidden-cases.json.
const ALWAYS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0E\uFEFF\uFFA0\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
const EMOJI = /^\p{Extended_Pictographic}$/u;
const JOINING = /^(?=[\p{L}\p{M}])[\p{scx=Arabic}\p{scx=Syriac}\p{scx=Nko}\p{scx=Devanagari}\p{scx=Bengali}\p{scx=Gurmukhi}\p{scx=Gujarati}\p{scx=Oriya}\p{scx=Tamil}\p{scx=Telugu}\p{scx=Kannada}\p{scx=Malayalam}\p{scx=Sinhala}\p{scx=Myanmar}\p{scx=Khmer}]$/u;

function isHidden(chars: string[], i: number) {
  const c = chars[i], before = chars[i - 1] ?? "", after = chars[i + 1] ?? "";
  if (c === "\uFE0F") return !(EMOJI.test(before) || (/^[0-9#*]$/.test(before) && after === "\u20E3"));
  if (c === "\u200C" || c === "\u200D") {
    const emoji = c === "\u200D" && EMOJI.test(after) && (EMOJI.test(before) || /^[\uFE0F\u{1F3FB}-\u{1F3FF}]$/u.test(before));
    return !(emoji || (JOINING.test(before) && JOINING.test(after)));
  }
  return ALWAYS.test(c);
}

const code = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

/** The first hidden character and its place counted from one, as the backend says it. */
export function firstHidden(text: string) {
  const chars = Array.from(text);
  const i = chars.findIndex((_, i) => isHidden(chars, i));
  return i < 0 ? null : `${code(chars[i])}@${i + 1}`;
}

export const visible = (text: string) => Array.from(text).map((c, i, chars) => (isHidden(chars, i) ? `⟨${code(c)}⟩` : c)).join("");

export const hasHidden = (value: unknown) => {
  const text = JSON.stringify(value, (_, v) => (typeof v === "string" ? visible(v) : v));
  return text !== JSON.stringify(value);
};

/** A copy with every string in it made visible. */
export const visibleDeep = <T,>(value: T): T => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "string" ? visible(v) : v))) as T;
