export const settingsGroups = [
  { title: "General", ids: ["general", "inbox", "voice"] },
  { title: "Agents", ids: ["agents", "models", "skills", "templates"] },
  { title: "Projects and Git", ids: ["repos", "git", "review", "remote"] },
  { title: "Integrations", ids: ["github", "integrations", "mcp", "mobile"] },
  { title: "Appearance and shortcuts", ids: ["editor", "shortcuts"] },
  { title: "Data", ids: ["usage", "data", "about"] },
] as const;

export type SectionId = typeof settingsGroups[number]["ids"][number];

// Search labels rather than field values, which can contain secrets.
export function matchesSettings(query: string, ...labels: string[]) {
  const content = labels.join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => content.includes(word));
}
