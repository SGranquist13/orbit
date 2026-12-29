import { FirstProject } from "./FirstProject";
import { OrbitHero } from "./OrbitHero";
import { CircleDot, CircleUserRound, ChevronDown, Folder as FolderIcon, GitFork, ImagePlus, Lightbulb, SlidersHorizontal, Target, Zap } from "lucide-react";
import { GoalFields, goalChecks } from "./Goal";
import { goalApi, orchestratorApi } from "../lib/ipc";
import { FolderPlus, Lock, LoaderCircle, ShieldAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, workspacePackItems, type AgentKind, type Profile, type Template } from "../lib/ipc";
import { clearCreatedTask, MAX_DRAFT_CHARS, newChatStart, rememberProject, startOrKeep, writeNewChatDraft } from "../lib/drafts";
import { IMAGE_INTRO } from "../lib/debugPrompt";
import { appendPrompt, fill, placeholders, unfilled } from "../lib/templates";
import { planFirstNote } from "../lib/planFirst";
import { defaultModelFor, modelLabelFor, modelsFor } from "../lib/settings";
import { useApp } from "../stores/app";
import { useTargets } from "../stores/targets";
import { REMOTE_NOTE } from "./TargetBadge";
import { pickRepo } from "./Sidebar";
import { runToolboxCommand } from "../lib/toolbox/actions";
import { droppedByToolbox, isToolboxCommand } from "../lib/toolbox/slash";
import { askToTrust } from "./ProjectTrust";
import { UNTRUSTED_NOTE } from "../lib/trust";
import { AgentIcon, Button, IconButton, agentLabel, cn } from "./ui";
import { actionFailure, errorDetail } from "../lib/actionErrors";
import { isImageFile, prepareImage } from "../lib/images";
import { ActionToggle, ChipSelect, RoundIcon, chip, chipChevron } from "./prompt/HeaderChip";
import { HistoryMenu } from "./prompt/HistoryMenu";
import { ImproveButton, ImproveError, useImprove } from "./prompt/ImproveButton";
import { Divider, PromptBox } from "./prompt/PromptBox";
import { rankSkills, resolveSkill } from "./prompt/SkillChips";
import { SlashMenu } from "./prompt/SlashMenu";
import { useVoice, type VoiceTextDetail } from "../stores/voice";
import { insertAtCursor } from "../lib/voice";
import { MicButton, VoiceNotice } from "./voice/MicButton";
import { PromptField } from "./prompt/PromptField";
import { Suggestions } from "./prompt/Suggestions";

