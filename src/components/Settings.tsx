import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useApp } from "../stores/app";
import { Search } from "lucide-react";
import { settingsGroups, matchesSettings, type SectionId } from "../lib/settingsNavigation";
import { Button, Kbd, cn, ListRow, ErrorState, Skeleton } from "./ui";
import { Editor } from "./settings/Editor";
import { Agents } from "./settings/Agents";
import { Section } from "./settings/controls";
import { Data } from "./settings/Data";
import { WorktreeSetup } from "./settings/WorktreeSetup";
import { General } from "./settings/General";
import { Integrations } from "./settings/Integrations";
import { Models } from "./settings/Models";
import { Mcp } from "./settings/Mcp";
import { Mobile } from "./settings/Mobile";
import { Remote } from "./settings/Remote";
import { ReviewSettings } from "./settings/Review";
import { About, Git, GitHub, InboxSettings, Shortcuts } from "./settings/sections";
import { Skills } from "./settings/Skills";
import { Templates } from "./settings/Templates";
import { UsageSection } from "./settings/UsageSection";
import { Voice } from "./settings/Voice";

const SECTIONS: SectionIdAndBody[] = [
  { id: "general", title: "Defaults", body: <General /> },
  { id: "editor", title: "Appearance and editor", body: <Editor />, description: "Theme, editor, autosave and terminal." },
  { id: "agents", title: "Access and tools", body: <Agents />, description: "Permissions, models and the tools Orbit drives." },
  { id: "repos", title: "Repositories", body: <WorktreeSetup />, description: "Setup and run scripts for each repository." },
  { id: "git", title: "Git", body: <Git />, description: "Choose how Orbit handles commits, checks, syncing and merging." },
  { id: "github", title: "GitHub", body: <GitHub /> },
  { id: "integrations", title: "Linear and Slack", body: <Integrations />, description: "Linear issues and Slack requests as ways to start work, with the result reported back where it began." },
  { id: "review", title: "Review", body: <ReviewSettings />, description: "Choose how diffs look and which pull requests fill the queue." },
  { id: "skills", title: "Skills & profiles", body: <Skills /> },
  { id: "templates", title: "Templates", body: <Templates />, description: "Saved prompts with blanks for tasks you repeat." },
  { id: "mcp", title: "MCP servers", body: <Mcp />, description: "Tools and data sources your agents can call, added once for Claude and Codex." },
  { id: "inbox", title: "Inbox", body: <InboxSettings /> },
  { id: "models", title: "Models", body: <Models />, description: "Which model runs Orbit's small background tasks, and the optional local server." },
  { id: "voice", title: "Voice", body: <Voice />, description: "Dictate prompts, talk hands-free, and have replies read aloud. Speech is recognised on this computer." },
  { id: "remote", title: "Remote", body: <Remote />, description: "Connect to SSH hosts and Docker sandboxes where a workspace's agent can run instead of this PC." },
  { id: "mobile", title: "Mobile", body: <Mobile />, description: "Watch and steer your workspaces from the Orbit phone app." },
  { id: "usage", title: "Usage", body: <UsageSection /> },
  { id: "data", title: "Storage", body: <Data /> },
  { id: "shortcuts", title: "Keyboard shortcuts", body: <Shortcuts /> },
  { id: "about", title: "About", body: <About /> },
];

type SectionIdAndBody = { id: SectionId; title: string; body: React.ReactNode; description?: string };
const groups = settingsGroups.map(({ title, ids }) => ({
  title,
  items: ids.map((id) => SECTIONS.find((section) => section.id === id)!),
}));
const ordered = groups.flatMap((group) => group.items);

