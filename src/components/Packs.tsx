import { IconButton, Tabs } from "./ui";
import { Mcp } from "./settings/Mcp";
import { openLink } from "../lib/openExternal";
import { LoaderCircle, Pin, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { confirmAction } from "../lib/confirm";
import { api, type McpServer, type Pack, type Workspace } from "../lib/ipc";
import { useApp } from "../stores/app";
import { Button, cn, PageTitle } from "./ui";

export function Packs() {
  const packs = useApp((s) => s.packs);
  const skills = useApp((s) => s.skills);
  const pins = useApp((s) => s.pins);
  const savingPins = useApp(s => s.savingPins);
  const workspace = useApp((s) => s.workspaces.find((w) => w.id === s.selectedId));
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const tab = useApp(s => s.pluginTab);
  const close = useApp(s => s.closePlugins);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !useApp.getState().paletteOpen) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
      await useApp.getState().loadSkills();
    } catch (e) {
      useApp.getState().setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const install = (u: string) =>
    act(`install:${u}`, async () => {
      await api.installPack(u);
      setUrl("");
    });

  const filtered = useMemo(() => {
    const q = query.toLowerCase();
    const list = q
      ? skills.filter((s) => s.id.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      : skills;
    // Pinned first so the chip set is easy to review.
    return [...list].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)));
  }, [skills, query, pins]);
  const packsOn = packs.filter((p) => p.enabled).length;
  const serversOn = mcpServers.filter((m) => m.enabled).length;
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

  return (
    <main data-testid="plugins" className="flex min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-4 px-6 py-3">
        <h1 className="mr-auto text-[15px] font-semibold">Plugins</h1>
        <Tabs value={tab} options={["Skills", "MCP servers", "Installed packs"] as const}
          onChange={next => useApp.getState().openPlugins(next)} />
        <IconButton label="Close Plugins" onClick={close} />
      </header>
      {tab === "Installed packs" && <section className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-[808px] space-y-3 p-6">
            <div className="pb-2">
              <PageTitle sub="A pack adds skills and commands to your agents.">
                {packs.length ? `${count(packsOn, "pack")} on` : "No packs yet"}
              </PageTitle>
              {workspace && (
                <p className="mt-2 text-[13px] text-mute">
                  Turning a pack off under <span className="break-words text-dim">{workspace.name}</span> affects only that chat, from your next message.
                </p>
              )}
            </div>
            {packs.map((p) => (
              <PackRow key={p.name} pack={p} workspace={workspace} busy={busy} act={act} />
            ))}

            <form
              className="flex gap-2 pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (url.trim()) void install(url.trim());
              }}
            >
              <input aria-label="Pack repository"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="Add a pack: https://github.com/owner/skills-repo"
                className="h-9 min-w-0 flex-1 rounded-lg bg-panel px-3 text-[13px] placeholder:text-mute"
              />
              <Button variant="primary" type="submit" disabled={!url.trim() || !!busy}>
                {busy === `install:${url.trim()}` && <LoaderCircle className="size-3.5 animate-spin" />}
                Add
              </Button>
            </form>
            <p className="px-1 text-[12px] leading-relaxed text-mute">Only add packs you trust: they can run commands on your computer in Claude chats.</p>
          </div>
        </section>}
      {tab === "MCP servers" && <section className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-[808px] space-y-2 p-6">
          <div className="pb-2">
            <PageTitle sub="Servers give agents extra tools, like a browser or a database.">
              {serversOn ? `${count(serversOn, "server")} on` : "No servers on"}
            </PageTitle>
          </div>
          <Mcp onServers={setMcpServers} />
            {workspace && serversOn > 0 && (
              <>
                <p className="pt-6 text-[14px] font-semibold">In {workspace.name}</p>
                <p className="text-[12px] text-mute">Changes apply to new sessions in this chat only.</p>
                {mcpServers.filter((m) => m.enabled).map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-3 rounded-lg bg-panel px-4 py-3">
                    <span className="min-w-0 truncate text-[13px] font-medium">{m.name}</span>
                    <Toggle
                      label={`Enable ${m.name} in this workspace`}
                      disabled={!!busy}
                      on={!workspace.disabledMcpServers.includes(m.id)}
                      onChange={(on) => void act(`mcp:${m.id}`, async () => {
                        const disabled = workspace.disabledMcpServers.filter((x) => x !== m.id);
                        if (!on) disabled.push(m.id);
                        useApp.getState().upsertWorkspace(await api.setWorkspaceMcpServers(workspace.id, disabled));
                      })}
                    />
                  </div>
                ))}
              </>
            )}

        </div>
      </section>}
      {tab === "Skills" && <section className="mx-auto flex min-h-0 w-full max-w-[808px] flex-1 flex-col px-6 pt-6">
          <div className="pb-4">
            <PageTitle sub="Pin the ones you use to keep them by the message box.">
              {skills.length ? `${count(skills.length, "thing")} your agents can do` : "No skills yet"}
            </PageTitle>
          </div>
          {skills.length === 0 ? (
            <div><Button variant="primary" onClick={() => useApp.getState().openPlugins("Installed packs")}>Add a pack</Button></div>
          ) : (
            <>
              <label className="flex h-9 shrink-0 items-center gap-2 rounded-lg bg-panel px-3 focus-within:outline-1 focus-within:outline-dim">
                <Search className="size-3.5 text-mute" />
                <input
                  aria-label="Search skills"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search skills and commands"
                  className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none focus-visible:!outline-none placeholder:text-mute"
                />
              </label>
              <ul className="min-h-0 flex-1 overflow-y-auto py-2">
                {filtered.map((s) => {
                  const pinned = pins.includes(s.id);
                  return (
                    <li key={s.id} className="group flex items-start gap-3 rounded-lg px-3 py-2.5 hover:bg-hover">
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[13px] leading-relaxed text-fg" title={s.description}>{s.description || `/${s.id}`}</p>
                        <p className="mt-0.5 break-all text-[12px] text-mute">
                          <span className="font-mono">/{s.id}</span>{s.kind === "command" && " · command"}
                        </p>
                      </div>
                      <button
                        disabled={savingPins}
                        onClick={() => void useApp.getState().togglePin(s.id)}
                        aria-label={(pinned ? "Unpin " : "Pin ") + s.id}
                        aria-pressed={pinned}
                        title={pinned ? "Unpin from composer" : "Pin to composer"}
                        className={cn(
                          "grid size-8 shrink-0 place-items-center rounded-lg transition-opacity hover:bg-raised",
                          pinned ? "text-accent" : "text-mute opacity-0 hover:text-fg focus-visible:text-fg focus-visible:opacity-100 group-hover:opacity-100",
                        )}
                      >
                        <Pin className={cn("size-3.5", pinned && "fill-current")} />
                      </button>
                    </li>
                  );
                })}
                {filtered.length === 0 && (
                  <li className="flex flex-col items-center gap-3 p-8 text-[13px] text-mute">
                    Nothing matches “{query}”.
                    <Button onClick={() => setQuery("")}>Clear search</Button>
                  </li>
                )}
              </ul>
            </>
          )}
        </section>}
    </main>
  );
}

