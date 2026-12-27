import { memo, useId } from "react";
import { dishShape, type Station } from "../lib/kitchen";

type ArtProps = { id: string; station: Station; burners: number; failed?: boolean; quiet: boolean };

/** Small two-ink illustrations. Each vessel keeps its shape as it changes station. */
export const DishArt = memo(function DishArt({ id, station, burners, failed, quiet }: ArtProps) {
  const dot = useId();
  const hatch = "url(#" + dot + ")";
  const vessel = burners ? "pot" : dishShape(id);
  const active = station === "heat";
  const ready = station === "ready" || station === "served";
  const fg = "currentColor";
  const bg = "var(--bg)";
  return (
    <svg aria-hidden className="dish-art shrink-0" viewBox="0 0 76 60" fill={fg} strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <pattern id={dot} width="4" height="4" patternUnits="userSpaceOnUse">
          <path d="M0 0h2v2H0zM2 2h2v2H2z" />
        </pattern>
      </defs>
      <ellipse cx="38" cy="49" rx="29" ry="4" fill={hatch} />
      {ready && <g>
        <path d="M5 40Q8 52 38 52T71 40" />
        <ellipse cx="38" cy="40" rx="32" ry="8" fill={bg} stroke={fg} strokeWidth="2" />
        <path d="M14 40Q38 49 62 40" fill="none" stroke={fg} strokeWidth="1.5" />
      </g>}
      {active && <g fill="var(--run)">
        {Array.from({ length: burners || 1 }, (_, i) => {
          const span = 46 / (burners || 1);
          return <g key={i} transform={"translate(" + (15 + (i + .5) * span) + " 48) scale(" + Math.min(1.35, span / 14) + " 1)"}>
            <path d="M-6 0q-1-3 2-7l2 3 2-7 3 7 2-3q3 6 0 8Q0 5-6 0Z" />
            <path d="M-7 5H7" stroke="var(--run)" strokeWidth="2" />
          </g>;
        })}
      </g>}
      <g transform={ready ? "translate(4 -1) scale(.9)" : undefined}>
        {vessel === "pot" ? <>
          <path d="M15 24H6v5l10 5M61 24h9v5l-10 5" fill="none" stroke={fg} strokeWidth="4" />
          <path d="M13 22H63L60 39Q58 46 38 46T16 39Z" />
          <path d="M18 26H41L39 43Q20 42 20 38Z" fill={bg} />
          <path d="M26 26H47L46 43H28Z" fill={hatch} />
          <path d="M13 21Q17 13 38 13T63 21Z" />
          <path d="M18 20Q26 14 39 15L32 20Z" fill={bg} />
          <path d="M34 10h8v4h-8Z" />
          <path d="M12 23Q38 27 64 23" stroke={bg} strokeWidth="2" fill="none" />
        </> : vessel === "pan" ? <>
          <path d="M48 31 72 15l3 4-23 17Z" />
          <path d="M6 30Q9 46 31 46T57 30Z" />
          <ellipse cx="31.5" cy="30" rx="25" ry="8" stroke={fg} strokeWidth="2.5" fill={bg} />
          <ellipse cx="31" cy="30" rx="21" ry="5" fill={hatch} />
          <path d="M16 30C15 24 27 26 30 23S46 25 45 30 31 35 26 34 16 34 16 30Z" fill={bg} stroke={fg} strokeWidth="1.5" />
          <ellipse cx="31" cy="28" rx="6" ry="4" />
          <path d="M12 37Q21 44 39 43L24 41Z" fill={bg} />
        </> : vessel === "bowl" ? <>
          <path d="M10 26Q13 44 31 45V47H45V45Q63 44 66 26Z" />
          <path d="M14 29Q18 41 37 43V32Z" fill={bg} />
          <path d="M17 29Q26 44 43 43L49 29Z" fill={hatch} />
          <ellipse cx="38" cy="26" rx="27" ry="7" stroke={fg} strokeWidth="2" fill={bg} />
          <ellipse cx="38" cy="27" rx="21" ry="4" fill={hatch} />
          <path d="M41 26 68 8M44 28 71 14" stroke={fg} strokeWidth="2.5" />
          <path d="M21 27q0-10 7-10t6 11M26 27q0-7 3-7t2 7" fill="none" stroke={fg} strokeWidth="2" />
        </> : <>
          <path d="M8 37Q9 46 38 46T68 37Z" />
          <ellipse cx="38" cy="37" rx="29" ry="6" stroke={fg} strokeWidth="2" fill={bg} />
          <path d="M13 36Q15 14 38 14T63 36Q42 43 13 36Z" />
          <circle cx="38" cy="13" r="4" />
          <path d="M17 35Q20 16 40 17L35 37Z" fill={bg} />
          <path d="M22 36Q25 16 47 17L44 38Z" fill={hatch} />
          <path d="M15 36Q38 41 61 36" fill="none" stroke={bg} strokeWidth="1.5" />
        </>}
      </g>
      {(active || failed) && <g className={active ? quiet ? "steam quiet" : "steam" : undefined}
        transform={vessel === "pot" || vessel === "cover" ? "translate(8 -2) scale(.7)" : "translate(0 2)"}
        stroke={failed ? "var(--bad)" : fg} strokeWidth="2.3" fill="none">
        <path d="M23 14c5-5-5-7 0-12" /><path d="M33 14c5-4-5-6 0-10" />
      </g>}
      {station === "needs" && !failed && <path d="M9 9v8m0 5v.5" stroke="var(--warn)" strokeWidth="4" />}
      {ready && <path d="m54 12 4 4 9-10" fill="none" stroke="var(--ok)" strokeWidth="3" />}
    </svg>
  );
});

export function Stove() {
  return <svg aria-hidden className="mx-auto mb-3 w-24" viewBox="0 0 100 60" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M16 7H84L96 36V51H4V36ZM4 36H96M12 51V55H24V51M76 51V55H88V51" />
    {[31, 69].map(x => <g key={x}><ellipse cx={x} cy="22" rx="15" ry="7"/><ellipse cx={x} cy="22" rx="9" ry="4" />
      <circle cx={x} cy="44" r="3" fill="currentColor"/></g>)}
  </svg>;
}
