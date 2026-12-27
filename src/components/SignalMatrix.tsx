import { memo, useLayoutEffect, useRef } from "react";
import { dotStrength, phaseFor, type Signal } from "../lib/matrix";

// One frame loop for the whole view, even when many agents run at once.
type Paint = (timestamp: number) => void;
const painters = new Set<Paint>();
let frame = 0;
let previous = -Infinity;
function update(timestamp: number) {
  frame = 0;
  if (timestamp - previous >= 1000 / 24) {
    previous = timestamp;
    for (const paint of painters) paint(timestamp);
  }
  if (painters.size) frame = requestAnimationFrame(update);
}
function schedule(paint: Paint, enabled: boolean) {
  if (enabled) painters.add(paint);
  else painters.delete(paint);
  if (!painters.size && frame) { cancelAnimationFrame(frame); frame = 0; }
  if (painters.size && !frame) frame = requestAnimationFrame(update);
}

type Props = {
  id: string;
  signal: Signal;
  wide?: boolean;
  lastActivity?: number;
};

/** Decorative only. The row always spells out the same state in plain text. */
export const SignalMatrix = memo(function SignalMatrix({ id, signal, wide, lastActivity }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const activity = useRef(lastActivity);
  activity.current = lastActivity;
  useLayoutEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const animated = signal === "running" || signal === "waiting";
    const phase = phaseFor(id);
    let width = 0, height = 0, visible = false;
    let ink = "";
    const paint = (timestamp: number) => {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      const step = wide ? 5.2 : 4.5;
      const cols = Math.max(2, Math.floor(width / step));
      const rows = Math.max(2, Math.floor(height / step));
      const dx = (width - step * (cols - 1)) / 2;
      const dy = (height - step * (rows - 1)) / 2;
      const age = activity.current ? Math.max(0, Date.now() - activity.current) : Infinity;
      const intensity = Math.exp(-age / 45_000);
      const time = motion.matches ? 0 : timestamp / 1000;
      ctx.fillStyle = ink;
      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          const power = dotStrength(signal, i / (cols - 1), j / (rows - 1), time, phase, intensity);
          ctx.globalAlpha = power;
          ctx.beginPath();
          ctx.arc(dx + step * i, dy + step * j, (wide ? 0.96 : 1.07) + 0.58 * power, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };
    const sync = () => {
      const enabled = visible && !document.hidden;
      const play = enabled && animated && !motion.matches;
      schedule(paint, play);
      el.dataset.animating = String(play);
      if (!enabled) return;
      width = el.clientWidth;
      height = el.clientHeight;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const w = Math.round(width * ratio), h = Math.round(height * ratio);
      if (el.width !== w || el.height !== h) {
        el.width = w;
        el.height = h;
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ink = getComputedStyle(el).color;
      paint(performance.now());
    };
    const viewport = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    const resize = new ResizeObserver(sync);
    const theme = new MutationObserver(sync);
    viewport.observe(el);
    resize.observe(el);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      viewport.disconnect();
      resize.disconnect();
      theme.disconnect();
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      schedule(paint, false);
    };
  }, [id, signal, wide]);
  return <canvas aria-hidden="true" data-matrix={signal} ref={canvas}
    className={"signal-matrix " + (wide ? "signal-wide" : "signal-compact")} />;
});
