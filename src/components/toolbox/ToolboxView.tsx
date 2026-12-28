// Agent Toolbox: runs and the toolboxes they use.
import { useEffect } from "react";
import { useToolbox } from "../../stores/toolbox";
import { Tabs } from "../ui";
import { LibraryTab } from "./Library";
import { RunsTab } from "./RunsTab";

export function ToolboxView() {
  const tab = useToolbox((s) => s.tab);
  useEffect(() => {
    void useToolbox.getState().init();
    // Commit messages and handoff choices come from the library.
    void useToolbox.getState().loadToolboxes();
  }, []);
  return (
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line px-4" data-tauri-drag-region>
        <h1 className="mr-auto truncate text-[15px] font-semibold">Agent Toolbox <span className="ml-1 align-middle text-[11px] font-medium text-mute">Preview</span></h1>
        <Tabs value={tab} options={["Runs", "Toolboxes"] as const} onChange={(next) => useToolbox.setState({ tab: next })} />
      </header>
      {tab === "Runs" ? <RunsTab /> : <LibraryTab />}
    </main>
  );
}
