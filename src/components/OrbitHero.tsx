import { useEffect, useRef } from "react";


// Geometry as fractions of the hero size, measured against assets/orbit.png.
const CENTER = { x: 0.52, y: 0.475 };
const HORIZON_R = 0.13;
const ORBIT = { rx: 0.44, ry: 0.11, tilt: (-15 * Math.PI) / 180 };
const PERIOD_MS = 16_000;
const PLANET = 0.05;

/**
 * The start-page mark: the black hole with a small planet on a tilted orbit. On the far half
 * of the orbit the planet passes behind the event horizon; on the near half it crosses in front.
 */
export function OrbitHero({ size }: { size: number }) {
  const planet = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = planet.current;
    if (!el) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const start = performance.now();

    const place = (theta: number) => {
      const ox = ORBIT.rx * Math.cos(theta);
      const oy = ORBIT.ry * Math.sin(theta);
      const x = CENTER.x + ox * Math.cos(ORBIT.tilt) - oy * Math.sin(ORBIT.tilt);
      const y = CENTER.y + ox * Math.sin(ORBIT.tilt) + oy * Math.cos(ORBIT.tilt);
      const near = Math.sin(theta) > 0; // lower half of the orbit faces us
      const depth = (Math.sin(theta) + 1) / 2; // 0 far … 1 near
      el.style.transform = `translate(${x * size}px, ${y * size}px) translate(-50%, -50%) scale(${0.7 + 0.45 * depth})`;
      el.style.opacity = String(0.55 + 0.45 * depth);
      el.style.zIndex = near ? "4" : "1";
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      // Hidden in the light theme on some pages: nothing to move.
      if (!el.offsetParent) return;
      place(0.45 + ((now - start) / PERIOD_MS) * Math.PI * 2);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      place(0.45);
      if (!motion.matches && !document.hidden) frame = requestAnimationFrame(tick);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, [size]);

  const p = PLANET * size;
  return (
    <div data-orbit-hero className="pointer-events-none relative" style={{ width: size, height: size }} aria-hidden>
      {/* Faint dotted orbit path. */}
      <svg className="orbit-dark absolute inset-0 z-0 text-line-strong" width={size} height={size}>
        <ellipse
          cx={CENTER.x * size}
          cy={CENTER.y * size}
          rx={ORBIT.rx * size}
          ry={ORBIT.ry * size}
          transform={`rotate(${(ORBIT.tilt * 180) / Math.PI} ${CENTER.x * size} ${CENTER.y * size})`}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeDasharray="1.5 6"
        />
      </svg>

      {/* Paper uses paths at display resolution. The near arc cuts a clean
          channel through the disk. Both arcs follow the satellite's ellipse. */}
      <svg viewBox="0 0 200 200" width={size} height={size} fill="none"
        className="orbit-paper absolute inset-0 z-[2] text-fg">
        <g transform="translate(104 95) rotate(-15)" stroke="currentColor">
          <path d="M-88 0 A88 22 0 0 1 88 0" strokeWidth="2.5" />
          <circle r="36" fill="var(--bg)" strokeWidth="1.6" />
          <circle r="32" stroke="none" fill="currentColor" />
          <path d="M-74 12 A88 22 0 0 0 74 12" stroke="var(--bg)" strokeWidth="9" />
          <path d="M-88 0 A88 22 0 0 0 88 0" strokeWidth="3.5" strokeLinecap="round" />
        </g>
      </svg>
      <span ref={planet} className="absolute left-0 top-0 rounded-full bg-fg ring-2 ring-bg"
        style={{ width: p, height: p }} />

      {/* Event horizon: hides the planet while it's behind the hole. */}
      <span
        className="orbit-dark orbit-core absolute z-[2] rounded-full"
        style={{
          left: (CENTER.x - HORIZON_R) * size,
          top: (CENTER.y - HORIZON_R) * size,
          width: HORIZON_R * 2 * size,
          height: HORIZON_R * 2 * size,
        }}
      />

      <span className="orbit-dark orbit-art absolute inset-0 z-[3]" />
    </div>
  );
}
