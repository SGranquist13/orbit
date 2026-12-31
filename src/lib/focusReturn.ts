/** The first opener still on the page. A dialog is often opened from a menu or
 * the palette that closes as it opens, so their own openers stand in. */
export function focusReturn<T extends { isConnected: boolean }>(openers: readonly T[]): T | undefined {
  return openers.find((el) => el.isConnected);
}
