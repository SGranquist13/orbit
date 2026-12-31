/** First line of a task as a chat title: at most `max` characters, cut after a whole word. */
export function chatTitle(task: string, max = 48): string {
  const line = task.trim().split("\n")[0].replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  if (chars.length <= max) return line;
  const kept = chars.slice(0, max).join("");
  const space = kept.lastIndexOf(" ");
  // One very long word has nowhere better to be cut.
  const cut = space > max / 2 ? kept.slice(0, space) : chars.slice(0, max - 1).join("");
  return `${cut.replace(/[\s.,:;–-]+$/, "")}…`;
}
