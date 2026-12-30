// The chat's "…" menu: first where the chat runs, then what you can do with it.
import { useEffect, useState } from "react";
import { Archive, Check, ChevronDown, CircleDot, ClipboardList, Code2, Container, Eye, Folder, GitBranch, Globe, Layers, Lock, Monitor, Paperclip, PenLine, Server, Share2, Shrink, Sparkles, SquareArrowOutUpRight, X } from "lucide-react";
import { api, type Attachment, type EditorInfo, type Workspace } from "../lib/ipc";
import { archiveWithWorktree } from "../lib/archive";
import { confirmAction } from "../lib/confirm";
import { editorLabel } from "../lib/openEditor";
import { openLink } from "../lib/openExternal";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { menuRow } from "../lib/menuRow";
import { useRemote } from "../lib/useRemote";
import { useApp } from "../stores/app";
import { useCode } from "../stores/code";
import { detailLevels, useDetail } from "../stores/detail";
import { usePreview } from "../stores/preview";
import { useStacks } from "../stores/stacks";
import { useTargets } from "../stores/targets";
import { shareRun } from "./ShareRun";
import { showChangeRecord } from "./ChangeRecord";
import { REMOTE_NOTE } from "./TargetBadge";
import { RunButton } from "./WorktreeScripts";
import { Menu, cn } from "./ui";

const icon = "size-4 shrink-0 text-mute";
const info = "flex min-h-7 w-full items-center gap-2.5 text-left";

