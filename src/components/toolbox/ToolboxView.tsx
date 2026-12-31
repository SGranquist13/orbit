// Agent Toolbox: runs and the toolboxes they use.
import { useEffect } from "react";
import { useToolbox } from "../../stores/toolbox";
import { PageHeader, Tabs } from "../ui";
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
      <PageHeader title="Agent Toolbox" note="Preview" tabs={<Tabs value={tab} options={["Runs", "Toolboxes"] as const} onChange={(next) => useToolbox.setState({ tab: next })} />} />
      {tab === "Runs" ? <RunsTab /> : <LibraryTab />}
    </main>
  );
}
