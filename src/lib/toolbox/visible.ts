// Text someone is asked to approve must read as what it is. These characters draw nothing or reorder
// what is around them, so they are shown by their code. Same set as `hidden` in toolbox/config.rs.
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

export const visible = (text: string) => text.replace(HIDDEN, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);

export const hasHidden = (value: unknown) => {
  const text = JSON.stringify(value, (_, v) => (typeof v === "string" ? visible(v) : v));
  return text !== JSON.stringify(value);
};

/** A copy with every string in it made visible. */
export const visibleDeep = <T,>(value: T): T => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "string" ? visible(v) : v))) as T;
