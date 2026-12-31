// Wording for the auto-address-comments outcome, shared by the chat line, the inbox row and the mock.

/** "Addressed 3 comments, 1 left open" (`total` counts every thread Orbit handed to the agent). */
export function commentsSummary(total: number, _resolved: number, repliedOnly: number) {
  return `Addressed ${total} comment${total === 1 ? "" : "s"}${repliedOnly > 0 ? `, ${repliedOnly} left open` : ""}`;
}