export function Settings() {
  const scroller = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string>("general");
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<SectionId[] | null>(null);
  const settingsLoaded = useApp((s) => s.settings !== null);
  const settingsError = useApp((s) => s.settingsError);
  const requestedSection = useApp((s) => s.settingsSection);
  const visible = (item: SectionIdAndBody) => !matches || matches.includes(item.id);
  const first = ordered.find(visible);

  function search(text: string) {
    setQuery(text);
    const hits = !text.trim() ? null : groups.flatMap((group) => group.items.filter((item) => {
      const body = document.getElementById(`settings-${item.id}`);
      const labels = Array.from(body?.querySelectorAll<HTMLElement>("[data-setting-label], h3, [aria-label]") ?? [],
        (el) => el.dataset.settingLabel ?? el.getAttribute("aria-label") ?? el.textContent ?? "");
      return matchesSettings(text, group.title, item.title, item.description ?? "", item.id, ...labels);
    }).map((item) => item.id));
    setMatches(hits);
    setActive(hits?.[0] ?? "general");
    scroller.current?.scrollTo(0, 0);
    navigation.current?.scrollTo(0, 0);
  }

  function jump(id: string, focus = false) {
    const section = document.getElementById(`settings-${id}`);
    if (!section) return;
    if (focus) section.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
    setActive(id);
  }

  useLayoutEffect(() => {
    if (!settingsLoaded || !requestedSection) return;
    if (query) {
      search("");
      return;
    }
    jump(requestedSection, true);
    useApp.setState({ settingsSection: null });
  }, [settingsLoaded, requestedSection, query]);

  useEffect(() => {
    navigation.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onScroll = () => {
    const box = scroller.current;
    if (!box || !first) return;
    const top = box.getBoundingClientRect().top + 100;
    let current = first.id;
    const bottom = box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    for (const item of ordered.filter(visible)) {
      const section = document.getElementById(`settings-${item.id}`);
      if (section && (bottom || section.getBoundingClientRect().top <= top)) current = item.id;
    }
    setActive(current);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const s = useApp.getState();
      if (s.paletteOpen || s.newWorkspaceOpen || document.querySelector('[role="dialog"],[role="menu"]')) return;
      const target = e.target as HTMLElement | null;
      if (target?.matches("input,textarea,select")) target.blur();
      else s.closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <main className="@container/settings flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line px-4" data-tauri-drag-region>
        <h1 className="text-[14px] font-semibold">Settings</h1>
        <label className="flex h-8 min-w-0 max-w-md flex-1 items-center gap-2 rounded border border-line bg-raised px-2 focus-within:border-mute">
          <Search className="size-3.5 shrink-0 text-mute" />
          <input type="search" aria-label="Search settings" placeholder="Search settings"
            disabled={!settingsLoaded} value={query} onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                search("");
              } else if (e.key === "Enter" && first) {
                e.preventDefault();
                jump(first.id, true);
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-mute" />
        </label>
        <Button className="ml-auto" onClick={() => useApp.getState().closeSettings()}>Close <Kbd>Esc</Kbd></Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav ref={navigation} aria-label="Settings sections" className="w-48 shrink-0 space-y-4 overflow-y-auto border-r border-line bg-panel px-2 py-4 @min-[960px]/settings:w-56">
          {groups.map(({ title, items }) => items.some(visible) && (
            <div key={title}>
              <h2 className="mb-1 px-2 text-[12px] font-medium text-mute">{title}</h2>
              {items.filter(visible).map((s) => (
                <ListRow key={s.id} data-settings-nav={s.id} aria-controls={`settings-${s.id}`}
                  onClick={(e) => jump(s.id, e.detail === 0)}
                  aria-current={active === s.id ? "true" : undefined}
                  className={cn("pl-4", active === s.id ? "bg-hover font-medium text-fg" : "text-dim")}>
                  {s.title}
                </ListRow>
              ))}
            </div>
          ))}
        </nav>
        <div ref={scroller} onScroll={onScroll} className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[760px] px-4 pb-24 pt-5 @min-[960px]/settings:px-8">
            {!settingsLoaded && !settingsError && <Skeleton label="Loading settings" />}
            {!settingsLoaded && settingsError && (
              <div className="flex items-start gap-3 py-6">
                <ErrorState>Couldn’t load settings. {settingsError}</ErrorState>
                <Button onClick={() => void useApp.getState().loadSettings()}>Retry</Button>
              </div>
            )}
            {settingsLoaded && !first && (
              <div role="status" className="flex flex-col items-center gap-3 py-12 text-[13px] text-dim">
                No settings found
                <Button variant="primary" onClick={() => search("")}>Clear search</Button>
              </div>
            )}
            {settingsLoaded && ordered.map((s) => (
              <div key={s.id} hidden={!visible(s)}>
                <Section id={s.id} title={s.title} description={s.description}>{s.body}</Section>
              </div>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
