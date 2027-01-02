/** The backend groups reports by "axis: value". These are the words people read. */
const AXES: Record<string, string> = {
  repo: "Project",
  agent: "Agent",
  model: "Model",
  profile: "Role",
  source: "Started by",
  mode: "How it ran",
  orchestration: "Split into parts",
};

const VALUES: Record<string, string> = {
  "agent: claude": "Claude",
  "agent: codex": "Codex",
  "agent: antigravity": "Antigravity",
  "agent: grok": "Grok",
  "model: default": "Default model",
  "source: manual": "You",
  "source: routine": "A routine",
  "mode: normal": "One go",
  "mode: goal": "Until done",
  "orchestration: normal": "On its own",
  "orchestration: part": "A part of a split",
};

export function plainLabel(label: string): { axis: string; group: string; name: string } {
  const at = label.indexOf(": ");
  const axis = at < 0 ? "" : label.slice(0, at);
  const value = at < 0 ? label : label.slice(at + 2);
  const role = axis === "profile" && value ? `${value[0].toUpperCase()}${value.slice(1)} role` : null;
  return { axis, group: AXES[axis] ?? "Other", name: VALUES[label] ?? role ?? value };
}

/** Rows that share an axis, kept together in the order the report lists them. */
export function byAxis<T extends { label: string }>(rows: T[]): { group: string; rows: (T & { name: string })[] }[] {
  const groups = new Map<string, (T & { name: string })[]>();
  for (const row of rows) {
    const { group, name } = plainLabel(row.label);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ ...row, name });
  }
  const order = Object.values(AXES);
  return [...groups].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).map(([group, rows]) => ({ group, rows }));
}