/** First line of the prompt, trimmed to a sidebar-friendly title. */
function titleFrom(prompt: string) {
  const line = prompt.trim().split("\n")[0].replace(/\s+/g, " ");
  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

export function NewWorkspace() {
  const explicit = useApp(s => s.newWorkspaceOpen);
  const [options, setOptions] = useState(() => !!useApp.getState().newWorkspacePrefill || useApp.getState().newWorkspaceAttempts > 1);
  const repos = useApp((s) => s.repos);
  const selectedRepo = useApp((s) => s.workspaces.find((w) => w.id === s.selectedId)?.repoId);
  const [initial] = useState(() => newChatStart(useApp.getState().newWorkspacePrefill));
  const [repoId, setRepoId] = useState(initial.repoId);
  const settings = useApp((s) => s.settings);
  // Agent and model start from Settings; only the last repo is remembered between uses.
  const [agent, setAgent] = useState<AgentKind>(() => settings?.defaultAgent ?? "claude");
  const [model, setModel] = useState(() => defaultModelFor(settings?.defaultAgent ?? "claude", settings));
  const modelLists = useApp((s) => s.agentModels);
  const models = modelsFor(agent, settings, modelLists);
  // Experimental: installed Ollama models, offered for both agents (`local:<name>` in the workspace's model).
  const [localModels, setLocalModels] = useState<string[]>([]);
  useEffect(() => {
    if (!settings?.localAgents) return setLocalModels([]);
    let live = true;
    api.localModelsStatus().then((s) => live && setLocalModels(s.ollama.running ? s.ollama.models.map((m) => m.name) : []), e => {
      if (live) useApp.getState().setError("Couldn’t load local models. Check Settings > Models and try again. " + String(e));
    });
    return () => {
      live = false;
    };
  }, [settings?.localAgents]);
  if (model && !models.includes(model) && !model.startsWith("local:")) models.push(model);
  const profiles = useApp((s) => s.profiles);
  // Roles are opt-in: no role unless Settings > General names a default, never last time's pick
  // (silently inheriting a read-only profile is a trap).
  const [profileId, setProfileId] = useState(() => useApp.getState().newWorkspacePrefill?.profile ?? settings?.defaultProfile ?? "");
  const profile = profiles.find((p) => p.id === profileId);
  // Chips stay hidden behind "Add role" unless a default role is configured.
  const [pickerOpen, setPickerOpen] = useState(() => !!(useApp.getState().newWorkspacePrefill?.profile ?? settings?.defaultProfile));
  // A pasted screenshot ("Debug from clipboard") travels with the first message.
  const [image, setImage] = useState(() => useApp.getState().newWorkspacePrefill?.image ?? null);
  const [prompt, setVisiblePrompt] = useState(initial.prompt);
  // Keep the last typed portion distinct from a trace appended by the palette.
  // Submitting both clears that draft without saving raw clipboard contents.
  const [typedPrompt, setTypedPrompt] = useState(initial.prompt);
  const replacePrompt = (text: string) => {
    setTypedPrompt(text);
    setVisiblePrompt(text);
  };
  const [draftWarning, setDraftWarning] = useState("");
  // Only persist deliberate edits. Opening a clipboard or selection request
  // must not overwrite a task already in progress.
  const setPrompt = (text: string, project = repoId) => {
    replacePrompt(text);
    setDraftWarning(!writeNewChatDraft(project, text)
      ? "Couldn’t update the saved draft. Copy your task before closing Orbit."
      : text.length > MAX_DRAFT_CHARS ? "Only the first 100,000 characters will survive a restart." : "");
  };
  const chooseProject = (id: string) => {
    setRepoId(id);
    if (prompt) setPrompt(prompt, id);
    else replacePrompt(newChatStart({ repoId: id, prompt: "" }).prompt);
  };
  const [orchestrate, setOrchestrate] = useState(() => useApp.getState().newOrchestration);
  const [goalMode, setGoalMode] = useState(false);
  const [testFirst, setTestFirst] = useState(false);
  const [checks, setChecks] = useState("");
  const [turns, setTurns] = useState(() => settings?.goalDefaultTurns ?? 20);
  const [minutes, setMinutes] = useState(() => settings?.goalDefaultMinutes ?? 120);
  const [name, setName] = useState("");
  // "Start after": hold the task until another live workspace of the repo merges or finishes.
  const allWorkspaces = useApp((s) => s.workspaces);
  const [afterId, setAfterId] = useState(() => useApp.getState().newWorkspacePrefill?.afterWorkspaceId ?? "");
  const [afterMode, setAfterMode] = useState<"merged" | "done">("merged");
  const candidates = allWorkspaces.filter((w) => w.repoId === repoId);
  const after = candidates.some((w) => w.id === afterId) ? afterId : "";
  const [busy, setBusy] = useState(false);
  // Where the agent runs: this PC, or an ssh host / Docker sandbox from Settings > Remote (Preview).
  const targets = useTargets((s) => s.targets);
  const [targetId, setTargetId] = useState("");
  useEffect(() => {
    void useTargets.getState().load();
    void useApp.getState().refreshTemplates(); // templates may have been saved elsewhere since startup
  }, []);
  const remote = targets.some((t) => t.id === targetId) ? targetId : "";
  const ref = useRef<HTMLTextAreaElement>(null);
  // A template fills the prompt from a small form and pre-sets agent, model, role and goal.
  const templates = useApp((s) => s.templates);
  const templateRef = useRef<HTMLSelectElement>(null);
  const [templateId, setTemplateId] = useState("");
  const [tvals, setTvals] = useState<Record<string, string>>({});
  const template = templates.find((t) => t.id === templateId);
  const slots = template ? placeholders(template.body) : [];
  const missing = template ? unfilled(template.body, prompt) : [];
  // Best of N: attempt A is the agent/model chosen below; each extra attempt picks its own.
  const [count, setCount] = useState(() => useApp.getState().newWorkspaceAttempts);
  const [extras, setExtras] = useState<{ agent: AgentKind; model: string }[]>(() => {
    const first = settings?.defaultAgent ?? "claude";
    const other: AgentKind = first === "claude" ? "codex" : "claude";
    return [other, first, other].map((a) => ({ agent: a, model: defaultModelFor(a, settings) }));
  });
  const patchExtra = (i: number, patch: Partial<{ agent: AgentKind; model: string }>) =>
    setExtras((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const waiting = !!after && !orchestrate && !goalMode && !!prompt.trim();
  // These send text only, so an attached image blocks the start instead of being left behind.
  const textOnly = orchestrate ? "Split into parts" : goalMode ? "Goal" : after ? "Start after" : "";
  const imageBlocker = image && textOnly ? `${textOnly} can't send an image. Remove the image or turn ${textOnly} off.` : "";
  const withImage = !!image && !textOnly;
  const attempts = !orchestrate && !goalMode && !waiting && count > 1 && (!!prompt.trim() || withImage);
  const untrusted = repos.find((r) => r.id === repoId)?.trusted === false;

  useEffect(() => {
    if (!repos.length || repos.some((r) => r.id === repoId)) return;
    // Never restore a missing project's text under the fallback project.
    if (repoId) replacePrompt("");
    setRepoId(selectedRepo ?? repos[0].id);
  }, [repos, repoId, selectedRepo]);
  useEffect(() => {
    if (useApp.getState().newWorkspacePrefill?.pickTemplate && templateRef.current) templateRef.current.focus();
    else ref.current?.focus();
  }, [repos.length > 0]);

  // A profile's preferred agent/model pre-selects them; the user can still change both.
  const pickProfile = (p: Profile) => {
    setProfileId(p.id);
    const nextAgent = p.agent ?? agent;
    if (p.agent) setAgent(p.agent);
    if (p.agent && p.agent !== agent) setModel(defaultModelFor(nextAgent, settings));
    if (p.model && modelsFor(nextAgent, settings, modelLists).includes(p.model)) setModel(p.model);
  };

  const pickTemplate = (id: string) => {
    const t: Template | undefined = templates.find((x) => x.id === id);
    setTemplateId(id);
    setTvals({});
    if (!t) return;
    setPrompt(fill(t.body, {}, true));
    if (t.agent) {
      setAgent(t.agent);
      setModel(t.model ?? defaultModelFor(t.agent, settings));
    } else if (t.model) setModel(t.model);
    if (t.profile && profiles.some((p) => p.id === t.profile)) {
      setProfileId(t.profile);
      setPickerOpen(true);
    }
    setGoalMode(t.runAsGoal);
    if (t.runAsGoal) setOrchestrate(false);
    setChecks(t.goalChecks.join("\n"));
  };
  const setSlot = (slot: string, value: string) => {
    const next = { ...tvals, [slot]: value };
    setTvals(next);
    if (template) setPrompt(fill(template.body, next, true));
  };

  // The palette, Debug from clipboard and Ask about selection stay available while this view is
  // open. Apply what they ask for here, keeping anything already typed.
  useEffect(() => useApp.subscribe((next, previous) => {
    if (!next.newWorkspaceOpen || !previous.newWorkspaceOpen) return;
    const asked = next.newWorkspacePrefill;
    if (asked && asked !== previous.newWorkspacePrefill) {
      setOptions(true);
      if (asked.repoId && asked.repoId !== repoId) {
        setRepoId(asked.repoId);
        replacePrompt(newChatStart(asked).prompt);
        setImage(null);
        setDraftWarning("");
      } else if (asked.prompt) setVisiblePrompt(typed => appendPrompt(typed, asked.prompt));
      if (asked.image) setImage(asked.image);
      if (asked.profile) { setProfileId(asked.profile); setPickerOpen(true); }
      if (asked.afterWorkspaceId) setAfterId(asked.afterWorkspaceId);
      if (asked.pickTemplate) window.setTimeout(() => templateRef.current?.focus(), 0);
    }
    if (next.newWorkspaceAttempts > previous.newWorkspaceAttempts) {
      setCount(next.newWorkspaceAttempts);
      setOptions(true);
    }
    if (next.newOrchestration && !previous.newOrchestration) {
      setOrchestrate(true);
      setGoalMode(false);
    }
  }), [repoId]);

  // Skills: the same `/` list as in a chat. A picked skill runs once the workspace exists.
  const skills = useApp((s) => s.skills);
  const pins = useApp((s) => s.pins);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const slash = /^\/(\S+)\s*([\s\S]*)$/.exec(prompt.trim());
  const skill = slash && !isToolboxCommand(prompt) ? resolveSkill(skills, slash[1]) : undefined;
  // Skills need one plain start; these send their text some other way.
  const skillsBlocker = textOnly ? `Turn off ${textOnly} first` : count > 1 ? "Use a single attempt first" : remote ? "Skills run on this PC only" : "";
  const typedQuery = /^\/(\S*)$/.exec(prompt)?.[1];
  const slashQuery = skillsBlocker ? undefined : skillsOpen ? "" : typedQuery;
  const order = profile?.skills.length ? profile.skills : pins;
  const matches = slashQuery === undefined ? [] : rankSkills(workspacePackItems(skills), slashQuery)
    .sort((a, b) => Number(order.includes(b.id)) - Number(order.includes(a.id))).slice(0, 8)
    .map((s) => ({ key: s.id, label: `/${s.id}`, hint: s.argumentHint, desc: s.description, tag: s.kind, insert: `/${s.id} ` }));
  useEffect(() => setHighlight(0), [slashQuery, skillsOpen]);
  const pickSkill = (insert: string) => {
    setSkillsOpen(false);
    setPrompt(skillsOpen ? insert + prompt : insert);
    ref.current?.focus();
  };

  // There is no workspace yet, so dictation is filed under the project.
  const voiceId = `new:${repoId}`;
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  useEffect(() => {
    const onVoice = (e: Event) => {
      const d = (e as CustomEvent<VoiceTextDetail>).detail;
      if (!d.workspaceId.startsWith("new:") || d.handled) return;
      d.handled = true;
      const cur = promptRef.current;
      setPrompt(insertAtCursor(cur, ref.current?.selectionStart ?? cur.length, ref.current?.selectionEnd ?? cur.length, d.text).value);
      ref.current?.focus();
    };
    window.addEventListener("orbit-voice-text", onVoice);
    return () => {
      window.removeEventListener("orbit-voice-text", onVoice);
      // A recording has no button left to stop it once this view or project is gone.
      const v = useVoice.getState();
      if (v.status === "listening" && v.workspaceId === voiceId) void v.cancel();
    };
  }, [repoId]);

  // "Plan first": the first message runs read-only. Off wherever it could not be honoured.
  const [planFirst, setPlanFirst] = useState(false);
  const planBlocker = orchestrate ? "Split into parts has its own plan" : goalMode ? "Turn off the goal first" :
    after ? "Turn off Start after first" : count > 1 ? "Use a single attempt first" :
    profile?.readonly ? "This role already only reads" : isToolboxCommand(prompt) ? "Toolbox commands plan by themselves" :
    skill ? "Plan first works with a plain message, not a skill" : "";
  const planning = planFirst && !planBlocker;
  const runSkill = skillsBlocker ? undefined : skill;
  const skillProblem = runSkill && image ? "Skills can't take attachments. Remove the image or send a plain message." : "";
  const blocked = imageBlocker || skillProblem;
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    setRecent([]);
    // Completion is a nicety: without the list it offers less, so a failure is not worth a banner.
    if (repoId) api.recentPrompts(repoId).then((list) => { if (live) setRecent(list); }, () => {});
    return () => { live = false; };
  }, [repoId]);
  const offers = useMemo(() => [...recent, ...templates.map((t) => t.body)], [recent, templates]);
  const improve = useImprove(repoId, repoId, prompt, (text) => setPrompt(text));
  const fileInput = useRef<HTMLInputElement>(null);
  const attachImage = async (file: File) => {
    try { setImage(await prepareImage(file)); }
    catch (e) { useApp.getState().setError(`Couldn’t attach ${file.name || "the image"}. ${errorDetail(e)}`); }
  };
  const addText = (text: string) => { setPrompt(prompt.trim() ? appendPrompt(prompt, text) : text); ref.current?.focus(); };
  const openRole = () => {
    setOptions(true);
    setPickerOpen(true);
    requestAnimationFrame(() => document.querySelector<HTMLElement>("#workspace-options [data-profile]")?.focus());
  };

  const close = () => useApp.getState().setNewWorkspaceOpen(false);
  const created = () => {
    if (!clearCreatedTask(repoId, typedPrompt)) useApp.getState().setError(
      "Task created. Orbit couldn’t clear the saved draft. Check New chat before submitting it again.");
  };

  // A /toolbox command is the app's: no workspace is made and nothing goes to an agent.
  const toolboxCommand = async () => {
    if (!repoId || busy) return;
    // The command starts from the text alone, so say what would be left behind instead of dropping it.
    const dropped = droppedByToolbox({ image: !!image, remote: !!remote, attempts: count, after: !!after, goal: goalMode, orchestrate });
    if (dropped) {
      useApp.getState().setError(dropped);
      return;
    }
    setBusy(true);
    rememberProject(repoId);
    const done = await runToolboxCommand(prompt, { id: "", repoId });
    if (done && !done.ok) {
      useApp.getState().setError(done.message);
      setBusy(false);
      return;
    }
    created();
    close();
  };

  const create = async () => {
    if (isToolboxCommand(prompt)) return toolboxCommand();
    if (!repoId || untrusted || busy || blocked || missing.length > 0 || (orchestrate && !prompt.trim()) || (goalMode && (!prompt.trim() || turns < 1 || minutes < 1)) || (!!after && !goalMode && !orchestrate && !prompt.trim())) return;
    if (remote && (orchestrate || goalMode || count > 1 || !!image || !!after)) {
      useApp.getState().setError(`${REMOTE_NOTE}: goals, orchestration, several attempts, screenshots and "start after" run on this PC only`);
      return;
    }
    if (skill && remote) {
      useApp.getState().setError(`${REMOTE_NOTE}: skills run on this PC only`);
      return;
    }
    setBusy(true);
    rememberProject(repoId);
    try {
      if (orchestrate) {
        const o = await orchestratorApi.plan(repoId, prompt.trim());
        created();
        useApp.getState().upsertOrchestration(o);
        for (const w of await api.listWorkspaces()) useApp.getState().upsertWorkspace(w);
        useApp.getState().select(o.leadWorkspaceId);
        close();
        return;
      }
      if (attempts) {
        // Saved under the project: the attempts that will share it don't exist yet.
        const images = image ? [await api.saveImage(repoId, image.data, image.mediaType)] : undefined;
        const group = await api.startAttempts({
          repoId,
          prompt: prompt.trim() ? prompt : IMAGE_INTRO,
          images,
          attempts: [{ agent, model: model || null }, ...extras.slice(0, count - 1).map((x) => ({ agent: x.agent, model: x.model || null }))],
          profile: profile?.id ?? null,
        });
        created();
        useApp.getState().upsertAttemptGroup(group);
        close();
        useApp.getState().openAttempts(group.id);
        return;
      }
      // No prompt = set the workspace up first: the worktree exists, the agent starts with your first message.
      const ws = await api.createWorkspace({
        repoId,
        name: name.trim() || titleFrom(prompt) || "New workspace",
        agent,
        model: model || null,
        prompt: !goalMode && !withImage && !planning && !runSkill && prompt.trim() ? prompt : null,
        profile: profile?.id ?? null,
        ...(waiting ? { afterWorkspaceId: after, afterMode } : {}),
        ...(remote ? { targetId: remote } : {}),
      });
      // The workspace exists from here on: a failure must open it, not leave the dialog to make a second.
      const unsent = await startOrKeep(ws.id, prompt.trim(), async () => {
        if (withImage && image) {
          const ref = await api.saveImage(ws.id, image.data, image.mediaType);
          await api.sendMessage(ws.id, prompt.trim() || IMAGE_INTRO, [ref], undefined, planning);
        } else if (runSkill && slash) await api.runSkill(ws.id, runSkill.id, slash[2]);
        else if (planning && prompt.trim()) await api.sendMessage(ws.id, prompt.trim(), undefined, undefined, true);
        if (goalMode) await goalApi.start(ws.id, prompt.trim(), goalChecks(checks), turns, undefined, minutes, testFirst);
      });
      // A message or goal sent above has already changed the status; don't put the old row back over it.
      if (!useApp.getState().workspaces.some((w) => w.id === ws.id)) useApp.getState().upsertWorkspace(ws);
      useApp.getState().select(ws.id);
      close();
      created();
      if (unsent) useApp.getState().setError(actionFailure("Workspace created, but the task didn’t start.", unsent.failed,
        "Your task is in the chat box." + (withImage ? " Attach the image again before sending." : " Check the conversation before sending it.") + (planning ? " Turn on Plan first again if you only want a plan." : "")));
    } catch (e) {
      useApp.getState().setError(String(e));
      setBusy(false);
    }
  };

  if (!repos.length) return <FirstProject preferred={agent} onClose={explicit ? close : undefined}
    onAdd={(id, installed) => {
      setRepoId(id);
      if (installed && installed !== agent) {
        setAgent(installed);
        setModel(defaultModelFor(installed, settings));
      }
    }} />;

  return (
    <main data-explicit={explicit} data-testid="new-workspace" data-repo-id={repoId} data-profile-id={profile?.id ?? ""}
      className={cn("relative flex min-w-0 flex-1 flex-col items-center justify-center overflow-y-auto bg-bg p-4", explicit && options && "pt-12")}
      onKeyDown={e => {
        if (e.key === "Escape") close();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void create(); }
      }}>
      {explicit && <IconButton label="Close new chat" className="absolute right-4 top-4" onClick={close} />}
      <div className="flex max-h-full w-full max-w-[760px] flex-col">
        {!options && <div className="mb-6 flex shrink-0 flex-col items-center">
          <OrbitHero size={132} />
          <h1 className="-mt-3 text-[20px] font-semibold tracking-tight">What would you like to work on?</h1>
        </div>}
        <VoiceNotice wsId={voiceId} />
        <PromptBox
          className="shrink-0"
          left={<>
            {repos.length > 0 ? (
              <div className={cn(chip, "max-w-[28%]")}>
                <FolderIcon className="size-3.5 shrink-0 text-mute" />
                <ChipSelect
                  aria-label="Project" value={repoId} title={repos.find((r) => r.id === repoId)?.name}
                  onChange={(e) => chooseProject(e.target.value)}
                >
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </ChipSelect>
              </div>
            ) : (
              <Button variant="outline" onClick={() => void pickRepo().then((r) => r && chooseProject(r.id))}>
                <FolderPlus className="size-3.5" /> Add repository
              </Button>
            )}
            <div aria-label="Agent" role="group" className={cn(chip, "shrink-0 gap-0.5 px-0.5")}>
              {(["claude", "codex"] as const).map((a) => (
                <button
                  key={a} aria-pressed={agent === a}
                  onClick={() => {
                    setAgent(a);
                    setModel(defaultModelFor(a, settings));
                  }}
                  className={cn(
                    "flex h-[26px] items-center gap-1.5 rounded-[8px] px-2 text-[12px] font-medium transition-colors",
                    agent === a ? "bg-fg text-bg [&_svg]:text-bg" : "text-mute hover:text-fg",
                  )}
                >
                  <AgentIcon agent={a} className="size-3" />
                  {agentLabel[a]}
                </button>
              ))}
            </div>
            <div className={chip}>
              <ChipSelect
                aria-label="Model" value={model}
                onChange={(e) => setModel(e.target.value)}
              >
                {models.map((m) => (
                  <option key={m} value={m}>
                    {modelLabelFor(agent, m, modelLists) || "Default model"}
                  </option>
                ))}
                {localModels.length > 0 && (
                  <optgroup label="Local (Ollama) · Experimental">
                    {localModels.map((m) => (
                      <option key={m} value={`local:${m}`}>
                        Local: {m} (experimental)
                      </option>
                    ))}
                  </optgroup>
                )}
              </ChipSelect>
            </div>
            {profiles.length > 0 && <>
              <Divider />
              <button type="button" data-role-chip onClick={openRole} title={profile?.description ?? "No role set"} className={cn(chip, "hover:bg-hover")}>
                {profile?.readonly ? <Lock className="size-3.5 shrink-0 text-mute" /> : <CircleUserRound className="size-3.5 shrink-0 text-mute" />}
                <span className="min-w-0 truncate">{profile?.name ?? "No role"}</span>
                <ChevronDown className={chipChevron} />
              </button>
            </>}
          </>}
          right={<>
            <RoundIcon data-testid="workspace-options" label="Options" aria-expanded={options} aria-controls="workspace-options" className={options ? "bg-hover text-fg" : ""} onClick={() => setOptions(!options)}>
              <SlidersHorizontal className="size-4" />
            </RoundIcon>
            <HistoryMenu prompts={recent.slice(0, 30)} onPick={addText} />
          </>}
          menu={matches.length > 0 && <SlashMenu items={matches} highlight={highlight} onHighlight={setHighlight} onPick={pickSkill} below={options} />}
          above={<>
            {image && (
              <div data-testid="pasted-image" className="flex items-center gap-3 pl-4 pr-14 pt-4 text-[12px] text-dim">
                <span className="relative inline-flex">
                  <img src={`data:${image.mediaType};base64,${image.data}`} alt="Attached image" className="size-14 rounded-[12px] border border-line-strong object-cover" />
                  <button type="button" onClick={() => setImage(null)} aria-label="Remove the image" title="Remove the image"
                    className="absolute -right-2 -top-2 grid size-5 place-items-center rounded-full border border-line-strong bg-raised text-dim hover:text-fg">
                    <X className="size-3" />
                  </button>
                </span>
                <span className="flex-1">{attempts ? "Image attached to every attempt" : "Image attached to the first message"}</span>
              </div>
            )}
            {draftWarning && <p role="status" className="px-4 pr-14 pt-3 text-[12px] text-warn">{draftWarning}</p>}
            {blocked && <p role="status" className="px-4 pr-14 pt-3 text-[12px] font-medium text-warn">{blocked}</p>}
            {planning && planFirstNote(agent) && <p role="status" className="px-4 pr-14 pt-3 text-[12px] font-medium text-mute">{planFirstNote(agent)}</p>}
            <ImproveError error={improve.error} />
          </>}
          field={
            <PromptField
              data-composer-input aria-label="Task" ref={ref}
              value={prompt}
              onValue={(value) => { setSkillsOpen(false); setPrompt(value); }}
              quiet={matches.length > 0}
              onKeyDown={(e) => {
                if (e.key === "Escape" && skillsOpen) { e.preventDefault(); e.stopPropagation(); setSkillsOpen(false); return; }
                if (matches.length === 0 || e.ctrlKey || e.metaKey) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setHighlight((h) => (h + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
                } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  pickSkill(matches[highlight].insert);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setPrompt("");
                }
              }}
              candidates={offers}
              onPaste={(e) => {
                const file = [...e.clipboardData.files].find(isImageFile);
                if (!file) return;
                e.preventDefault();
                void attachImage(file);
              }}
              rows={1}
              placeholder="Describe the task…"
              className={options ? "min-h-[64px]" : "min-h-[108px]"}
            />
          }
          corner={<ImproveButton improve={improve} />}
          actions={<>
            <RoundIcon label="Attach an image" onClick={() => fileInput.current?.click()}><ImagePlus className="size-[18px]" /></RoundIcon>
            <input ref={fileInput} type="file" accept="image/*" hidden
              onChange={(e) => { const file = e.target.files?.[0]; if (file) void attachImage(file); e.target.value = ""; }} />
            <Divider />
            <ActionToggle data-plan-first label="Plan first" on={planning} disabled={!!planBlocker}
              icon={<Lightbulb className="size-[18px]" />}
              title={planBlocker || planFirstNote(agent) || "Plan first: the first message runs read-only, so the agent plans and edits nothing"}
              onClick={() => { setPlanFirst(!planFirst); ref.current?.focus(); }} />
            <ActionToggle label="Goal" on={goalMode} icon={<Target className="size-[18px]" />} title="Goal: keep working until checks pass"
              onClick={() => { if (!goalMode) { setOrchestrate(false); setOptions(true); } setGoalMode(!goalMode); }} />
            <ActionToggle label="Skills" on={skillsOpen && !skillsBlocker} disabled={!!skillsBlocker} icon={<Zap className="size-[18px]" />}
              title={skillsBlocker || "Skills (or type /)"}
              onMouseDown={(e) => e.preventDefault()} onClick={() => { setSkillsOpen(!skillsOpen); ref.current?.focus(); }} />
          </>}
          submit={<div className="flex shrink-0 items-center gap-1">
            <MicButton wsId={voiceId} shortcut={false} />
            <Button variant="primary" className="h-9 rounded-full px-4" title={untrusted ? UNTRUSTED_NOTE : prompt.trim() || withImage ? "Ctrl+Enter" : "Create the workspace now. The agent starts with your first message (Ctrl+Enter)"} onClick={() => void create()} disabled={untrusted || !!blocked || (goalMode && (!prompt.trim() || turns < 1 || minutes < 1)) || !repoId || busy || missing.length > 0 || (orchestrate && !prompt.trim()) || (!!after && !goalMode && !orchestrate && !prompt.trim())}>
              {busy && <LoaderCircle className="size-3.5 animate-spin" />}
              {orchestrate ? "Plan parts" : waiting ? "Queue" : attempts ? `Start ${count} attempts` : prompt.trim() || withImage ? "Start" : "Create"}
            </Button>
          </div>}
        />
        {!options && <Suggestions templates={templates} onPick={(text, templateId) => { if (templateId && !prompt.trim()) { pickTemplate(templateId); ref.current?.focus(); } else addText(text); }} />}
        {untrusted && (
          <div data-testid="untrusted-project" className="flex shrink-0 items-center gap-2 px-2 py-2 text-[12px] text-dim">
            <ShieldAlert className="size-3.5 shrink-0 text-warn" />
            <span className="min-w-0 flex-1">{UNTRUSTED_NOTE}</span>
            <Button variant="outline" onClick={() => askToTrust(repoId)}>Trust project</Button>
          </div>
        )}
        {orchestrate && <p className="px-2 py-2 text-[12px] text-dim">Review the proposed parts, agents and dependencies before starting.</p>}
        {!options && (model && model !== defaultModelFor(agent, settings) || name || template || profile || remote || after || goalMode || count > 1) && <button className="truncate text-left text-[12px] text-dim" onClick={() => setOptions(true)}>
          {[model && model !== defaultModelFor(agent, settings) && (modelLabelFor(agent,model,modelLists) || model),name,template?.name,profile?.name,remote && "Remote",after && "Waiting",goalMode && "Goal",count > 1 && count+" attempts"].filter(Boolean).join(" · ")}
        </button>}
        <section id="workspace-options" aria-label="Workspace options" hidden={!options} className="mt-3 min-h-0 overflow-y-auto rounded-md border border-line bg-raised">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <Button aria-pressed={orchestrate} className={orchestrate ? "bg-hover text-fg" : ""} onClick={() => {
            setOrchestrate(!orchestrate); setGoalMode(false); ref.current?.focus();
            useApp.setState({ newOrchestration: false });
          }}><GitFork className="size-3.5" />Split into parts</Button>
          <Button onClick={() => {
            if (repoId) rememberProject(repoId);
            close(); useApp.getState().setView("issues");
          }}><CircleDot className="size-3.5" />Start from issue</Button>
          </div>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (optional)"
          className="block w-full border-b border-line bg-transparent px-4 py-2 text-[13px] font-medium placeholder:text-mute focus:outline-none"
        />

        {templates.length > 0 && (
          <div data-testid="template-picker" className="border-b border-line px-4 py-2">
            <div className="flex items-center gap-2">
              <span className="label text-mute">Template</span>
              <select
                ref={templateRef}
                data-testid="template-select"
                title={template?.name}
                value={templateId}
                onChange={(e) => pickTemplate(e.target.value)}
                className="h-7 min-w-0 flex-1 rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium text-fg focus:outline-none"
              >
                <option value="">None</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            {slots.length > 0 && (
              <div className="mt-2 grid grid-cols-2 gap-2">
                {slots.map((p) => (
                  <label key={p.name} className="min-w-0 text-[11.5px] font-medium text-mute">
                    {p.name}
                    <input
                      data-template-field={p.name}
                      value={tvals[p.name] ?? ""}
                      onChange={(e) => setSlot(p.name, e.target.value)}
                      placeholder={p.def ?? "required"}
                      className="mt-0.5 block w-full rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 py-1 text-[12px] font-medium text-fg placeholder:text-mute focus:outline-none"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 border-t border-line px-4 py-2 text-[13px]"><input type="checkbox" checked={goalMode} onChange={e => {setGoalMode(e.target.checked); if(e.target.checked) setOrchestrate(false);}} />Run as goal</label>
        {goalMode && <GoalFields testFirst={testFirst} setTestFirst={setTestFirst} checks={checks} setChecks={setChecks} turns={turns} setTurns={setTurns} minutes={minutes} setMinutes={setMinutes} repoId={repoId} />}
        {profiles.length > 0 && !pickerOpen && (
          <div className="flex items-center gap-2 border-t border-line px-4 py-2 text-[12px] text-mute">
            <button data-testid="profile-change" onClick={() => setPickerOpen(true)} className="font-medium text-dim underline-offset-2 hover:text-fg hover:underline">
              + Add role
            </button>
            <span>optional: Builder, Planner, Reviewer…</span>
          </div>
        )}
        {profiles.length > 0 && pickerOpen && (
          <div className="border-t border-line px-3 py-2.5">
            <div className="flex flex-wrap gap-1">
              {profiles.map((p) => (
                <button
                  key={p.id}
                  data-profile={p.id}
                  onClick={() => (profile?.id === p.id ? setProfileId("") : pickProfile(p))}
                  title={p.description}
                  className={cn(
                    "flex h-6 items-center gap-1 rounded-[3px] border-[1.5px] px-2 text-[12px] font-medium transition-colors",
                    profile?.id === p.id ? "border-fg bg-fg text-bg [&_svg]:text-bg" : "border-line-strong text-mute hover:text-dim",
                  )}
                >
                  {p.readonly && <Lock className="size-3" />}
                  {p.name}
                </button>
              ))}
            </div>
            <div className="mt-1.5 truncate text-[11.5px] text-mute">{profile ? profile.description : "No role. Pick one to give the agent a focus; click it again to remove."}</div>
          </div>
        )}

        {targets.length > 0 && (
          <div data-testid="where-control" className="flex items-center gap-2 border-t border-line px-3 py-2.5">
            <span className="label text-mute">Where</span>
            <select
              data-testid="where-select"
              value={remote}
              onChange={(e) => setTargetId(e.target.value)}
              className="h-7 min-w-0 max-w-[260px] flex-1 truncate rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium text-fg focus:outline-none"
            >
              <option value="">This PC</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.kind === "ssh" ? "SSH" : "Docker"})
                </option>
              ))}
            </select>
            {remote && <span className="text-[11.5px] text-mute">Chat, stop, resume, changes and Ship. Preview.</span>}
          </div>
        )}

        {candidates.length > 0 && (
          <div data-testid="start-after" hidden={goalMode || orchestrate} className="flex items-center gap-2 border-t border-line px-3 py-2.5">
            <span className="label text-mute">Start after</span>
            <select
              data-testid="start-after-select"
              value={after}
              onChange={(e) => setAfterId(e.target.value)}
              className="h-7 min-w-0 max-w-[220px] flex-1 truncate rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium text-fg focus:outline-none"
            >
              <option value="">Start now</option>
              {candidates.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            {after && (
              <select
                data-testid="start-after-mode"
                value={afterMode}
                onChange={(e) => setAfterMode(e.target.value as "merged" | "done")}
                className="h-7 max-w-48 rounded border border-line bg-bg px-2 text-[12px] text-fg"
              >
                <option value="merged">merges</option>
                <option value="done">finishes</option>
              </select>
            )}
            {after && !prompt.trim() && <span className="text-[11.5px] text-mute">Write the task to hold.</span>}
          </div>
        )}

        <div data-testid="attempts-control" hidden={goalMode || orchestrate || waiting} className="border-t border-line px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="label text-mute">Attempts</span>
            <div className="flex rounded-[4px] border-[1.5px] border-line-strong p-0.5">
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  data-attempts={n}
                  onClick={() => { setCount(n); useApp.setState({ newWorkspaceAttempts: 1 }); }}
                  className={cn("h-6 w-7 rounded-[2px] text-[12px] font-medium tabular-nums transition-colors", count === n ? "bg-fg text-bg" : "text-mute hover:text-dim")}
                >
                  {n}
                </button>
              ))}
            </div>
            <span className="text-[11.5px] text-mute">
              {count === 1 ? "Run the task once." : prompt.trim() ? "Same prompt, separate worktrees; compare and keep the best." : "Write a task to run it as several attempts."}
            </span>
          </div>
          {count > 1 &&
            extras.slice(0, count - 1).map((x, i) => (
              <div key={i} className="mt-1.5 flex items-center gap-2" data-extra-attempt={i}>
                <span className="w-14 text-[12px] font-medium text-dim">Attempt {"BCD"[i]}</span>
                <div className="flex rounded-[4px] border-[1.5px] border-line-strong p-0.5">
                  {(["claude", "codex"] as const).map((a) => (
                    <button
                      key={a}
                      onClick={() => patchExtra(i, { agent: a, model: defaultModelFor(a, settings) })}
                      className={cn("flex h-6 items-center gap-1.5 rounded-[2px] px-2 text-[12px] font-medium transition-colors", x.agent === a ? "bg-fg text-bg [&_svg]:text-bg" : "text-mute hover:text-dim")}
                    >
                      <AgentIcon agent={a} className="size-3" />
                      {agentLabel[a]}
                    </button>
                  ))}
                </div>
                <select
                  value={x.model}
                  onChange={(e) => patchExtra(i, { model: e.target.value })}
                  className="h-7 rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] font-medium text-fg focus:outline-none"
                >
                  {[...new Set([...modelsFor(x.agent, settings, modelLists), x.model])].map((m) => (
                    <option key={m} value={m}>
                      {modelLabelFor(x.agent, m, modelLists) || "default model"}
                    </option>
                  ))}
                </select>
              </div>
            ))}
        </div>

        </section>
      </div>
    </main>
  );
}
