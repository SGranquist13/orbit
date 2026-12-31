/** Back and forward, as plain data. A place is one page; what it remembers travels with it. */
export interface Trail<P extends { key: string }> { places: P[]; at: number }
const LIMIT = 100;

/** Arriving somewhere drops what was ahead. The first page is replaced while nothing has been opened. */
export function visit<P extends { key: string }>(trail: Trail<P>, place: P, replace = false): Trail<P> {
  if (trail.places[trail.at]?.key === place.key) return trail;
  const places = [...trail.places.slice(0, replace ? trail.at : trail.at + 1), place].slice(-LIMIT);
  return { places, at: places.length - 1 };
}

/** The nearest place in that direction that still exists and is not the one on screen; -1 if none. */
export function nextPlace<P extends { key: string }>({ places, at }: Trail<P>, step: 1 | -1, exists: (place: P) => boolean): number {
  for (let i = at + step; i >= 0 && i < places.length; i += step) {
    if (places[i].key !== places[at].key && exists(places[i])) return i;
  }
  return -1;
}
