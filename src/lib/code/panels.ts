// Keep the editor usable as the sidebar changes width. Never overwrite the
// preferred Explorer width just because the current window is smaller.
export function codePanels(space: number, preferred: number, hidden: boolean, activity: number) {
  const stacked = !hidden && activity > 0 && space < 400 + 248 + 3 + activity;
  const available = space - 3 - (stacked ? 0 : activity);
  const maxWidth = Math.max(160, Math.min(480, Math.floor(available - 400)));
  return { stacked, maxWidth, width: Math.max(160, Math.min(preferred, maxWidth)) };
}
