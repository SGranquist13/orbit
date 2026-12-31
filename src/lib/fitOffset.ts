/** CSS bounds the size first. Translate the remaining overflow into the viewport. */
export function fitOffset(start: number, end: number, viewport: number) {
  return Math.max(8 - start, Math.min(0, viewport - 8 - end));
}
