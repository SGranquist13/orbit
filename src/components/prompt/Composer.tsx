// The chat's prompt box: drafts, the `/` and `#` lists, attachments, voice, goals and what Send does.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Check, Container, Folder, GitBranch, ImagePlus, Lightbulb, Monitor, Plus, Server, Target, X, Zap } from "lucide-react";
import { api, goalApi, activeProfile, workspacePackItems, type Workspace } from "../../lib/ipc";
import { actionFailure, afterSuccess, errorDetail, recoveryHint } from "../../lib/actionErrors";
import { confirmAction } from "../../lib/confirm";
import { earlierPrompts } from "../../lib/completion";
import { agentTitle, fullAccess, isCore } from "../../lib/agents";
import { planFirstNote } from "../../lib/planFirst";
import { clearSentDraft, readDraft, writeDraft } from "../../lib/drafts";
import { markSending, useSending } from "../../lib/sending";
import { actionText, describeShort, formatNext } from "../../lib/routines";
import { formatTokens } from "../../lib/transcript";
import { ModelMenu } from "../ModelMenu";
import { appendPrompt, fill as fillTemplate, rankTemplates } from "../../lib/templates";
import { runToolboxCommand, type Handled } from "../../lib/toolbox/actions";
import { isToolboxCommand } from "../../lib/toolbox/slash";
import { insertAtCursor } from "../../lib/voice";
import { cancelWaiting } from "../../lib/waiting";
import { useApp } from "../../stores/app";
import { confirmTakeover } from "../../stores/toolbox";
import { useVoice, type VoiceTextDetail } from "../../stores/voice";
import { ContextMeter } from "../ContextMeter";
import { GoalCard, GoalDraft, goalChecks } from "../Goal";
import { hasApproval } from "../../lib/attention";
import { menuRow } from "../../lib/menuRow";
import { useTargets } from "../../stores/targets";
import { ChatOptions } from "./ChatOptions";
import { LimitsBadge } from "../LimitsBadge";
import { AgentIcon, Popover, agentLabel, cn } from "../ui";
import { HandsFreeBar } from "../voice/HandsFreeBar";
import { HandsFreeButton, MicButton, VoiceNotice } from "../voice/MicButton";
import { PendingStrip, useAttachments } from "./Attachments";
import { ActionToggle, RoundIcon, chip } from "./HeaderChip";
import { HistoryMenu, type Waiting } from "./HistoryMenu";
import { ImproveButton, ImproveError, useImprove } from "./ImproveButton";
import { PairChip } from "./PairChip";
import { ProfileMenu } from "./ProfileMenu";
import { Divider, PromptBox } from "./PromptBox";
import { PromptField } from "./PromptField";
import { ReviewChip } from "./ReviewChip";
import { ScheduleButton } from "./ScheduleButton";
import { SendButton, StopButton } from "./SendButton";
import { SkillChips, rankSkills, resolveSkill } from "./SkillChips";
import { SlashMenu } from "./SlashMenu";
import { Suggestions } from "./Suggestions";

