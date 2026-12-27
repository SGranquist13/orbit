export function recents<T extends { pinned?: boolean; updatedAt: number }>(items: T[]) {
  return items.filter(item => !item.pinned).sort((a,b) => b.updatedAt - a.updatedAt).slice(0,8);
}
