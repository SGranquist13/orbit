import { BackForward } from "./BackForward";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useApp } from "../stores/app";
import { Search } from "lucide-react";
import { settingsGroups, matchesSettings, type SectionId } from "../lib/settingsNavigation";
import { Button, cn, IconButton, ListRow, ErrorState, PageColumn, Skeleton } from "./ui";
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
  { id: "general", title: "General", body: <General />, description: "Which agent starts new work, and when Orbit tells you." },
  { id: "editor", title: "Appearance and editor", body: <Editor />, description: "How Orbit and the code editor look." },
  { id: "agents", title: "Permissions and tools", body: <Agents />, description: "What agents may do on this PC." },
  { id: "repos", title: "Project setup", body: <WorktreeSetup />, description: "What to run when a chat starts in a project." },
  { id: "git", title: "Git", body: <Git />, description: "How work is saved, checked and merged." },
  { id: "github", title: "GitHub", body: <GitHub />, description: "Pull requests, checks and issues." },
  { id: "integrations", title: "Linear and Slack", body: <Integrations />, description: "Start work from a Linear issue or a Slack message." },
  { id: "review", title: "Review", body: <ReviewSettings />, description: "How changes look, and which pull requests you see." },
  { id: "skills", title: "Skills & roles", body: <Skills />, description: "Extra commands and ways of working for your agents." },
  { id: "templates", title: "Templates", body: <Templates />, description: "Saved prompts. Pick one in New chat, or type # in the message box." },
  { id: "mcp", title: "MCP servers", body: <Mcp />, description: "Extra tools your agents can use." },
  { id: "inbox", title: "Inbox", body: <InboxSettings />, description: "How much may wait for you, and what to suggest next." },
  { id: "models", title: "Models", body: <Models />, description: "For Orbit's small background tasks. Coding stays on Claude or Codex." },
  { id: "voice", title: "Voice", body: <Voice />, description: "Talk instead of typing. Speech stays on this computer." },
  { id: "remote", title: "Remote", body: <Remote />, description: "Run agents on another machine or in Docker." },
  { id: "mobile", title: "Mobile", body: <Mobile />, description: "Follow and steer chats from your phone." },
  { id: "usage", title: "Usage", body: <UsageSection />, description: "What your agents have used." },
  { id: "data", title: "Storage", body: <Data />, description: "Archived chats and the space Orbit takes." },
  { id: "shortcuts", title: "Keyboard shortcuts", body: <Shortcuts />, description: "Select a shortcut to change it." },
  { id: "about", title: "About", body: <About />, description: "Version, updates and folders." },
];

type SectionIdAndBody = { id: SectionId; title: string; body: React.ReactNode; description?: string };
const groups = settingsGroups.map(({ title, ids }) => ({
  title,
  items: ids.map((id) => SECTIONS.find((section) => section.id === id)!),
}));
const ordered = groups.flatMap((group) => group.items);

const labelled = "[data-setting-label], h3, [aria-label]";
const labelOf = (el: HTMLElement) => el.dataset.settingLabel ?? el.getAttribute("aria-label") ?? el.textContent ?? "";

/** Opens every folded part around a control, so it can be seen. */
function unfold(el: Element) {
  for (let box = el.closest("details"); box; box = box.parentElement?.closest("details") ?? null) box.open = true;
}

export function Settings() {
  const scroller = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string>("general");
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<SectionId[] | null>(null);
  // A control to show once its section is on screen: a setting's name, or what was searched for.
  const [target, setTarget] = useState<{ field?: string; text?: string } | null>(null);
  const settingsLoaded = useApp((s) => s.settings !== null);
  const settingsError = useApp((s) => s.settingsError);
  const requestedSection = useApp((s) => s.settingsSection);
  const visible = (item: SectionIdAndBody) => !matches || matches.includes(item.id);
  const first = ordered.find(visible);
  const shown = matches && !matches.includes(active as SectionId) ? first?.id : active;

  function search(text: string) {
    setQuery(text);
    const hits = !text.trim() ? null : groups.flatMap((group) => group.items.filter((item) => {
      const body = document.getElementById(`settings-${item.id}`);
      const labels = Array.from(body?.querySelectorAll<HTMLElement>(labelled) ?? [], labelOf);
      return matchesSettings(text, group.title, item.title, item.description ?? "", item.id, ...labels);
    }).map((item) => item.id));
    setMatches(hits);
    setActive(hits?.[0] ?? "general");
    setTarget(hits?.length ? { text } : null);
    scroller.current?.scrollTo(0, 0);
    navigation.current?.scrollTo(0, 0);
  }

  function jump(id: string, focus = false) {
    const section = document.getElementById(`settings-${id}`);
    if (!section) return;
    setActive(id);
    setTarget(query.trim() ? { text: query } : null);
    scroller.current?.scrollTo(0, 0);
    if (focus) requestAnimationFrame(() => section.focus({ preventScroll: true }));
  }

  useLayoutEffect(() => {
    if (!settingsLoaded || !requestedSection) return;
    if (query) {
      search("");
      return;
    }
    // "section" or "section:setting", so a link can land on one control inside a folded part.
    const [id, field] = requestedSection.split(":");
    jump(id, true);
    if (field) setTarget({ field });
    useApp.setState({ settingsSection: null });
  }, [settingsLoaded, requestedSection, query]);

  useLayoutEffect(() => {
    const section = shown && document.getElementById(`settings-${shown}`);
    if (!section || !target) return;
    const hit = target.field
      ? section.querySelector<HTMLElement>(`[data-setting="${target.field}"]`)
      : Array.from(section.querySelectorAll<HTMLElement>(labelled)).find((el) => matchesSettings(target.text ?? "", labelOf(el)));
    if (!hit) return;
    unfold(hit);
    hit.scrollIntoView({ block: "nearest" });
  }, [shown, target]);

  useEffect(() => {
    navigation.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [shown]);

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
    <main className="@container/settings flex min-w-0 flex-1 bg-bg">
      <div className="flex w-52 shrink-0 flex-col @min-[960px]/settings:w-60">
        <header className="flex min-h-14 shrink-0 items-center pl-4 pr-2" data-tauri-drag-region>
          <h1 className="flex-1 text-[15px] font-semibold">Settings</h1>
          <BackForward />
        </header>
        <label className="mx-2 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-raised px-2">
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
        <nav ref={navigation} aria-label="Settings sections" className="min-h-0 flex-1 space-y-6 overflow-y-auto px-2 py-4">
          {groups.map(({ title, items }) => items.some(visible) && (
            <div key={title}>
              <h2 className="mb-1 px-2 text-[12px] font-medium text-mute">{title}</h2>
              {items.filter(visible).map((s) => (
                <ListRow key={s.id} data-settings-nav={s.id} aria-controls={`settings-${s.id}`}
                  onClick={(e) => jump(s.id, e.detail === 0)}
                  aria-current={shown === s.id ? "true" : undefined}
                  className={cn("rounded-[8px]", shown === s.id ? "bg-raised font-medium text-fg" : "text-dim hover:text-fg")}>
                  {s.title}
                </ListRow>
              ))}
            </div>
          ))}
        </nav>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-14 shrink-0 items-center justify-end px-5" data-tauri-drag-region>
          <IconButton label="Close" title="Close (Esc)" onClick={() => useApp.getState().closeSettings()} />
        </header>
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]">
          <PageColumn className="pb-24">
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
              <div key={s.id} hidden={shown !== s.id}>
                <Section id={s.id} title={s.title} description={s.description}>{s.body}</Section>
              </div>
            ))}
          </PageColumn>
        </div>
      </div>
    </main>
  );
}
