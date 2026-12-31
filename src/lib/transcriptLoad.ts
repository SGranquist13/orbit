/** Loads a transcript without dropping the live events that arrive while the history is being read. */
export function transcriptLoader<E extends { seq: number }>() {
  const arrivals = new Map<string, Set<E[]>>();
  return {
    /** Call for every persisted live event. */
    received(id: string, event: E) {
      for (const arrived of arrivals.get(id) ?? []) arrived.push(event);
    },
    /** `apply` gets the history plus whatever is newer than it. */
    async load(id: string, read: () => Promise<E[]>, apply: (events: E[]) => void) {
      const arrived: E[] = [];
      const waiting = arrivals.get(id) ?? new Set<E[]>();
      arrivals.set(id, waiting.add(arrived));
      try {
        const history = await read();
        const last = history.length ? history[history.length - 1].seq : -Infinity;
        // A number below zero is an event that could not be stored: the history never has it.
        apply([...history, ...arrived.filter((e) => e.seq < 0 || e.seq > last)]);
      } finally {
        waiting.delete(arrived);
      }
    },
  };
}
