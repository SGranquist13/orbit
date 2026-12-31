export function recents<T extends { pinned?: boolean; updatedAt: number }>(items: T[]) {
  return items.filter(item => !item.pinned).sort((a,b) => b.updatedAt - a.updatedAt).slice(0,8);
}

/** Follow visible rows first. Keep Ctrl+9 usable with only eight recent chats. */
export function workspaceShortcutOrder(visible: string[], fallback: string[]) {
  return [...new Set([...visible, ...fallback])];
}