export function Composer({ ws, running }: { ws: Workspace; running: boolean }) {
  const context = useApp((s) => s.usage[ws.id]?.contextTokens ?? 0);
  const [text, setText] = useState(() => readDraft(ws.id));
  const [draftOf, setDraftOf] = useState(ws.id);
  // Swapped during render, so the save below never writes one workspace's text under another.
  if (draftOf !== ws.id) { setDraftOf(ws.id); setText(readDraft(ws.id)); }
  const [more, setMore] = useState(false);
  const pins = useApp(s => s.pins);
  const profile = useApp(s => activeProfile(s.profiles,ws));
  const project = useApp(s => s.repos.find(r => r.id === ws.repoId)?.name);
  const target = useTargets(s => s.targets.find(t => t.id === ws.targetId));
  useEffect(() => { if (ws.targetId) void useTargets.getState().load(); }, [ws.targetId]);
  const waitingForYou = useApp(s => hasApproval(s.approvals, ws.id));
  const scheduleOpen = useApp(s => s.scheduleOpen);
  const templates = useApp((s) => s.templates);
  const events = useApp((s) => s.transcripts[ws.id]);
  // "Plan first": this one message runs read-only. Never carried over to another chat.
  const [planFirst, setPlanFirst] = useState(false);
  const handsFreeOn = useVoice((s) => s.handsFree.phase !== "off" && s.handsFree.workspaceId === ws.id);
  // Spoken messages are sent by hands-free itself, which would not be read-only.
  useEffect(() => { if (handsFreeOn) setPlanFirst(false); }, [handsFreeOn]);
  const [skillsOpen, setSkillsOpen] = useState(false);
  useEffect(() => { setPlanFirst(false); setSkillsOpen(false); }, [ws.id]);
  const order = profile?.skills.length ? profile.skills : pins;
  const [goalMode, setGoalMode] = useState(false);
  const [testFirst, setTestFirst] = useState(false);
  const [checks, setChecks] = useState("");
  const settings = useApp(s => s.settings);
  const [turns, setTurns] = useState(() => useApp.getState().settings?.goalDefaultTurns ?? 20);
  const [minutes, setMinutes] = useState(() => useApp.getState().settings?.goalDefaultMinutes ?? 120);
  useEffect(() => { const start = () => { setGoalMode(true); setPlanFirst(false); ref.current?.focus(); }; window.addEventListener("orbit-start-goal", start); return () => window.removeEventListener("orbit-start-goal", start); }, []);
  const sending = useSending((s) => !!s.chats[ws.id]);
  // A send started before this box opened clears the saved draft, not what is shown here.
  const wasSending = useRef({ id: ws.id, sending });
  useEffect(() => {
    const before = wasSending.current;
    wasSending.current = { id: ws.id, sending };
    if (before.id === ws.id && before.sending && !sending) setText(readDraft(ws.id));
  }, [ws.id, sending]);
  const { pending, setPending, fileInput, addFiles, removePending } = useAttachments(ws.id);
  const [highlight, setHighlight] = useState(0);
  const skills = useApp((s) => s.skills);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Dictated text lands at the cursor; with "send after dictating" on it goes straight out.
  const cursorAfter = useRef<number | null>(null);
  const autoSend = useRef<string | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  useEffect(() => {
    const onVoice = (e: Event) => {
      const d = (e as CustomEvent<VoiceTextDetail>).detail;
      if (d.workspaceId !== ws.id || d.handled) return;
      d.handled = true;
      const el = ref.current;
      const cur = textRef.current;
      const r = insertAtCursor(cur, el?.selectionStart ?? cur.length, el?.selectionEnd ?? cur.length, d.text);
      cursorAfter.current = r.cursor;
      if (!d.partial && useApp.getState().settings?.voiceAutoSend) autoSend.current = r.value;
      setText(r.value);
      el?.focus();
    };
    window.addEventListener("orbit-voice-text", onVoice);
    return () => window.removeEventListener("orbit-voice-text", onVoice);
  }, [ws.id]);
  useLayoutEffect(() => {
    if (cursorAfter.current === null) return;
    ref.current?.setSelectionRange(cursorAfter.current, cursorAfter.current);
    cursorAfter.current = null;
  }, [text]);
  useEffect(() => {
    if (autoSend.current !== null && autoSend.current === text) {
      autoSend.current = null;
      void send();
    }
  });

  // Autocomplete only while typing the first token of a slash command.
  const typedQuery = /^\/(\S*)$/.exec(text)?.[1];
  // The Skills button opens the same list over whatever is typed, which then becomes the skill's input.
  const slashQuery = skillsOpen ? "" : typedQuery;
  const skillMatches = slashQuery === undefined ? [] : rankSkills(workspacePackItems(skills, ws), slashQuery).sort((a,b) => Number(order.includes(b.id)) - Number(order.includes(a.id))).slice(0, 8);
  // `#` at the start does the same for task templates: Enter inserts the text with its defaults filled, blanks left to type over.
  const hashQuery = skillsOpen ? undefined : /^#([^\n]*)$/.exec(text)?.[1];
  const templateMatches = hashQuery === undefined ? [] : rankTemplates(templates, hashQuery).slice(0, 8);
  const toolboxMatches = slashQuery === undefined || !"toolbox".startsWith(slashQuery.toLowerCase()) ? [] : [
    ["plan", "<task>", "Plan a task and wait for your approval"],
    ["implement", "[--run=<id>]", "Implement the approved plan"],
    ["stop", undefined, "Stop the working run"],
  ].map(([sub, hint, desc]) => ({ key: `toolbox:${sub}`, label: `/toolbox ${sub}`, hint, desc: desc!, tag: "toolbox", insert: `/toolbox ${sub} ` }));
  const matches = [
    ...toolboxMatches,
    ...skillMatches.map((s) => ({ key: s.id, label: `/${s.id}`, hint: s.argumentHint, desc: s.description, tag: s.kind, insert: `/${s.id} ` })),
    ...templateMatches.map((t) => ({ key: t.id, label: t.name, hint: undefined, desc: t.body.replace(/\s+/g, " "), tag: "template", insert: fillTemplate(t.body, {}, true) })),
  ];
  useEffect(() => setHighlight(0), [slashQuery, hashQuery, skillsOpen]);
  const improve = useImprove(ws.repoId, ws.id, text, setText);
  const [toolboxNote, setToolboxNote] = useState<Handled | null>(null);
  useEffect(() => setToolboxNote(null), [ws.id]);

  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    // Completion is a nicety: without the list it offers less, so a failure is not worth a banner.
    api.recentPrompts(ws.repoId).then((list) => { if (live) setRecent(list); }, () => {});
    return () => { live = false; };
  }, [ws.repoId]);
  const earlier = useMemo(() => earlierPrompts(events ?? []), [events]);
  const candidates = useMemo(() => [...earlier, ...recent, ...templates.map((t) => t.body)], [earlier, recent, templates]);
  const routines = useApp((s) => s.routines);
  const waiting: Waiting[] = [
    ...(ws.queuedPrompt ? [{ id: "queued", text: ws.queuedPrompt, when: "Starts after another task", action: "Cancel and edit",
      onAction: () => void cancelWaiting(ws.id).catch((e) => useApp.getState().setError(String(e))) }] : []),
    ...routines.filter((r) => r.standingWorkspaceId === ws.id && r.enabled).map((r) => ({
      id: r.id, text: actionText(r.action), when: `${describeShort(r.schedule)}, next ${formatNext(r.nextRunAt)}`, action: "Cancel",
      onAction: () => void (async () => {
        try {
          if (!await confirmAction(`Cancel "${actionText(r.action)}"? It will not be sent.`, "Cancel message")) return;
          await api.deleteRoutine(r.id);
          await useApp.getState().refreshRoutines();
        } catch (e) { useApp.getState().setError(errorDetail(e)); }
      })(),
    })),
  ];
  const fresh = !!events && !events.some((e) => e.event.type === "userMessage");

  // Draft is per workspace and survives switching away.
  useEffect(() => {
    // In the Inbox the keys move through the list; R goes to the box.
    if (useApp.getState().view !== "inbox") ref.current?.focus();
  }, [ws.id]);

  // A cancelled "start after" hands its held prompt back through here.
  useEffect(() => {
    const onDraft = (e: Event) => {
      const d = (e as CustomEvent<{ workspaceId: string; text: string }>).detail;
      if (d.workspaceId === ws.id) setText(d.text);
    };
    window.addEventListener("orbit-set-draft", onDraft);
    return () => window.removeEventListener("orbit-set-draft", onDraft);
  }, [ws.id]);

  const [draftUnsaved, setDraftUnsaved] = useState(false);
  useEffect(() => {
    setDraftUnsaved(!writeDraft(ws.id, text));
  }, [text, ws.id]);

  const uploading = pending.some((p) => !p.image && !p.file && !p.error);
  const ready = pending.filter((p) => p.image || p.file);
  const slashCmd = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
  // Skills are sent as a command: attachments can't ride along.
  const isSkill = !!slashCmd && !!resolveSkill(skills, slashCmd[1]);
  const failedUpload = pending.find(p => p.error);
  const isCommand = text.trim().startsWith("/");
  // Read-only is a property of the whole turn, so it cannot join a running one or a command.
  const planProblem = !planFirst ? "" : running ? "Plan first waits for this turn to finish." :
    isCommand ? "Plan first works with a plain message, not a command. Turn it off to send this." : "";
  const canSend = !planProblem && !sending && !failedUpload && (!goalMode || (!!text.trim() && turns > 0 && minutes > 0 && ready.length === 0)) && (!!text.trim() || ready.length > 0) && !uploading && !(isSkill && ready.length > 0);

  const send = async () => {
    const t = text.trim();
    if (!canSend) return;
    const sent = pending;
    const setSending = (on: boolean) => markSending(ws.id, on);
    setSending(true);
    const shown = useApp.getState().error;
    // Toolbox commands are the app's: they never reach the agent.
    if (isToolboxCommand(t)) {
      const result = sent.length ? { ok: false, message: "A /toolbox command can't take attachments. Remove them first." } : await runToolboxCommand(t, ws);
      setToolboxNote(result);
      if (result?.ok) {
        clearSentDraft(ws.id, text);
        setText(current => current === text ? "" : current);
      }
      setSending(false);
      return;
    }
    setToolboxNote(null);
    const slash = /^\/(\S+)\s*([\s\S]*)$/.exec(t);
    const skill = slash && resolveSkill(skills, slash[1]);
    // Skills and goals ask on their own way out.
    if (!await confirmTakeover(ws.id, goalMode)) { setSending(false); return; }
    try {
      // Unknown slash commands pass through untouched (e.g. Claude's own /compact).
      if (goalMode) { await goalApi.start(ws.id, t, goalChecks(checks), turns, undefined, minutes, testFirst); setGoalMode(false); }
      else if (skill) await api.runSkill(ws.id, skill.id, slash[2]);
      else {
        const images = sent.flatMap((p) => (p.image ? [p.image] : []));
        const files = sent.flatMap((p) => (p.file ? [p.file] : []));
        await api.sendMessage(ws.id, t, images, files, planFirst);
        setPlanFirst(false);
      }
      useApp.setState(s => ({ error: afterSuccess(s.error, shown, "Couldn’t send the message.", "Couldn’t start the goal.") }));
      // A slow response must not overwrite edits or remove files added while sending.
      clearSentDraft(ws.id, text);
      setText(current => current === text ? "" : current);
      setPending(current => current.filter(item => !sent.includes(item)));
      for (const p of sent) if (p.preview) URL.revokeObjectURL(p.preview);
    } catch (e) {
      useApp.getState().setError(actionFailure(goalMode ? "Couldn’t start the goal." : "Couldn’t send the message.", e,
        "Your draft is still here. Check the conversation before retrying."));
    } finally {
      setSending(false);
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.items].flatMap((i) => (i.kind === "file" ? [i.getAsFile()].filter((f): f is File => !!f) : []));
    if (files.length === 0) return;
    e.preventDefault();
    addFiles(files);
  };

  // Puts the chosen text in the box; the first blank left over is selected so typing replaces it.
  const insertMenuItem = (item: string) => {
    const value = skillsOpen ? item + text : item;
    setSkillsOpen(false);
    setText(value);
    const blank = /\{\{[A-Za-z_][A-Za-z0-9_-]*\}\}/.exec(value);
    if (blank) requestAnimationFrame(() => ref.current?.setSelectionRange(blank.index, blank.index + blank[0].length));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const voice = useVoice.getState();
    if (e.key === "Escape" && skillsOpen) { e.preventDefault(); setSkillsOpen(false); return; }
    if (e.key === "Escape" && goalMode) { e.preventDefault(); e.stopPropagation(); setGoalMode(false); return; }
    if (e.key === "Escape" && voice.status === "listening" && voice.mode === "dictate" && voice.workspaceId === ws.id) {
      // Cancel the recording before Esc gets to interrupt the agent.
      e.preventDefault();
      void voice.cancel();
      return;
    }
    if (matches.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        setHighlight((h) => (h + d + matches.length) % matches.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        insertMenuItem(matches[highlight].insert);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setText("");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape" && running) {
      e.preventDefault();
      void useApp.getState().interrupt(ws.id);
    }
  };

  const profileReadonly = !!profile?.readonly;
  const planBlocked = running || !isCore(ws.agent) || profileReadonly || handsFreeOn || goalMode;
  const toggleGoal = () => {
    if (!goalMode) { setTurns(settings?.goalDefaultTurns ?? 20); setMinutes(settings?.goalDefaultMinutes ?? 120); setPlanFirst(false); }
    setGoalMode(!goalMode);
    ref.current?.focus();
  };
  const hasContent = !!text.trim() || pending.length > 0;
  const agent = agentLabel[ws.agent];
  const access = profile?.readonly || planFirst ? "Read-only" : settings?.approvalsMode === "rules" ? "Asks before risky actions" :
    fullAccess(ws.agent, settings) ? "Full access" : "Accept edits";
  const Place = target?.kind === "docker" ? Container : ws.targetId ? Server : Monitor;
  const placeholder = waitingForYou ? "Or tell it what to do instead" : running ? "Add something, or change direction" : "Ask for a change, or type / for more";

  return (
    <div className="shrink-0 px-4 pb-3">
      <div className="mx-auto max-w-[760px]">
        {goalMode ? <GoalDraft testFirst={testFirst} setTestFirst={setTestFirst} checks={checks} setChecks={setChecks} turns={turns} setTurns={setTurns} minutes={minutes} setMinutes={setMinutes} repoId={ws.repoId} />
          : <GoalCard wsId={ws.id} />}
      </div>
      <HandsFreeBar wsId={ws.id} />
      <VoiceNotice wsId={ws.id} />
      {toolboxNote && (
        <div role={toolboxNote.ok ? "status" : "alert"} data-toolbox-note className="mx-auto mb-3 flex max-w-[760px] items-start gap-2 rounded-[14px] bg-panel px-4 py-2.5 text-[13px]">
          <p className={cn("selectable min-w-0 flex-1 [overflow-wrap:anywhere]", toolboxNote.ok ? "text-mute" : "text-fg")}>{toolboxNote.message}</p>
          <button aria-label="Dismiss message" className="shrink-0 rounded text-mute hover:text-fg" onClick={() => setToolboxNote(null)}><X className="size-4" /></button>
        </div>
      )}
      {notice && (
        <p role="status" className="mx-auto mb-3 flex max-w-[760px] items-center gap-1.5 px-2 text-[13px] text-mute">
          <Check className="size-3.5" /> {notice}
        </p>
      )}
      <PromptBox
        working={running}
        left={<>
          <div data-chip className={cn(chip, "max-w-[55%]")}>
            <AgentIcon agent={ws.agent} />
            <ModelMenu data-composer-model aria-label="Workspace model" title={running ? "Wait for the current turn to finish" : "Model and effort for the next turn"} disabled={running}
              agent={ws.agent} model={ws.model ?? ""} effort={ws.effort ?? ""}
              note={context >= 20_000 ? `Each model keeps its own cache: changing it sends this whole chat again, about ${formatTokens(context)} tokens.` : undefined}
              onChange={(model, effort) => void api.changeModel(ws.id, model || null, effort || null).then(w => useApp.getState().upsertWorkspace(w)).catch(e => useApp.getState().setError(String(e)))} />
          </div>
          <ProfileMenu ws={ws} running={running} />
        </>}
        right={<>
          <ChatOptions ws={ws} running={running} access={access} />
          <HistoryMenu prompts={earlier} waiting={waiting} onPick={(p) => { setText(current => current.trim() ? appendPrompt(current, p) : p); ref.current?.focus(); }} />
        </>}
        menu={matches.length > 0 && <SlashMenu items={matches} highlight={highlight} onHighlight={setHighlight} onPick={insertMenuItem} />}
        above={<>
          {pending.length > 0 && <PendingStrip items={pending} onRemove={removePending} />}
          {failedUpload && <p role="alert" className="break-words px-4 pt-2 text-[12px] text-bad">
            Couldn’t attach {failedUpload.name}. {failedUpload.error!.replace(/\.$/, "")}. {/space|denied|read.only/i.test(failedUpload.error!) && recoveryHint(failedUpload.error!)} Remove it to send, then attach it again.
          </p>}
          {draftUnsaved && <p role="alert" className="px-4 pt-3 pr-14 text-[12px] font-medium text-fg">This draft couldn’t be saved to disk. Send or copy it before closing Orbit.</p>}
          {isSkill && ready.length > 0 && <p className="px-4 pt-2 text-[12px] text-mute">Skills can't take attachments. Remove them or send as a plain message.</p>}
          {planProblem && <p role="status" className="px-4 pt-3 pr-14 text-[12px] font-medium text-fg">{planProblem}</p>}
          {planFirst && !planProblem && planFirstNote(ws.agent) && <p role="status" className="px-4 pt-3 pr-14 text-[12px] text-mute">{planFirstNote(ws.agent)}</p>}
          <ImproveError error={improve.error} />
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-attach-input
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </>}
        field={
          <PromptField
            data-composer-input
            aria-label={`Message ${agent}`}
            ref={ref}
            value={text}
            onValue={(value) => {
              setSkillsOpen(false);
              setText(value);
              const v = useVoice.getState();
              if (v.handsFree.phase !== "off" && v.handsFree.workspaceId === ws.id) void v.cancel(); // typing takes over from hands-free
            }}
            candidates={candidates}
            quiet={matches.length > 0}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            rows={1}
            placeholder={placeholder}
            className="min-h-[56px]"
          />
        }
        corner={<ImproveButton improve={improve} />}
        actions={<>
          <div className="relative">
            <RoundIcon data-composer-more label="More actions" aria-expanded={more} onClick={() => setMore(!more)}><Plus className="size-[18px]"/></RoundIcon>
            {more && <>
              <div className="fixed inset-0 z-20" onMouseDown={() => setMore(false)} />
              <Popover aria-label="Composer actions" onDismiss={() => setMore(false)} className="absolute bottom-full left-0 z-30 mb-2 flex max-h-[55vh] w-[300px] flex-col overflow-y-auto rounded-[14px] bg-raised p-2 shadow-pop">
                <button type="button" className={menuRow} disabled={isSkill} aria-label="Attach file" onClick={() => {setMore(false);fileInput.current?.click();}}><ImagePlus className="size-4 text-mute"/>Attach files or images</button>
                <button type="button" className={menuRow} onClick={() => {setMore(false);void useApp.getState().pickAttachFolder(ws.id).catch(e=>useApp.getState().setError(String(e)));}}><Folder className="size-4 text-mute"/>Attach folder</button>
                <button type="button" className={menuRow} disabled={isToolboxCommand(text) || planFirst} title={planFirst ? "A scheduled message can’t be plan only" : undefined} onClick={() => {setMore(false);useApp.getState().setScheduleOpen(true);}}><CalendarClock className="size-4 text-mute"/>Schedule this message</button>
                <button type="button" className={menuRow} data-skills-open onClick={() => {setMore(false);setSkillsOpen(true);ref.current?.focus();}}><Zap className="size-4 text-mute"/><span className="flex-1">Skills</span><span className="text-[12px] text-mute">or type /</span></button>
                <HandsFreeButton wsId={ws.id} row onPick={() => setMore(false)} />
                <PairChip ws={ws} row />
                <div className="mt-1 border-t border-line pt-1">
                  <SkillChips ws={ws} text={text} onRun={() => { setText(current => current === text ? "" : current); setMore(false); }} />
                </div>
              </Popover>
            </>}
          </div>
          {scheduleOpen && !planFirst && (
          <ScheduleButton
            ws={ws}
            text={text}
            onScheduled={(when) => {
              setText("");
              setNotice(`Scheduled: ${when}`);
              window.setTimeout(() => setNotice(null), 6000);
            }}
          />
          )}
          <Divider />
          <ActionToggle data-plan-first label="Plan first" on={planFirst} disabled={planBlocked && !planFirst}
            icon={<Lightbulb className="size-[18px]" />}
            title={!isCore(ws.agent) ? `Orbit can't hold ${agentTitle[ws.agent]} to read-only` : profileReadonly ? "This role already only reads" : running ? "Wait for the current turn to finish" : handsFreeOn ? "Turn off hands-free first" : goalMode ? "Turn off the goal first" :
              planFirstNote(ws.agent) || "Plan first: this message runs read-only, so the agent plans and edits nothing"}
            onClick={() => { setPlanFirst(!planFirst); ref.current?.focus(); }} />
          <ActionToggle label="Goal" on={goalMode} icon={<Target className="size-[18px]" />}
            title={goalMode ? "Turn off goal (Esc)" : "Goal: keep working until checks pass"} onClick={toggleGoal} />
          {skillsOpen && <ActionToggle label="Skills" on icon={<Zap className="size-4" />} title="Close the skill list (Esc)"
            onMouseDown={(e) => e.preventDefault()} onClick={() => { setSkillsOpen(false); ref.current?.focus(); }} />}
          <HandsFreeButton wsId={ws.id} />
          <PairChip ws={ws} />
        </>}
        submit={<div className="flex shrink-0 items-center gap-1">
          <MicButton wsId={ws.id} />
          {hasContent && <SendButton label={running ? "Steer" : "Send"} disabled={!canSend} onClick={() => void send()} />}
          {running && <StopButton onClick={() => void useApp.getState().interrupt(ws.id)} />}
          {!running && !hasContent && <SendButton label="Send" disabled onClick={() => {}} />}
        </div>}
      />
      {fresh && !running && !ws.queuedPrompt && !goalMode && (
        <Suggestions templates={templates} onPick={(value) => { setText(current => current.trim() ? appendPrompt(current, value) : value); ref.current?.focus(); }} />
      )}
      <div className="mx-auto mt-2 flex max-w-[760px] flex-wrap items-center gap-x-1.5 gap-y-1 px-4 text-[12px] text-mute">
        <GitBranch className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" title={`${project} / ${ws.branch}\n${ws.path}`}>{ws.branch}</span>
        <span>·</span>
        <Place className="size-3.5 shrink-0" />
        <span className="max-w-40 shrink-0 truncate">{ws.targetId ? target?.name ?? "Remote" : "This PC"}</span>
        <span className="flex-1" />
        <ContextMeter ws={ws} running={running} />
        <LimitsBadge agent={ws.agent} />
        <ReviewChip wsId={ws.id} />
        {settings && <button className="shrink-0 pl-1.5 hover:text-fg" onClick={() => useApp.getState().openSettingsAt("agents")}>{access}</button>}
      </div>
    </div>
  );
}
