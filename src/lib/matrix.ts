import type { GoalCheck, PlanItem } from "./ipc";

export type Signal = "waiting" | "failed" | "running" | "ready" | "queued";
export type Progress = { done: number; total: number; label: string };

/** An explicit denominator is required. Completed work counts only once. */
export function progressFor(parts?: readonly { status: string }[], checks?: readonly GoalCheck[], plan?: readonly PlanItem[]): Progress | undefined {
  if (parts?.length) return { done: parts.filter(p => p.status === "merged").length, total: parts.length, label: "parts merged" };
  if (checks?.length) return { done: checks.filter(c => c.ok).length, total: checks.length, label: "checks passed" };
  if (plan?.length) return { done: plan.filter(p => p.status === "done").length, total: plan.length, label: "steps done" };
}

export function elapsed(from: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - from) / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  if (seconds >= 3600) return Math.floor(seconds / 3600) + "h " + two(Math.floor(seconds % 3600 / 60)) + "m";
  return two(Math.floor(seconds / 60)) + ":" + two(seconds % 60);
}

/** Fixed phase per workspace keeps adjacent waves distinct across reorders. */
export function phaseFor(id: string) {
  let hash = 0;
  for (const c of id) hash = Math.imul(31, hash) + c.charCodeAt(0);
  return ((Math.imul(hash, 2654435761) >>> 0) / 4294967296) * Math.PI * 2;
}

// x and y are normalized grid coordinates. Time affects only active and waiting
// signals. Quiet agents keep their wave, without implying a speed or percentage.
export function dotStrength(signal: Signal, x: number, y: number, t: number, phase: number, intensity: number): number {
  switch (signal) {
    case "queued": return 0.22 + 0.06 * Math.cos(x * Math.PI * 4);
    case "failed": {
      const cross = Math.min(Math.abs(y - x), Math.abs(y + x - 1));
      return 0.14 + 0.84 * Math.exp(-100 * cross * cross);
    }
    case "waiting": {
      const breath = 0.80 + 0.18 * Math.sin(t * 1.45 + phase);
      const lane = Math.sin(x * Math.PI) ** 2;
      return 0.16 + 0.84 * breath * (0.25 + 0.75 * lane) * (0.45 + 0.55 * Math.cos(y * Math.PI * 2) ** 2);
    }
    case "ready": {
      const d = y - 0.52 - 0.1 * Math.sin(5.1 * x + phase);
      return 0.12 + 0.86 * Math.exp(-15 * d * d);
    }
    case "running": {
      const a = 0.5 + 0.23 * Math.sin(7.8 * x + phase - t * 0.86) + 0.07 * Math.cos(13 * x + t * 0.4);
      const b = 0.5 + 0.19 * Math.sin(9.7 * x - phase + t * 0.55);
      const ribbon = Math.exp(-42 * (y - a) ** 2);
      const echo = Math.exp(-32 * (y - b) ** 2);
      const edge = 0.45 + 0.55 * Math.sin(Math.PI * y);
      const light = Math.min(1, ribbon + 0.52 * echo);
      return 0.1 + edge * (0.08 + light * (0.58 + 0.24 * intensity));
    }
  }
}
