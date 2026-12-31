import { defaultFilter } from "cmdk";

/** Keep literal workspace and command matches above history and weak fuzzy matches. */
export function searchScore(value: string, term: string, keywords?: string[]) {
  const needle = term.trim().toLowerCase();
  if (value.startsWith("history-result:")) return 0.8;
  const name = value.toLowerCase();
  if (name.startsWith("workspace:") && keywords?.some(word => word.toLowerCase().includes(needle))) return 1;
  if (name === needle) return 1;
  if (name.includes(needle)) return 0.9 + defaultFilter(value, term, keywords) * 0.09;
  const fuzzy = defaultFilter(value, term, keywords);
  return needle.length > 4 && fuzzy < 0.01 ? 0 : fuzzy * 0.65;
}
