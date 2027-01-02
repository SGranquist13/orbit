import { togglePin } from "./Sidebar";
import { ToolboxCommands } from "./toolbox/PaletteItems";
import { openPostmortem } from "./Postmortem";
import { useDetail } from "../stores/detail";
import { TranscriptSearch } from "./TranscriptSearch";
import { shareRun } from "./ShareRun";
import { showChangeRecord } from "./ChangeRecord";
import { useTranscriptNavigation } from "../stores/transcriptNavigation";
import { commands, formerTitle, executeCommand } from "../lib/keybindings";
import { useKeybindingLabels } from "../lib/useKeybinding";
import { isTauri } from "../lib/env";
import { useCode } from "../stores/code";
import { explorerAction, type ExplorerAction } from "./code/Explorer";
import { showInFolder } from "../lib/openExternal";
import { Command } from "cmdk";
import { useEffect, useState } from "react";
import { Headphones, Layers, Mic, Volume2, SquareArrowOutUpRight, AlarmClock, Archive, CalendarClock, Check, Cpu, FolderPlus, FolderSymlink, Gauge, GitBranch, GitMerge, GitPullRequest, History, ListChecks, Minimize2, Package, Paperclip, Play, Plug, Plus, Rocket, Server, RotateCcw, ScanSearch, Shrink, Smartphone, Sparkles, Square, Tag, Trash2, Undo2, UserPlus, UserRound, Zap, Download, ShieldCheck } from "lucide-react";
import { snoozeOptions } from "../lib/attention";
import { confirmAction } from "../lib/confirm";
import { openSelectedInEditor } from "../lib/openEditor";
import { goalApi, orchestratorApi, api, activeProfile, workspacePackItems, type Workspace } from "../lib/ipc";
import { useApp } from "../stores/app";
import { BULK_LABEL, type BulkAction } from "../lib/bulk";
import { runBulk } from "../stores/bulk";
import { collectTasks, taskIdOf, useTasks, type TaskDialogKind } from "../stores/tasks";
import { useStacks } from "../stores/stacks";
import { useRelease } from "../stores/release";
import { usePrReview } from "../stores/prReview";
import { startDevServer, stopDevServer } from "../stores/scripts";
import { useVoice } from "../stores/voice";
import { pickAttachFolder, requestAttachImage } from "./Chat";
import { pickRepo } from "./Sidebar";
import { askToTrust } from "./ProjectTrust";
import { cancelWaiting } from "../lib/waiting";
import { debugFromClipboard } from "../lib/debugPaste";
import { reportProblem } from "../lib/reportProblem";
import { AgentIcon } from "./ui";
import { ChatDot } from "./Sidebar";
import { mergeLabel, mergeQuestion } from "../lib/merge";
import { canMerge as mergeable } from "../lib/shipState";
import { usePreview } from "../stores/preview";
function askAboutTask(ws: Workspace, kind: TaskDialogKind) {
  useApp.getState().setView("tasks");
  useTasks.setState({ dialog: { id: taskIdOf(ws), kind } });
}
function addChatToTask(ws: Workspace) {
  const task = collectTasks().find((t) => t.id === taskIdOf(ws));
  if (!task) return;
  useApp.setState({ newWorkspacePrefill: { repoId: task.repoId, prompt: "", task: { id: task.id, goal: task.goal } }, newWorkspaceOpen: true });
}

