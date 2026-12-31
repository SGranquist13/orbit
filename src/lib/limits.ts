import type { LimitWindow, RateLimits } from "./ipc";

export const WARN_AT = 80;

export function windowLabel(kind: string): string {
  return kind === "fiveHour" ? "5-hour" : kind === "weekly" ? "Weekly" : kind;
}

export function limitLevel(pct: number): "ok" | "warn" | "bad" {
  return pct >= 100 ? "bad" : pct >= WARN_AT ? "warn" : "ok";
}

/** "resets in 2h 14m" within a day, else "resets Mon 09:00". */
export function resetText(resetsAt: number | null, now = Date.now()): string | null {
  if (resetsAt === null) return null;
  const ms = resetsAt * 1000 - now;
  if (ms <= 0) return "resetting now";
  if (ms < 24 * 3_600_000) {
    const mins = Math.max(1, Math.round(ms / 60_000));
    return `resets in ${mins >= 60 ? `${Math.floor(mins / 60)}h ` : ""}${mins % 60}m`;
  }
  const d = new Date(resetsAt * 1000);
  const day = d.toLocaleDateString(undefined, { weekday: "short" });
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  return `resets ${day} ${time}`;
}

export const clampPct = (w: LimitWindow) => Math.min(100, Math.max(0, Math.round(w.usedPercent)));

/** The window of one plan that is closest to its limit. A refused request counts as at the limit. */
export function tightestLimit(l: RateLimits, now = Date.now()): { level: "ok" | "warn" | "bad"; pct: number; kind: string | null } | null {
  // A window that has reset since the last report says nothing about now.
  const live = l.windows.filter((w) => w.resetsAt === null || w.resetsAt * 1000 > now);
  const top = live.reduce<LimitWindow | null>((a, w) => (a && a.usedPercent >= w.usedPercent ? a : w), null);
  if (l.status === "rejected" && (live.length > 0 || l.windows.length === 0)) return { level: "bad", pct: 100, kind: top?.kind ?? null };
  return top && { level: limitLevel(top.usedPercent), pct: clampPct(top), kind: top.kind };
}