export function ChatMenu({ ws, running, onClose }: { ws: Workspace; running: boolean; onClose: () => void }) {
  const keyLabel = useKeybindingLabels();
  const remote = useRemote(ws.id);
  const target = useTargets((s) => s.targets.find((t) => t.id === ws.targetId));
  useEffect(() => { if (ws.targetId) void useTargets.getState().load(); }, [ws.targetId]);
  const hasStack = useStacks((s) => !!s.stacks[ws.id]);
  const simplifyOpen = useApp((s) => s.simplifyOpen);
  const related = useApp((s) => s.related[ws.id])?.length ?? 0;
  const attachments = useApp((s) => s.attachments[ws.id]) ?? [];
  const level = useDetail((s) => s.level);
  const fail = (e: unknown) => useApp.getState().setError(String(e));
  const close = (then: () => void) => () => { onClose(); then(); };
  const Place = target?.kind === "docker" ? Container : ws.targetId ? Server : Monitor;
  const place = ws.targetId ? target?.name ?? "Remote" : "This PC";

  return (
    <Menu aria-label="Chat menu" onDismiss={onClose} className="absolute right-0 top-full z-30 mt-1.5 flex max-h-[calc(100vh-72px)] w-[290px] flex-col overflow-y-auto rounded-[14px] bg-raised p-2 shadow-pop">
      <section aria-label="Where this runs" className="mb-2 shrink-0 rounded-[10px] bg-panel p-3 text-[13px]">
        <h2 className="mb-1 text-[12px] text-mute">Where this runs</h2>
        <div className={info} data-target-badge={ws.targetId ? place : undefined}><Place className={icon} /><span className="truncate">{place}</span></div>
        <div className={info} title={ws.path}><GitBranch className={icon} /><span className="min-w-0 truncate">{ws.branch}</span></div>
        {remote && <button role="menuitem" className={cn(info, "rounded hover:text-fg")} title="Open the project in your browser" onClick={close(() => void openLink(`https://${remote}`))}><Globe className={icon} /><span className="min-w-0 truncate">{remote}</span></button>}
        {ws.issueNumber != null && <button role="menuitem" className={cn(info, "rounded")} title="Open the linked issue on GitHub" onClick={close(() => void api.issueUrl(ws.id).then(openLink).catch(fail))}><CircleDot className={icon} />Issue #{ws.issueNumber}</button>}
        {ws.linearIssue && <button role="menuitem" data-linear-chip={ws.linearIssue} className={cn(info, "rounded")} title="Open the linked issue in Linear" onClick={close(() => void api.linearIssueUrl(ws.id).then(openLink).catch(fail))}><CircleDot className={icon} />{ws.linearIssue}</button>}
      </section>
      {/* Code works on this PC's files only. */}
      <button role="menuitem" className={menuRow} disabled={!!ws.targetId} title={ws.targetId ? REMOTE_NOTE : `Open in Code (${keyLabel("views.code")})`}
        onClick={close(() => void useCode.getState().openRoot(ws.path, { workspaceId: ws.id }).then(() => useApp.getState().setView("code")).catch(fail))}>
        <Code2 className={icon} /><span className="flex-1">Open in Code</span><span className="text-[12px] text-mute">{keyLabel("views.code")}</span>
      </button>
      {!ws.targetId && <EditorRows ws={ws} onClose={onClose} />}
      {!ws.targetId && <RunButton ws={ws} />}
      <button role="menuitem" className={menuRow} disabled={!!ws.targetId} onClick={close(() => { usePreview.getState().setTab(ws.id, true); useApp.getState().setShipOpen(true); })}><Eye className={icon} />Preview</button>
      <button role="menuitem" className={menuRow} title="Find and apply simplifications in this chat's changes" onClick={close(() => useApp.getState().setSimplifyOpen(!simplifyOpen))}><Shrink className={icon} />Simplify</button>
      <button role="menuitem" className={menuRow} title="Attach another project folder so the agent can read it" onClick={close(() => void useApp.getState().pickAttachFolder(ws.id).catch(fail))}><Paperclip className={icon} />Attach a folder</button>
      {attachments.map((a) => <AttachedRow key={a.id} ws={ws} a={a} />)}
      {related > 0 && <button role="menuitem" className={menuRow} title="Projects that use, or are used by, this repository" onClick={close(() => useApp.getState().setRelatedOpen(true))}><Sparkles className={icon} />{related} related {related === 1 ? "project" : "projects"}</button>}
      <button role="menuitem" className={menuRow} onClick={close(() => { useApp.getState().setShipOpen(true); if (!hasStack) void useStacks.getState().plan(ws.id); })}><Layers className={icon} />{hasStack ? "Open the pull request stack" : "Split into smaller pull requests"}</button>
      <button role="menuitem" className={menuRow} title="What was planned, tested, reviewed and is still open" onClick={close(() => showChangeRecord(ws.id))}><ClipboardList className={icon} />Change record</button>
      <button role="menuitem" className={menuRow} onClick={close(() => shareRun(ws.id))}><Share2 className={icon} />Share this chat as HTML…</button>
      <button role="menuitem" className={menuRow} disabled={running} onClick={close(async () => {
        try {
          if (await confirmAction(`Archive "${ws.name}" and remove its worktree? The branch is kept.`, "Archive") &&
            await archiveWithWorktree(ws.id, ws.name)) useApp.getState().removeWorkspace(ws.id);
        } catch (e) { fail(e); }
      })}><Archive className={icon} />Archive…</button>
      <div className="mt-2 border-t border-line pt-2" role="group" aria-label="How much to show">
        <div className="flex justify-between px-3 pb-1 text-[12px] text-mute"><span>How much to show</span><span>{keyLabel("chat.detail")}</span></div>
        {detailLevels.map((l) => (
          <button key={l.id} role="menuitemradio" aria-checked={level === l.id} data-detail={l.id} title={l.hint} className={menuRow} onClick={() => useDetail.getState().set(l.id)}>
            <Check className={cn("size-4 shrink-0", level !== l.id && "invisible")} />{l.label}
          </button>
        ))}
      </div>
    </Menu>
  );
}

/** Open in the external editor; the arrow lists the other detected editors for once. */
function EditorRows({ ws, onClose }: { ws: Workspace; onClose: () => void }) {
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [more, setMore] = useState(false);
  const command = useApp((s) => s.settings?.editorCommand);
  const keyLabel = useKeybindingLabels();
  useEffect(() => {
    api.listEditors().then(setEditors).catch(e => useApp.getState().setError("Couldn’t detect installed editors. Choose a custom command in Settings > Editor. " + String(e)));
  }, []);
  const open = (editor?: string) => {
    onClose();
    api.openInEditor(ws.path, editor).catch((e) => useApp.getState().setError(String(e).replace(/^Error:\s*/, "")));
  };
  const name = editorLabel(editors, command);
  return (
    <>
      <div className="flex shrink-0 items-center">
        <button role="menuitem" aria-label="Open in editor" className={cn(menuRow, "min-w-0 flex-1")} onClick={() => open()}>
          <SquareArrowOutUpRight className={icon} /><span className="min-w-0 flex-1 truncate">Open in {name}</span><span className="text-[12px] text-mute">{keyLabel("workbench.openInEditor")}</span>
        </button>
        {editors.length > 1 && <button role="menuitem" aria-label="Choose editor" title="Open with another editor" aria-expanded={more} className="grid size-9 shrink-0 place-items-center rounded-lg text-mute hover:bg-hover" onClick={() => setMore(!more)}><ChevronDown className="size-4" /></button>}
      </div>
      {more && editors.map((e) => <button key={e.id} role="menuitem" className={cn(menuRow, "pl-[38px]")} onClick={() => open(e.id)}>{e.name}</button>)}
    </>
  );
}

function AttachedRow({ ws, a }: { ws: Workspace; a: Attachment }) {
  const tip = a.editable && a.worktreePath ? `${a.path}\nEditable worktree: ${a.worktreePath}\nBranch: ${a.branch}` : `${a.path}\nRead-only`;
  const Icon = a.editable ? PenLine : Lock;
  const small = "grid size-7 shrink-0 place-items-center rounded-lg text-mute hover:bg-hover hover:text-fg";
  return (
    <div className="flex h-8 shrink-0 items-center gap-1 pl-[26px] text-[13px]" title={tip}>
      <button role="menuitem" onClick={() => useApp.getState().setRelatedOpen(true)} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 text-left text-dim hover:text-fg">
        <Folder className="size-3.5 shrink-0" /><span className="truncate">{a.name}</span>
      </button>
      <button role="menuitem" aria-label={a.editable ? `Make ${a.name} read-only` : `Let the agent edit ${a.name}`} className={small}
        title={a.editable ? "Editable: click to make read-only (keeps its worktree)" : "Read-only: click to let the agent edit it in a separate worktree"}
        onClick={() => void useApp.getState().setAttachmentEditable(ws.id, a.id, !a.editable)}><Icon className="size-3.5" /></button>
      <button role="menuitem" aria-label={`Detach ${a.name}`} title="Detach folder" className={small} onClick={() => void useApp.getState().detachFolder(ws.id, a.id)}><X className="size-3.5" /></button>
    </div>
  );
}
