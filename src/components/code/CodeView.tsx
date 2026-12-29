import { TimeTravelBar, HistoricalFile } from "./TimeTravel";
import { useTimeTravel } from "../../stores/timeTravel";
import { commands, registerHandler } from "../../lib/keybindings";
import { runEditorCommand } from "../../lib/code/keymap";
import { useEffect, useRef, useState } from "react";
import { FolderOpen, Search } from "lucide-react";
import { useCode } from "../../stores/code";
import { useApp } from "../../stores/app";
import { Button, ListRow, PageHeader } from "../ui";
import { ChatDot } from "../Sidebar";
import { FolderSwitcher, openCodeFolder } from "./FolderSwitcher";
import { Explorer } from "./Explorer";
import { EditorTabs } from "./EditorTabs";
import { EditorPane } from "./EditorPane";
import { BottomPanel } from "./BottomPanel";
import { AgentStrip, ActivityTimeline } from "./AgentActivity";
import { useKeybinding } from "../../lib/useKeybinding";
import { codePanels } from "../../lib/code/panels";
import { REMOTE_NOTE } from "../TargetBadge";
import { QuickOpen } from "./QuickOpen";

export function CodeView() {
  const frame = useRef<HTMLElement>(null);
  const [space, setSpace] = useState(0);
  const shortcut = useKeybinding("code.quickOpen");
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSpace(entry.contentRect.width));
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  const historical = useTimeTravel(s => s.root === useCode.getState().activeRoot && !!s.turn);
  const explorerHidden = useCode((s) => s.explorerHidden);
  const explorerFocus = useCode((s) => s.explorerFocus);
  const active = useApp((s) => s.view === "code");
  const root = useCode((s) => s.activeRoot),
    preferredWidth = useCode((s) => s.explorerWidth),
    quickOpen = useCode((s) => s.quickOpen);
  const activityOpen = useCode((s) => s.activityOpen),
    activityWidth = useCode((s) => s.activityWidth);
  const { stacked, width, maxWidth } = codePanels(space, preferredWidth, explorerHidden, activityOpen ? activityWidth : 0);
  const resize = (delta: number) => useCode.getState().setExplorerWidth(Math.min(maxWidth, width + delta));
  const workspaces = useApp((s) => s.workspaces);
  useEffect(() => {
    if (active && explorerFocus && root) {
      document.querySelector<HTMLElement>('[role="tree"]')?.focus();
      useCode.setState({ explorerFocus: 0 });
    }
  }, [active, explorerFocus, root]);
  useEffect(() => {
    const off = commands.filter((c) => c.when === "editor").map((c) => registerHandler(c.id, () => runEditorCommand(c.id)));
    return () => off.forEach((unregister) => unregister());
  }, []);
  useEffect(() => {
    void useCode.getState().init();
  }, []);

  return (
    <main ref={frame} data-code-view={active ? "" : undefined} className="@container/code flex min-w-0 flex-1 flex-col bg-bg">
      <div className="shrink-0 border-b border-line">
        <PageHeader title="Code">
          <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <FolderSwitcher />
            <AgentStrip />
            {root && (
              <button
                title={shortcut ? `Find file (${shortcut})` : "Find file"}
                className="ml-auto flex shrink-0 items-center gap-2 rounded px-2 py-1 text-[13px] text-dim hover:bg-hover hover:text-fg"
                onClick={() => useCode.getState().setQuickOpen(true)}
              >
                <Search className="size-3.5" />
                Find file
              </button>
            )}
          </div>
        </PageHeader>
      </div>
      {!root && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto px-6">
          <FolderOpen className="size-9 text-mute" strokeWidth={1.5} />
          <h2 className="text-center text-[15px] font-semibold">Open a folder or a chat</h2>
          <Button variant="primary" onClick={() => void openCodeFolder()}>
            <FolderOpen className="size-3.5" />
            Open folder
          </Button>
          {workspaces.length > 0 && (
            <div className="mt-2 w-full max-w-md border-t border-line pt-2">
              {workspaces.slice(0, 5).map((w) => (
                <ListRow key={w.id} disabled={!!w.targetId} title={w.targetId ? REMOTE_NOTE : w.path}
                  onClick={() => void useCode.getState().openRoot(w.path, { workspaceId: w.id })}>
                  <ChatDot ws={w} />
                  <span className="truncate">{w.name}</span>
                  <span className="ml-auto truncate text-[12px] text-mute">{w.targetId ? "Remote" : w.branch}</span>
                </ListRow>
              ))}
            </div>
          )}
        </div>
      )}
      <div className={!root ? "hidden" : stacked
        ? "grid min-h-0 flex-1 grid-cols-[auto_3px_minmax(0,1fr)] grid-rows-[minmax(0,3fr)_minmax(0,2fr)]"
        : "flex min-h-0 flex-1"}>
        <aside
          hidden={explorerHidden}
          style={{ width: explorerHidden ? 0 : width }}
          className={explorerHidden ? "hidden" : "flex min-w-0 shrink-0 flex-col"}
        >
          <Explorer />
        </aside>
        <div
          hidden={explorerHidden}
          role="separator"
          aria-label="Explorer width"
          aria-orientation="vertical"
          aria-valuenow={width}
          aria-valuemin={160}
          aria-valuemax={maxWidth}
          tabIndex={0}
          className="col-start-2 row-span-2 row-start-1 w-[3px] shrink-0 cursor-col-resize border-r border-line hover:bg-line-strong focus:bg-line-strong"
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              resize(e.key === "ArrowRight" ? 16 : -16);
            }
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.movementX);
          }}
          onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
        />
        <section className="col-start-3 row-span-2 row-start-1 flex min-h-0 min-w-0 flex-1 flex-col">
          <EditorTabs />
          <TimeTravelBar />
          {historical ? <HistoricalFile /> : <EditorPane />}
          <BottomPanel />
        </section>
        <aside
          aria-label="Activity"
          hidden={!activityOpen}
          style={{ width: stacked ? width : activityWidth }}
          className={stacked ? "col-start-1 row-start-2 min-h-0 border-t border-line bg-panel" : "shrink-0 border-l border-line bg-panel"}
        >
          <ActivityTimeline />
        </aside>
      </div>
      {quickOpen && <QuickOpen />}
    </main>
  );
}
