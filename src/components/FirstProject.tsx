import type { AgentKind } from "../lib/ipc";
import { ProjectButtons, ToolList, useTools } from "./SetupTools";
import { OrbitHero } from "./OrbitHero";
import { IconButton, PageTitle } from "./ui";

export function FirstProject({ preferred, onAdd, onClose }: {
  preferred: AgentKind;
  onAdd: (id: string, agent: AgentKind | null) => void;
  onClose?: () => void;
}) {
  const tools = useTools(preferred);
  return <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto bg-bg p-6 [scrollbar-gutter:stable_both-edges]"
    onKeyDown={e => { if (e.key === "Escape") onClose?.(); }} data-testid="first-project">
    {onClose && <IconButton label="Close new chat" className="absolute right-4 top-4" onClick={onClose} />}
    <div className="m-auto w-full max-w-[560px]">
      <div className="on-dark -mb-3 -ml-3 -mt-4"><OrbitHero size={120} /></div>
      <div className="mt-4">
        <PageTitle sub="A project is a folder with your code in it, kept with Git. Agents work on a copy, so your own files stay as they are.">Add your first project</PageTitle>
      </div>
      <div className="mt-6"><ToolList tools={tools} /></div>
      <div className="mt-4">
        <ProjectButtons gitMissing={tools.check?.canAdd === false} onAdded={repo => onAdd(repo.id, tools.check?.agent ?? null)} />
      </div>
    </div>
  </main>;
}