function PackRow({ pack, workspace, busy, act }: { pack: Pack; workspace?: Workspace; busy: string | null; act: (key: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const key = (k: string) => `${k}:${pack.name}`;
  return (
    <div data-pack={pack.name} className="rounded-lg bg-panel p-4">
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate text-[14px] font-semibold">{pack.name}</span>
        {pack.builtin && <span className="shrink-0 text-[12px] text-mute">Built in</span>}
        <span className="flex-1" />
        {!pack.builtin && (
          <>
            <IconBtn title="Update (git pull)" onClick={() => void act(key("update"), () => api.updatePack(pack.name))}>
              <RefreshCw className={cn("size-3.5", busy === key("update") && "animate-spin")} />
            </IconBtn>
            <IconBtn
              title="Remove pack"
              onClick={async () => {
                if (await confirmAction(`Remove the ${pack.name} pack? Its folder is deleted.`, "Remove")) {
                  void act(key("remove"), () => api.removePack(pack.name));
                }
              }}
            >
              <Trash2 className="size-3.5" />
            </IconBtn>
          </>
        )}
        <Toggle label={`Enable ${pack.name} globally`} disabled={!!busy} on={pack.enabled} onChange={(on) => void act(key("toggle"), () => api.setPackEnabled(pack.name, on))} />
      </div>
      {pack.description && <p className="mt-1 text-[13px] leading-relaxed text-dim">{pack.description}</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 text-[12px] text-mute">
        <span>{pack.skillCount} skills</span>
        <span>{pack.commandCount} commands</span>
        <span className="font-mono">/{pack.plugin}:…</span>
        {pack.source && (
          <button className="truncate hover:text-dim" onClick={() => void openLink(pack.source!.replace(/\.git$/, ""))}>
            Source ↗
          </button>
        )}
      </div>
      {workspace && (
        <div className="mt-3 flex items-center justify-between gap-3 text-[12px] text-mute">
          <span className="min-w-0 truncate">In {workspace.name}</span>
          {pack.enabled ? (
            <Toggle
              label={`Enable ${pack.name} in this workspace`}
              title={workspace.status === "running" ? "Wait for the current turn to finish" : undefined}
              disabled={!!busy || workspace.status === "running"}
              on={!workspace.disabledPacks.includes(pack.name)}
              onChange={(on) => void act(key("workspace"), async () => {
                const disabled = workspace.disabledPacks.filter((name) => name !== pack.name);
                if (!on) disabled.push(pack.name);
                useApp.getState().upsertWorkspace(await api.setWorkspacePacks(workspace.id, disabled));
              })}
            />
          ) : <span>Off everywhere</span>}
        </div>
      )}
    </div>
  );
}

function IconBtn({ title, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return <IconButton label={title} {...props} />;
}

function Toggle({ on, onChange, label, title, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; title?: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-label={label}
      title={title}
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn("relative h-4 w-7 shrink-0 rounded-md transition-colors disabled:opacity-40", on ? "bg-accent" : "bg-line-strong")}
    >
      <span className={cn("absolute top-0.5 size-3 rounded-sm transition-all", on ? "left-3.5 bg-accent-fg" : "left-0.5 bg-fg")} />
    </button>
  );
}
