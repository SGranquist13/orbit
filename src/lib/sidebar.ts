// The sidebar's three groups: what waits on you, what is working, and everything else.
import type { Reason } from "./attention";
import type { Workspace } from "./ipc";
import { recents } from "./recents";

/** Red for something that broke; white for anything else that waits. */
export const broke = (ws: Workspace, reason: Reason | null) =>
  ws.status === "error" || ws.checksFailed === true || reason === "error" || reason === "checks" || reason === "checksFailed" || reason === "orchPartFailed" || reason === "orchFailed" || reason === "goalStuck" || reason === "review";

/** Each chat in exactly one group; pins lead their group, and only the Recent ones are capped. */
export function sidebarGroups<T extends { id: string; pinned?: boolean; updatedAt: number }>(items: T[], needs: (w: T) => boolean, working: (w: T) => boolean) {
  const pinsFirst = (rows: T[]) => [...rows.filter((w) => w.pinned), ...rows.filter((w) => !w.pinned)];
  const waiting = items.filter(needs);
  const busy = items.filter((w) => !waiting.includes(w) && working(w));
  const rest = items.filter((w) => !waiting.includes(w) && !busy.includes(w));
  return { needs: pinsFirst(waiting), working: pinsFirst(busy), recent: [...rest.filter((w) => w.pinned), ...recents(rest)] };
}
