// Template placeholders: `{{name}}` and `{{name:default}}`. Mirrors backlog.rs (`placeholders` / `fill`), which is the
// authority when a backlog item is added; this copy drives the form and the composer's `#` autocomplete.
import type { Template } from "./ipc";

type Piece = { text: string } | { name: string; def: string | null };

/** A slot is `{{` + name (letters, digits, `_`, `-`; first char a letter or `_`) + `}}` or `:default}}` (default on one line). */
function parse(body: string): Piece[] {
  const out: Piece[] = [];
  const re = /\{\{([A-Za-z_][A-Za-z0-9_-]*)(?::([^\n]*?))?\}\}/g;
  let last = 0;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m.index > last) out.push({ text: body.slice(last, m.index) });
    out.push({ name: m[1], def: m[2] ?? null });
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

/** Distinct blanks in order of first appearance; a repeated name keeps the first default written. */
export function placeholders(body: string): { name: string; def: string | null }[] {
  const out: { name: string; def: string | null }[] = [];
  for (const p of parse(body)) {
    if (!("name" in p)) continue;
    const seen = out.find((x) => x.name === p.name);
    if (!seen) out.push({ name: p.name, def: p.def });
    else if (seen.def === null) seen.def = p.def;
  }
  return out;
}

/** Fills the blanks. Missing or blank values use the default; with `loose`, a blank with no default stays as `{{name}}`. Otherwise it throws naming it. */
export function fill(body: string, values: Record<string, string>, loose = false): string {
  const defaults = placeholders(body);
  return parse(body)
    .map((p) => {
      if ("text" in p) return p.text;
      const given = values[p.name]?.trim();
      const v = given || (p.def ?? defaults.find((d) => d.name === p.name)?.def ?? null);
      if (v !== null && v !== undefined) return v;
      if (loose) return `{{${p.name}}}`;
      throw new Error(`Missing a value for ${p.name}`);
    })
    .join("");
}

/** How a blank with nothing to fill it reads in a prompt: words to type over, not template syntax. */
export const blankMark = (name: string) => `[${name.replace(/[_-]+/g, " ")}]`;

/** A template as text to edit in the prompt box. */
export function draftText(body: string, values: Record<string, string> = {}): string {
  return placeholders(body).reduce((text, p) => text.replaceAll(`{{${p.name}}}`, blankMark(p.name)), fill(body, values, true));
}

/** Required blanks still standing in `prompt`. Text typed over a blank no longer needs its value. */
export function unfilled(body: string, prompt: string): string[] {
  return placeholders(body).filter((p) => p.def === null && (prompt.includes(`{{${p.name}}}`) || prompt.includes(blankMark(p.name)))).map((p) => p.name);
}

/** Templates matching what was typed after `#`, best first: prefix of the name, then a word prefix, then anywhere. */
export function rankTemplates(list: Template[], query: string): Template[] {
  const q = query.trim().toLowerCase();
  const rank = (t: Template) => {
    const n = t.name.toLowerCase();
    if (!q) return 3;
    if (n.startsWith(q)) return 0;
    if (n.split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 1;
    return n.includes(q) ? 2 : -1;
  };
  return list
    .map((t) => ({ t, r: rank(t) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.t.name.localeCompare(b.t.name))
    .map((x) => x.t);
}

/** Adds text handed to an open task box without discarding what was typed. */
export function appendPrompt(typed: string, added: string): string {
  if (!typed.trim() || typed === added) return added;
  return `${typed}\n\n${added}`;
}
