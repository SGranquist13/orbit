export const settingsGroups = [
  { title: "App", ids: ["general", "editor", "shortcuts", "voice", "inbox", "mobile"] },
  { title: "Agents", ids: ["agents", "models", "skills", "templates", "mcp"] },
  { title: "Projects", ids: ["repos", "git", "review", "github", "integrations", "remote"] },
  { title: "Data", ids: ["usage", "data", "about"] },
] as const;

export type SectionId = typeof settingsGroups[number]["ids"][number];

// Search labels rather than field values, which can contain secrets.
export function matchesSettings(query: string, ...labels: string[]) {
  const content = labels.join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => content.includes(word));
}