export function Palette() {
  const keyLabel = useKeybindingLabels();
  const codeView = useApp((s) => s.view === "code");
  const codeRoot = useCode((s) => s.roots.find((r) => r.path === s.activeRoot));
  const codeRel = codeRoot?.activeRel;
  const codeBuffer = useCode((s) => codeRoot && codeRel ? s.buffers[`${codeRoot.path}|${codeRel}`] : undefined);
  const workspaces = useApp((s) => s.workspaces);
  const repos = useApp((s) => s.repos);
  const skills = useApp((s) => s.skills);
  const profiles = useApp((s) => s.profiles);
  const orchestrations = useApp(s => s.orchestrations);
  const orchestration = Object.values(orchestrations).find(o => o.leadWorkspaceId === useApp.getState().selectedId);
  const attemptGroups = useApp((s) => s.attemptGroups);
  const bulkCount = useApp((s) => s.bulk.length);
  // The approval "Answer the pending approval" opens: the open workspace's, else the oldest.
  const pendingApproval = useApp((s) => s.approvals.find((a) => a.workspaceId === s.selectedId) ?? s.approvals[0]);
  const [search, setSearch] = useState(() => useTranscriptNavigation.getState().searchRequested ? "?" : "");
  const searchRequested = useTranscriptNavigation(s => s.searchRequested);
  useEffect(() => { if (searchRequested) { setSearch("?"); useTranscriptNavigation.setState({ searchRequested: false }); } }, [searchRequested]);
  const selectedId = useApp((s) => s.selectedId);
  const goal = useApp(s => selectedId ? s.goals[selectedId] : undefined);
  const selected = workspaces.find((w) => w.id === selectedId);
  const pr = useApp((s) => (selectedId ? s.prs[selectedId] : undefined));
  const currentProfile = selected && activeProfile(profiles, selected);
  const close = () => useApp.getState().setPaletteOpen(false);
  const openSettingsAt = (section: string) => useApp.getState().openSettingsAt(section);
  const prAct = (fn: () => Promise<unknown>) =>
    void fn()
      .catch((e) => useApp.getState().setError(String(e)))
      .finally(() => selectedId && void useApp.getState().refreshPr(selectedId));
  const openPr = pr && pr.state === "OPEN" ? pr : null;
  const mergeMethod = useApp((s) => s.settings?.mergeMethod);
  const hasStack = useStacks((s) => !!(selectedId && s.stacks[selectedId]));
  const canMerge = mergeable(openPr);
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const item =
    "flex min-h-9 cursor-default items-center gap-2.5 rounded px-3 py-1 text-[13px] text-dim data-[selected=true]:bg-hover data-[selected=true]:text-fg";
  const heading =
    "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-mute";
  // Opens the chat rather than answering: nothing is allowed before the command has been seen.
  const answer = pendingApproval && (
    <Command.Item className={item} value={`Answer the pending approval (allow or deny pending action: ${pendingApproval.summary.slice(0, 200)})`}
      onSelect={run(() => useApp.getState().select(pendingApproval.workspaceId))}>Answer the pending approval</Command.Item>
  );
  return (
    <TranscriptSearch search={search} setSearch={setSearch} close={close}>
          {workspaces.length > 0 && (
            <Command.Group heading={search ? "Chats" : "Recent"} className={heading}>
              {(search ? workspaces : workspaces.slice(0, 5)).map((w) => (
                <Command.Item
                  key={w.id}
                  value={"workspace:" + w.id} keywords={[w.name, w.branch]}
                  className={item}
                  onSelect={run(() => useApp.getState().select(w.id))}
                >
                  <ChatDot ws={w} />
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  <span className="text-[12px] text-mute">{repos.find((r) => r.id === w.repoId)?.name}</span>
                  <AgentIcon agent={w.agent} className="size-3" />
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {/* Before anything is typed, only the likely commands; typing searches all of them. */}
          {!search && (
            <Command.Group heading="Suggested" className={heading}>
              {answer}
              {commands.filter((c) => ["workbench.newWorkspace", "views.inbox", "views.control", "workbench.settings"].includes(c.id)).map((c) => (
                <Command.Item key={c.id} value={c.title} keywords={[formerTitle(c.id)]} className={item} onSelect={run(() => { window.setTimeout(() => executeCommand(c.id), 0); })}>
                  <span className="min-w-0 flex-1">{c.title}</span><span className="text-[11px] text-mute">{keyLabel(c.id)}</span>
                </Command.Item>
              ))}
              <Command.Item className={item} value="Search all chats" keywords={["Search all transcripts"]} onSelect={() => setSearch("?")}>Search all chats</Command.Item>
              <p className="px-3 py-2 text-[12px] text-mute">Type to find every other command.</p>
            </Command.Group>
          )}
          {search && <>
          <Command.Group heading="Commands" className={heading}>
            <Command.Item className={item} keywords={["Search all transcripts"]} onSelect={() => setSearch("?")}>Search all chats</Command.Item>
            {selectedId && <Command.Item className={item} keywords={["Share run as HTML"]} onSelect={run(() => shareRun(selectedId))}>Share chat as HTML...</Command.Item>}
            {selectedId && <Command.Item className={item} value="Change record" keywords={["audit plan tested reviewed decisions"]} onSelect={run(() => showChangeRecord(selectedId))}>Change record</Command.Item>}
            {selected && selected.status !== "running" && goal?.status !== "running" && <Command.Item className={item} onSelect={run(() => { useApp.getState().select(selected.id); window.setTimeout(() => window.dispatchEvent(new Event("orbit-start-goal")), 50); })}>Start a goal in this chat</Command.Item>}
            {goal?.status === "running" && <Command.Item className={item} onSelect={run(() => prAct(() => goalApi.pause(goal.id)))}>Pause goal</Command.Item>}
            {goal && ["paused", "stuck"].includes(goal.status) && <Command.Item className={item} onSelect={run(() => prAct(() => goalApi.resume(goal.id)))}>Resume goal</Command.Item>}
            {goal && !["done", "failed", "stopped"].includes(goal.status) && <Command.Item className={item} onSelect={run(() => prAct(() => goalApi.stop(goal.id)))}>Stop goal</Command.Item>}
            {commands.filter((c) => !c.id.startsWith("voice.") && !["workbench.searchTranscripts", "workbench.shareRun"].includes(c.id)).map((c) => <Command.Item key={c.id} value={`${c.title} ${formerTitle(c.id)} ${c.id} Open ${c.title} Toggle ${c.title}`} className={item} onSelect={run(() => {
              // Restore the editor after the palette unmounts before invoking editor commands.
              window.setTimeout(() => executeCommand(c.id), 0);
            })}><span className="min-w-0 flex-1">{c.title}</span><span className="text-[11px] text-mute">{keyLabel(c.id)}</span></Command.Item>)}
          </Command.Group>
          {repos.length > 0 && (
            <Command.Group heading="Release" className={heading}>
              {repos.map((r) => (
                <Command.Item key={r.id} className={item} value={`Release ${r.name}... (cut a release: bump version, changelog, tag)`} onSelect={run(() => void useRelease.getState().open(r.id))}>
                  <Tag className="size-3.5" /> Release {r.name}...
                </Command.Item>
              ))}
            </Command.Group>
          )}
          <Command.Group heading="Insights" className={heading}>
            {selected && <Command.Item className={item} value="Why did this run go wrong? Postmortem" onSelect={run(() => openPostmortem(selected.id))}>Why did this run go wrong?</Command.Item>}
            <Command.Item className={item} value="Outcomes and prompt analytics" onSelect={run(() => { try { sessionStorage.setItem("usage:tab", "outcomes"); } catch { /* storage unavailable */ } window.dispatchEvent(new Event("orbit-usage-outcomes")); openSettingsAt("usage"); })}>Outcomes and prompt analytics</Command.Item>
            {selected && <Command.Item className={item} value="Change chat model" keywords={["workspace"]} onSelect={run(() => {
              useApp.getState().select(selected.id);
              window.setTimeout(() => document.querySelector<HTMLButtonElement>("[data-composer-model]:not(:disabled)")?.click(), 0);
            })}>Change chat model</Command.Item>}
            {selected && <Command.Item className={item} value={selected.pinned ? "Unpin chat" : "Pin chat"} keywords={["workspace"]} onSelect={run(() => void togglePin(selected))}>{selected.pinned ? "Unpin chat" : "Pin chat"}</Command.Item>}
            {selected && <Command.Item className={item} value="How much to show in a chat (just the answers, steps, everything, thinking)" onSelect={run(() => { useApp.getState().select(selected.id); useDetail.getState().cycle(); })}>Change how much a chat shows</Command.Item>}
            {selected && <Command.Item className={item} value="Add a chat to this task (agent, session)" onSelect={run(() => addChatToTask(selected))}>Add a chat to this task</Command.Item>}
            {selected && <Command.Item className={item} value="Edit this task's goal (rename, purpose, what is it for)" onSelect={run(() => askAboutTask(selected, "goal"))}>Edit this task's goal...</Command.Item>}
            {selected && <Command.Item className={item} value="Combine this task with another (merge, group chats)" onSelect={run(() => askAboutTask(selected, "combine"))}>Combine this task with another...</Command.Item>}
            <Command.Item className={item} value="Copy diagnostics" onSelect={run(() => void api.diagnostics().then(text => navigator.clipboard.writeText(text)).catch(e => useApp.getState().setError(String(e))))}>Copy diagnostics</Command.Item>
            <Command.Item className={item} value="Show welcome (tour and setup again)" onSelect={run(() => useApp.setState({ welcomeOpen: true }))}>Show welcome</Command.Item>
            <Command.Item className={item} value="Report a problem (bug, feedback, issue)" onSelect={run(() => reportProblem())}>Report a problem</Command.Item>
            <Command.Item className={item} value="Limit on tasks waiting for you (attention, hold automatic work)" onSelect={run(() => openSettingsAt("inbox:attentionLimit"))}>Limit on waiting tasks</Command.Item>
            <Command.Item className={item} value="Weekly digest settings" onSelect={run(() => openSettingsAt("general:weeklyDigest"))}>Weekly digest settings</Command.Item>
            <Command.Item className={item} value="Orbit MCP server settings" onSelect={run(() => useApp.getState().openPlugins("MCP servers"))}>Orbit MCP server settings</Command.Item>
          </Command.Group>
          <Command.Group heading="Conflicts and dependencies" className={heading}>
            <Command.Item className={item} value="Conflict forecast (which tasks will conflict, which chats, workspaces, merge order)" onSelect={run(() => useApp.getState().setView("tasks"))}>Show which tasks will conflict</Command.Item>
            {selected && <Command.Item className={item} value="Waiting for another task (blocked, blocker, depends on)" onSelect={run(() => askAboutTask(selected, "waits"))}>Mark this task as waiting for another...</Command.Item>}
            {selected && <Command.Item className={item} value="Start after... (queue a new task until this chat or workspace merges or finishes)" onSelect={run(() => useApp.setState({ newWorkspaceOpen: true, newWorkspacePrefill: { prompt: "", repoId: selected.repoId, afterWorkspaceId: selected.id } }))}>Start after...</Command.Item>}
            {selected?.afterWorkspaceId && <Command.Item className={item} value="Cancel waiting (start now manually, keep the prompt in the message box, composer)" onSelect={run(() => prAct(() => cancelWaiting(selected.id)))}>Cancel waiting</Command.Item>}
          </Command.Group>
          <Command.Group heading="Templates and backlog" className={heading}>
            <Command.Item className={item} value="New from template..." onSelect={run(() => useApp.setState({ newWorkspaceOpen: true, newWorkspacePrefill: { prompt: "", pickTemplate: true } }))}>New from template...</Command.Item>
            <Command.Item className={item} value="Debug from clipboard (stack trace or screenshot, opens the Debugger)" onSelect={run(() => void debugFromClipboard())}>Debug from clipboard</Command.Item>
            <Command.Item className={item} value="Manage templates" onSelect={run(() => useApp.getState().openSettingsAt("templates"))}>Manage templates</Command.Item>
            <Command.Item className={item} value="Open backlog" onSelect={run(() => useApp.getState().openBacklog(selected?.repoId))}>Open backlog</Command.Item>
          </Command.Group>
          {pendingApproval && (
            <Command.Group heading="Approvals" className={heading}>
              {answer}
            </Command.Group>
          )}
          {bulkCount > 0 && (
            <Command.Group heading={`Selected chats (${bulkCount})`} className={heading}>
              {(["message", "sync", "ship", "archive", "dismiss"] as BulkAction[]).map((a) => (
                <Command.Item key={a} className={item} value={`${BULK_LABEL[a]} selected chats (bulk, workspaces)`} onSelect={run(() => (a === "message" ? useApp.getState().setBulkComposer(true) : void runBulk(a)))}>
                  {BULK_LABEL[a]}
                </Command.Item>
              ))}
              <Command.Item className={item} value="Clear selection (bulk)" onSelect={run(() => useApp.getState().clearBulk())}>Clear selection</Command.Item>
            </Command.Group>
          )}
          <ToolboxCommands className={heading} item={item} run={run} />
          <Command.Group heading="Split into parts" className={heading}>
            <Command.Item className={item} keywords={["Orchestrate orchestration"]} onSelect={run(() => useApp.getState().openNewOrchestration())}>Split a task into parts...</Command.Item>
            {orchestration?.status === "proposed" && <Command.Item className={item} keywords={["orchestration"]} onSelect={run(() => prAct(() => orchestratorApi.start(orchestration.id)))}>Start split</Command.Item>}
            {orchestration?.status === "paused" && <Command.Item className={item} onSelect={run(() => prAct(() => orchestratorApi.start(orchestration.id)))}>Resume interrupted split</Command.Item>}
            {orchestration && ["proposed", "paused", "running", "merging"].includes(orchestration.status) && <Command.Item className={item} keywords={["orchestration"]} onSelect={run(() => prAct(() => orchestratorApi.cancel(orchestration.id)))}>Cancel split</Command.Item>}
          </Command.Group>
          <Command.Group heading="Attempts" className={heading}>
            <Command.Item className={item} value="New chat with attempts… (Best of N)" keywords={["New workspace"]} onSelect={run(() => useApp.getState().newWorkspaceWithAttempts())}>New chat with attempts…</Command.Item>
            {Object.values(attemptGroups).filter((g) => g.status === "running").map((g) => (
              <Command.Item key={g.id} className={item} value={`Compare attempts ${g.prompt}`} onSelect={run(() => useApp.getState().openAttempts(g.id))}>
                <span className="shrink-0">Compare attempts</span>
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-mute">{g.prompt.split("\n")[0]}</span>
              </Command.Item>
            ))}
          </Command.Group>
          <Command.Group heading="Code" className={heading}>
            {selected && <Command.Item className={item} value="Toggle pair mode" onSelect={run(() => { const s = useApp.getState().settings; void api.setPair(selected.id, !(s?.pairWorkspaces[selected.id] ?? s?.pairDefault ?? false)).then(settings => useApp.setState({ settings })).catch(e => useApp.getState().setError(String(e))); })}>Toggle pair mode</Command.Item>}
            {selected && (["Open this chat in Code", "Watch the agent"] as const).map((title) => <Command.Item key={title} className={item} value={title} keywords={["workspace"]} onSelect={run(() => { void useCode.getState().openRoot(selected.path, { workspaceId: selected.id }).then(() => { if (title === "Watch the agent") useCode.getState().setMode(useCode.getState().activeRoot!, "watch"); useApp.getState().setView("code"); }); })}>{title}</Command.Item>)}
            {codeView && <>
              {codeRoot && <>
                {([
                  ["Clear marks", () => useCode.getState().clearMarks()],
                ] as [string, () => void][]).map(([title, action]) => (
                  <Command.Item key={title} className={item} value={title} onSelect={run(action)}>{title}</Command.Item>
                ))}
                <Command.Item className={item} value="Close folder in Code" onSelect={run(() => { void useCode.getState().closeRoot(codeRoot.path); })}>Close folder in Code</Command.Item>
                {([["new-folder", "New folder"], ["rename", "Rename entry"], ["delete", "Delete entry"], ["copy-path", "Copy relative path"], ["reveal", "Reveal in Explorer"]] as [ExplorerAction, string][]).map(([action, title]) => <Command.Item key={action} className={item} value={title} onSelect={run(() => explorerAction(action))}>{title}</Command.Item>)}
              </>}
              {codeRoot && !isTauri() && <Command.Item className={item} value="Simulate agent edit (mock)" onSelect={run(() => window.dispatchEvent(new CustomEvent("orbit-simulate-agent-edit")))}>Simulate agent edit (mock)</Command.Item>}
              {codeRel && <>
                <Command.Item className={item} value="Pin preview tab" onSelect={run(() => useCode.getState().pin(codeRel))}>Pin preview tab</Command.Item>
                <Command.Item className={item} value="Reload file from disk" onSelect={run(() => { void useCode.getState().reloadFromDisk(codeRel, undefined, true); })}>Reload file from disk</Command.Item>
                <Command.Item className={item} value="Reveal file in Explorer" onSelect={run(() => { void showInFolder(`${codeRoot!.path}/${codeRel}`); })}>Reveal file in Explorer</Command.Item>
                {codeBuffer?.dirty && codeBuffer.diskChanged && <Command.Item className={item} value="Keep mine (overwrite on next save)" onSelect={run(() => { void useCode.getState().keepMine(codeRel); })}>Keep mine (overwrite on next save)</Command.Item>}
              </>}
            </>}
          </Command.Group>
          <Command.Group heading="Actions" className={heading}>
            <Command.Item className={item} value="Refresh model lists" onSelect={run(() => { void useApp.getState().loadModels(true); })}>
              <Cpu className="size-3.5" /> Refresh model lists
            </Command.Item>
            <Command.Item className={item} value="Review changes and pull requests" onSelect={run(() => useApp.getState().setView("review"))}>
              <GitPullRequest className="size-3.5" /> Review changes and pull requests
            </Command.Item>
            {selected && (
              <Command.Item
                className={item}
                value={`Review this chat's changes ${selected.name}`}
                keywords={["workspace"]}
                onSelect={run(() => {
                  useApp.getState().setView("review");
                  void usePrReview.getState().open({ kind: "local", workspaceId: selected.id });
                })}
              >
                <GitPullRequest className="size-3.5" /> Review this chat's changes
              </Command.Item>
            )}
            <Command.Item className={item} value="New routine (schedule a message)" onSelect={run(() => useApp.getState().newRoutine())}>
              <Plus className="size-3.5" /> New routine
            </Command.Item>
            <Command.Item
              className={item}
              onSelect={run(() => {
                useApp.getState().setView("issues");
                useApp.getState().setTicketOpen(true);
              })}
            >
              <Plus className="size-3.5" /> New ticket
            </Command.Item>
            <Command.Item className={item} onSelect={run(() => void pickRepo())}>
              <FolderPlus className="size-3.5" /> Add project
            </Command.Item>
            {repos.filter((r) => !r.trusted).map((r) => (
              <Command.Item key={r.id} className={item} value={`Trust project ${r.name} ${r.path}`} onSelect={run(() => askToTrust(r.id))}>
                <ShieldCheck className="size-3.5" /> Trust project: {r.name}
              </Command.Item>
            ))}
            {selectedId && (
              <>
                <Command.Item
                  className={item}
                  value="Schedule message… (run the composer text later)"
                  onSelect={run(() => {
                    useApp.getState().select(selectedId);
                    useApp.getState().setScheduleOpen(true);
                  })}
                >
                  <CalendarClock className="size-3.5" /> Schedule message…
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Snooze this workspace for 1 hour"
                  onSelect={run(() => void useApp.getState().snooze(selectedId, snoozeOptions()[0].until))}
                >
                  <AlarmClock className="size-3.5" /> Snooze this workspace for 1 hour
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => void pickAttachFolder(selectedId))}>
                  <FolderSymlink className="size-3.5" /> Attach folder…
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Attach file… (image, PDF, text to the message)"
                  onSelect={run(() => {
                    useApp.getState().select(selectedId);
                    window.setTimeout(requestAttachImage, 50);
                  })}
                >
                  <Paperclip className="size-3.5" /> Attach file…
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => useApp.getState().setRelatedOpen(true))}>
                  <Sparkles className="size-3.5" /> Find related projects
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Compact context (summarise the conversation)"
                  onSelect={run(() => void useApp.getState().compactSession(selectedId))}
                >
                  <Minimize2 className="size-3.5" /> Compact context
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Undo last turn (drop its save point)"
                  onSelect={run(() => {
                    void confirmAction("Undo the last turn? Its save-point commit and any uncommitted edits since are discarded.", "Undo").then(
                      (ok) => void (ok && useApp.getState().undoLastTurn(selectedId)),
                    );
                  })}
                >
                  <Undo2 className="size-3.5" /> Undo last turn
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Rewind to previous turn (restore code and conversation)"
                  onSelect={run(() => void useApp.getState().rewindOneTurn(selectedId))}
                >
                  <History className="size-3.5" /> Rewind to previous turn
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Sync with base now (rebase onto the base branch)"
                  onSelect={run(() => void useApp.getState().syncNow(selectedId))}
                >
                  <GitBranch className="size-3.5" /> Sync with base now
                </Command.Item>
                <Command.Item className={item} value="Open in external editor (VS Code, Cursor, Zed)" onSelect={run(() => openSelectedInEditor())}>
                  <SquareArrowOutUpRight className="size-3.5" /> Open in external editor
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Run checks"
                  onSelect={run(() => {
                    api.runChecks(selectedId).catch((e) => useApp.getState().setError(String(e)));
                  })}
                >
                  <ListChecks className="size-3.5" /> Run checks
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Simplify changes (find and apply simplifications)"
                  onSelect={run(() => {
                    const s = useApp.getState();
                    s.setSimplifyOpen(true);
                    // An explicit command starts the read-only pass unless one is already underway or waiting.
                    api
                      .simplifyState(selectedId)
                      .then((st) => (st.phase === "idle" ? s.simplifyFind(selectedId) : undefined))
                      .catch((e) => s.setError(String(e)));
                  })}
                >
                  <Shrink className="size-3.5" /> Simplify changes
                </Command.Item>
                <Command.Item className={item} value="Run dev server (start the repo run script)" onSelect={run(() => void startDevServer(selectedId, useApp.getState().setError))}>
                  <Play className="size-3.5" /> Run dev server
                </Command.Item>
                <Command.Item className={item} value="Stop dev server" onSelect={run(() => stopDevServer(selectedId, useApp.getState().setError))}>
                  <Square className="size-3.5" /> Stop dev server
                </Command.Item>
                {openPr && (
                  <Command.Item
                    className={item}
                    value="Run AI review (read-only review of this branch)"
                    onSelect={run(() => {
                      const s = useApp.getState();
                      s.setShipOpen(true);
                      void s.runReview(selectedId);
                    })}
                  >
                    <ScanSearch className="size-3.5" /> Run AI review
                  </Command.Item>
                )}
                {selected?.status === "running" && (
                  <Command.Item className={item} value="Stop agent (interrupt the running turn)" onSelect={run(() => void useApp.getState().interrupt(selectedId))}>
                    <Square className="size-3.5" /> Stop agent
                  </Command.Item>
                )}
                {(pr === null || openPr) && (
                  <Command.Item className={item} value="Ship: commit, push, draft PR" onSelect={run(() => void useApp.getState().ship(selectedId))}>
                    <Rocket className="size-3.5" /> {pr === null ? "Ship: commit, push, draft PR" : "Ship: push updates"}
                  </Command.Item>
                )}
                {openPr && openPr.checks.failed > 0 && (
                  <Command.Item className={item} value="Fix CI (fix failing checks)" onSelect={run(() => void useApp.getState().runSkill(selectedId, "shipkit:fix-ci"))}>
                    <Rocket className="size-3.5" /> Fix checks
                  </Command.Item>
                )}
                {openPr && openPr.mergeable === "CONFLICTING" && (
                  <Command.Item className={item} value="Rebase (resolve conflicts with base)" onSelect={run(() => void useApp.getState().runSkill(selectedId, "shipkit:rebase"))}>
                    <GitBranch className="size-3.5" /> Rebase
                  </Command.Item>
                )}
                {openPr && (
                  <Command.Item className={item} value="Address comments (PR review comments)" onSelect={run(() => void api.addressComments(selectedId).catch(e => useApp.getState().setError(String(e))))}>
                    <Rocket className="size-3.5" /> Address comments
                  </Command.Item>
                )}
                {!hasStack && (
                  <Command.Item className={item} value="Split into stack (split this change into a stack of small PRs)" onSelect={run(() => { useApp.getState().setShipOpen(true); void useStacks.getState().plan(selectedId); })}>
                    <Layers className="size-3.5" /> Split into stack
                  </Command.Item>
                )}
                {hasStack && (
                  <Command.Item className={item} value="Restack now (rebase the stack onto base)" onSelect={run(() => { useApp.getState().setShipOpen(true); void useStacks.getState().restack(selectedId); })}>
                    <Layers className="size-3.5" /> Restack now
                  </Command.Item>
                )}
                {openPr?.isDraft && (
                  <Command.Item className={item} value="Mark PR ready for review" onSelect={run(() => prAct(() => api.markPrReady(selectedId, openPr.number)))}>
                    <Check className="size-3.5" /> Mark PR ready for review
                  </Command.Item>
                )}
                {openPr && (
                  <Command.Item className={item} value="Request a reviewer (pull request approval)" onSelect={run(() => {
                    usePreview.getState().setTab(selectedId, false);
                    useApp.getState().setShipOpen(true);
                    window.setTimeout(() => document.querySelector<HTMLButtonElement>('[data-testid="ship-reviewers"] button[aria-expanded="false"]')?.click(), 50);
                  })}>
                    <UserPlus className="size-3.5" /> Request a reviewer
                  </Command.Item>
                )}
                {openPr && canMerge && (
                  <Command.Item
                    className={item}
                    value={`${mergeLabel(mergeMethod)} PR`}
                    onSelect={run(() => {
                      void confirmAction(mergeQuestion(mergeMethod, openPr.number), "Merge").then((ok) => {
                        if (!ok) return;
                        prAct(async () => {
                          const out = await api.mergePr(selectedId, openPr.number);
                          if (out?.archived) useApp.getState().removeWorkspace(selectedId);
                        });
                      });
                    })}
                  >
                    <GitMerge className="size-3.5" /> {mergeLabel(mergeMethod)} PR
                  </Command.Item>
                )}
                <Command.Item
                  className={item}
                  value="Archive chat (archive workspace, delete its worktree)"
                  onSelect={run(() => void useApp.getState().archiveWorkspace(selectedId))}
                >
                  <Archive className="size-3.5" /> Archive chat…
                </Command.Item>
                <Command.Item
                  className={item}
                  value="New session (with hand-off brief when enabled)"
                  onSelect={run(() => void useApp.getState().newSession(selectedId))}
                >
                  <RotateCcw className="size-3.5" /> New session
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Dictate (speak a prompt, voice input microphone)"
                  onSelect={run(() => {
                    useApp.getState().select(selectedId);
                    void useVoice.getState().toggleDictation(selectedId);
                  })}
                >
                  <Mic className="size-3.5" /> Dictate
                  <span className="ml-auto text-[11px] text-mute">{keyLabel("voice.dictate")}</span>
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Toggle hands-free (talk to the agent, replies read aloud)"
                  onSelect={run(() => {
                    useApp.getState().select(selectedId);
                    void useVoice.getState().toggleHandsFree(selectedId);
                  })}
                >
                  <Headphones className="size-3.5" /> Toggle hands-free
                </Command.Item>
                <Command.Item
                  className={item}
                  value="Read last reply aloud (text to speech)"
                  onSelect={run(() => useVoice.getState().readLastReply(selectedId))}
                >
                  <Volume2 className="size-3.5" /> Read last reply aloud
                </Command.Item>
              </>
            )}
            <Command.Item
              className={item}
              value="Pair a phone (Mobile settings)"
              onSelect={run(() => openSettingsAt("mobile"))}
            >
              <Smartphone className="size-3.5" /> Pair a phone
            </Command.Item>
            <Command.Item
              className={item}
              value="Remote targets (SSH hosts and Docker sandboxes, Remote settings)"
              onSelect={run(() => openSettingsAt("remote"))}
            >
              <Server className="size-3.5" /> Remote targets
            </Command.Item>
            <Command.Item
              className={item}
              value="Local models (Ollama, Models settings)"
              onSelect={run(() => openSettingsAt("models:localProvider"))}
            >
              <Cpu className="size-3.5" /> Local models
            </Command.Item>
            <Command.Item className={item} value="Stop speaking (cancel read aloud)" onSelect={run(() => useVoice.getState().stopSpeaking())}>
              <Square className="size-3.5" /> Stop speaking
            </Command.Item>
            <Command.Item className={item} value="Set up voice… (download speech recognition natural voice models)" onSelect={run(() => useVoice.getState().openSetup())}>
              <Mic className="size-3.5" /> Set up voice…
            </Command.Item>
            <Command.Item className={item} value="Voice settings (microphone, speech model, read aloud)" onSelect={run(() => openSettingsAt("voice"))}>
              <Mic className="size-3.5" /> Voice settings
            </Command.Item>
            <Command.Item className={item} value="Show plan limits usage 5-hour weekly" onSelect={run(() => useApp.getState().openSettingsAt("usage"))}>
              <Gauge className="size-3.5" /> Show plan limits
            </Command.Item>
            <Command.Item className={item} value="Open MCP servers" onSelect={run(() => useApp.getState().openPlugins("MCP servers"))}>
              <Plug className="size-3.5" /> Open MCP servers
            </Command.Item>
            <Command.Item className={item} value="Archived workspaces (restore) Inbox Library finished" onSelect={run(() => {
              try { sessionStorage.setItem("inbox:tab", "library"); } catch { /* unavailable */ }
              useApp.getState().setView("inbox");
              window.dispatchEvent(new CustomEvent("orbit-inbox-tab", { detail: "library" }));
            })}>
              <History className="size-3.5" /> Archived workspaces
            </Command.Item>
            <Command.Item className={item} value="Clean up merged worktrees" onSelect={run(() => openSettingsAt("data"))}>
              <Trash2 className="size-3.5" /> Clean up merged worktrees
            </Command.Item>
            <Command.Item className={item} value="Check for updates (About settings)" onSelect={run(() => openSettingsAt("about"))}>
              <Download className="size-3.5" /> Check for updates
            </Command.Item>
            <Command.Item className={item} value="Open Plugins Skills" onSelect={run(() => useApp.getState().openPlugins())}>
              <Package className="size-3.5" /> Open Plugins
            </Command.Item>
            <Command.Item className={item} onSelect={run(() => useApp.getState().openPlugins("Installed packs"))}>
              <Package className="size-3.5" /> Manage skill packs
            </Command.Item>
            {selected && (
              <Command.Item className={item} onSelect={run(() => useApp.getState().openPlugins("Installed packs"))}>
                <Package className="size-3.5" /> Skill packs for this workspace
              </Command.Item>
            )}
          </Command.Group>
          {selectedId && workspacePackItems(profiles, selected).length > 0 && (
            <Command.Group heading="Profile" className={heading}>
              {workspacePackItems(profiles, selected)
                .filter((p) => p.id !== currentProfile?.id)
                .map((p) => (
                  <Command.Item
                    key={p.id}
                    value={`Switch profile: ${p.name} ${p.description}`}
                    title={`${p.name}\n${p.description}`}
                    className={item}
                    onSelect={run(() => void useApp.getState().setProfile(selectedId, p.id))}
                  >
                    <UserRound className="size-3.5 shrink-0" />
                    <span className="min-w-0 max-w-[75%] shrink-0 truncate">Switch profile: {p.name}</span>
                    <span className="min-w-0 flex-1 truncate text-[11.5px] text-mute">{p.description}</span>
                  </Command.Item>
                ))}
            </Command.Group>
          )}
          {selectedId && skills.length > 0 && (
            <Command.Group heading="Run skill in this workspace" className={heading}>
              {workspacePackItems(skills, selected).map((s) => (
                <Command.Item
                  key={s.id}
                  value={`/${s.id} ${s.description}`}
                  title={`/${s.id}\n${s.description}`}
                  className={item}
                  onSelect={run(() => void useApp.getState().runSkill(selectedId, s.id))}
                >
                  <Zap className="size-3.5 shrink-0 text-accent" />
                  <span className="min-w-0 max-w-[75%] shrink-0 truncate text-[12px]">/{s.id}</span>
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-mute">{s.description}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          </>}
    </TranscriptSearch>
  );
}
