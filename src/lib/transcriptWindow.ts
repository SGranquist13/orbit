// The full folded transcript remains available to search and rewind. Mount only
// recent blocks until someone asks to read earlier history.
export const PAGE = 90;
export type TranscriptRange = { start: number; end: number | null };

export function historyWindow(blocks: readonly { key: string }[], seq?: number): TranscriptRange {
  const tail = Math.max(0, blocks.length - PAGE);
  if (seq === undefined || !tail) return { start: tail, end: null };
  // A tool result may be folded into the previous block. Late previews can
  // appear out of sequence, so choose by sequence value, not array position.
  let index = 0, best = -Infinity;
  for (let i = 0; i < blocks.length; i++) {
    const key = Number(blocks[i].key);
    if (key <= seq && key > best) {
      best = key;
      index = i;
      if (key === seq) break;
    }
  }
  const start = Math.min(tail, Math.max(0, index - PAGE / 2));
  return { start, end: start === tail ? null : start + PAGE };
}
