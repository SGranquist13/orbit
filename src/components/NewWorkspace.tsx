import { chatTitle } from "../lib/chatTitle";
import { FirstProject } from "./FirstProject";
import { ChevronDown, Copy, Folder as FolderIcon, GitFork, ImagePlus, Lightbulb, SlidersHorizontal, Target, Zap } from "lucide-react";
import { GoalFields, goalChecks } from "./Goal";
import { goalApi, orchestratorApi, taskApi } from "../lib/ipc";
import { shortGoal } from "../lib/tasks";
import { useTasks } from "../stores/tasks";
import { FolderPlus, LoaderCircle, ShieldAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, workspacePackItems, type AgentKind, type Profile, type Template } from "../lib/ipc";
import { clearCreatedTask, MAX_DRAFT_CHARS, newChatStart, rememberProject, startOrKeep, writeNewChatDraft } from "../lib/drafts";
import { IMAGE_INTRO } from "../lib/debugPrompt";
import { appendPrompt, blankMark, draftText, placeholders, unfilled } from "../lib/templates";
import { chipLabel } from "../lib/completion";
import { agentProblem, agentTitle, isCore, offeredAgents } from "../lib/agents";
import { planFirstNote } from "../lib/planFirst";
import { defaultEffortFor, defaultModelFor, modelLabelFor, modelsFor } from "../lib/settings";
import { ModelMenu } from "./ModelMenu";
import { useApp } from "../stores/app";
import { useTargets } from "../stores/targets";
import { REMOTE_NOTE } from "./TargetBadge";
import { pickRepo } from "./Sidebar";
import { runToolboxCommand } from "../lib/toolbox/actions";
import { droppedByToolbox, isToolboxCommand } from "../lib/toolbox/slash";
import { askToTrust } from "./ProjectTrust";
import { UNTRUSTED_NOTE } from "../lib/trust";
import { OrbitHero } from "./OrbitHero";
import { AgentIcon, Button, IconButton, agentLabel, cn } from "./ui";
import { actionFailure, errorDetail } from "../lib/actionErrors";
import { isImageFile, prepareImage } from "../lib/images";
import { ActionToggle, ChipSelect, RoundIcon, chip } from "./prompt/HeaderChip";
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

/** The ways a task can run. Each shows only its own few fields. */
const runModes = [
  { id: "once", icon: Zap, label: "Once", detail: "One agent, one go" },
  { id: "goal", icon: Target, label: "Until it’s done", detail: "Keeps going until your checks pass" },
  { id: "parts", icon: GitFork, label: "In parts", detail: "Several agents share the work" },
  { id: "compare", icon: Copy, label: "Compare", detail: "Try it a few ways, pick the best" },
] as const;

function QuietSelect({ className, ref, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { ref?: React.Ref<HTMLSelectElement> }) {
  return (
    <span className="relative flex min-w-0 items-center">
      <select {...props} ref={ref} className={cn("h-8 min-w-0 max-w-52 cursor-pointer appearance-none truncate rounded-lg bg-panel pl-2 pr-6 text-right text-[13px] font-medium text-fg [field-sizing:content] hover:bg-hover", className)} />
      <ChevronDown aria-hidden className="pointer-events-none absolute right-1.5 size-3.5 text-mute" />
    </span>
  );
}

function Line({ label, children, ...props }: { label: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className="flex min-h-10 min-w-0 items-center gap-2 text-[13px] [&[hidden]]:hidden">
      <span className="flex-1 whitespace-nowrap text-mute">{label}</span>
      {children}
    </div>
  );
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
  const [effort, setEffort] = useState(() => defaultEffortFor(settings?.defaultAgent ?? "claude", settings));
  // Switching agent starts again from that agent's defaults in Settings.
  const chooseAgent = (next: AgentKind) => {
    setAgent(next);
    setModel(defaultModelFor(next, settings));
    setEffort(defaultEffortFor(next, settings));
  };
  const catalog = useApp((s) => s.agents);
  const modelLists = useApp((s) => s.agentModels);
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
  const profiles = useApp((s) => s.profiles);
  // Roles are opt-in: no role unless Settings > General names a default, never last time's pick
  // (silently inheriting a read-only profile is a trap).
  const [profileId, setProfileId] = useState(() => useApp.getState().newWorkspacePrefill?.profile ?? settings?.defaultProfile ?? "");
  const profile = profiles.find((p) => p.id === profileId);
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
  // "Add a chat to this task" on Tasks.
  const [task, setTask] = useState(() => useApp.getState().newWorkspacePrefill?.task ?? null);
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
  const [extras, setExtras] = useState<{ agent: AgentKind; model: string; effort: string }[]>(() => {
    const first = settings?.defaultAgent ?? "claude";
    const other: AgentKind = first === "claude" ? "codex" : "claude";
    return [other, first, other].map((a) => ({ agent: a, model: defaultModelFor(a, settings), effort: defaultEffortFor(a, settings) }));
  });
  const patchExtra = (i: number, patch: Partial<{ agent: AgentKind; model: string; effort: string }>) =>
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
    if (p.agent && p.agent !== agent) chooseAgent(p.agent);
    if (p.model && modelsFor(nextAgent, settings, modelLists).includes(p.model)) setModel(p.model);
  };

  /** Puts the caret on the first blank, selected so that typing replaces it; else at the end. */
  const selectBlank = (text: string) => requestAnimationFrame(() => {
    const el = ref.current;
    if (!el) return;
    const found = /\[[A-Za-z_][A-Za-z0-9 ]*\]/.exec(text);
    el.focus();
    el.setSelectionRange(found ? found.index : text.length, found ? found.index + found[0].length : text.length);
  });
  // What the last suggestion put in the box: still untouched, another one replaces it.
  const suggested = useRef("");
  const suggest = (text: string, id?: string) => {
    if (prompt.trim() && prompt !== suggested.current) {
      setPrompt(appendPrompt(prompt, text));
      selectBlank(appendPrompt(prompt, text));
      return;
    }
    if (template?.runAsGoal) { setGoalMode(false); setChecks(""); }
    if (id) pickTemplate(id);
    else {
      setTemplateId("");
      setPrompt(text);
      selectBlank(text);
    }
    suggested.current = text;
  };

  const pickTemplate = (id: string) => {
    const t: Template | undefined = templates.find((x) => x.id === id);
    setTemplateId(id);
    setTvals({});
    if (!t) return;
    setPrompt(draftText(t.body));
    selectBlank(draftText(t.body));
    if (t.agent) {
      if (t.agent !== agent) chooseAgent(t.agent);
      setModel(t.model ?? defaultModelFor(t.agent, settings));
    } else if (t.model) setModel(t.model);
    if (t.profile && profiles.some((p) => p.id === t.profile)) {
      setProfileId(t.profile);
    }
    setGoalMode(t.runAsGoal);
    if (t.runAsGoal) setOrchestrate(false);
    setChecks(t.goalChecks.join("\n"));
  };
  const setSlot = (slot: string, value: string) => {
    const next = { ...tvals, [slot]: value };
    setTvals(next);
    if (template) setPrompt(draftText(template.body, next));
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
      if (asked.task) setTask(asked.task);
      if (asked.profile) { setProfileId(asked.profile); }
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
    profile?.readonly ? "This role already only reads" : !isCore(agent) ? `Orbit can't hold ${agentTitle[agent]} to read-only` : isToolboxCommand(prompt) ? "Toolbox commands plan by themselves" :
    skill ? "Plan first works with a plain message, not a skill" : "";
  const planning = planFirst && !planBlocker;
  const runSkill = skillsBlocker ? undefined : skill;
  const skillProblem = runSkill && image ? "Skills can't take attachments. Remove the image or send a plain message." : "";
  const blocked = imageBlocker || skillProblem ||
    (orchestrate ? "" : [agent, ...(attempts ? extras.slice(0, count - 1).map((x) => x.agent) : [])].map((a) => agentProblem(a, { readOnly: profile?.readonly, remote: !!remote })).find(Boolean) ?? "");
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

  /** A failure is shown and the chat stays a task of its own; it has already started. */
  const joinTask = async (ids: string[]) => {
    if (task) await useTasks.getState().change(() => taskApi.addChats(task.id, ids, task.goal));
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
        await joinTask([o.leadWorkspaceId]);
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
          attempts: [{ agent, model: model || null, effort }, ...extras.slice(0, count - 1).map((x) => ({ agent: x.agent, model: x.model || null, effort: x.effort }))],
          profile: profile?.id ?? null,
        });
        created();
        useApp.getState().upsertAttemptGroup(group);
        await joinTask(group.workspaceIds);
        close();
        useApp.getState().openAttempts(group.id);
        return;
      }
      // No prompt = set the workspace up first: the worktree exists, the agent starts with your first message.
      const ws = await api.createWorkspace({
        repoId,
        name: name.trim() || chatTitle(prompt) || "New chat",
        agent,
        model: model || null,
        effort,
        prompt: !goalMode && !withImage && !planning && !runSkill && prompt.trim() ? prompt : null,
        profile: profile?.id ?? null,
        ...(waiting ? { afterWorkspaceId: after, afterMode } : {}),
        ...(remote ? { targetId: remote } : {}),
      });
      await joinTask([ws.id]);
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
      if (unsent) useApp.getState().setError(actionFailure("Chat created, but the task didn’t start.", unsent.failed,
        "Your task is in the chat box." + (withImage ? " Attach the image again before sending." : " Check the conversation before sending it.") + (planning ? " Turn on Plan first again if you only want a plan." : "")));
    } catch (e) {
      useApp.getState().setError(String(e));
      setBusy(false);
    }
  };

  const mode = orchestrate ? "parts" : goalMode ? "goal" : count > 1 ? "compare" : "once";
  const chooseMode = (next: typeof mode) => {
    setOrchestrate(next === "parts");
    setGoalMode(next === "goal");
    setCount(n => next === "compare" ? Math.max(2, n) : 1);
    useApp.setState({ newOrchestration: false, newWorkspaceAttempts: 1 });
  };
  // Said in the box whenever Start can't go, so it is never just greyed out.
  // A suggestion's template already shows in the box, so it is not listed as a setting.
  const pickedTemplate = template && prompt !== suggested.current ? template : undefined;
  const needs = missing.length ? `Fill in ${missing.map(blankMark).join(" and ")} to start.`
    : orchestrate && !prompt.trim() ? "Write the task to split, then plan the parts."
    : goalMode && !prompt.trim() ? "Say what you want done to start."
    : goalMode && (turns < 1 || minutes < 1) ? "Give the goal at least one turn and one minute."
    : !!after && !goalMode && !orchestrate && !prompt.trim() ? "Write the task to hold until then."
    : "";
  const startFromIssue = () => {
    if (repoId) rememberProject(repoId);
    close();
    useApp.getState().setView("issues");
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
      className={cn("relative flex min-w-0 flex-1 flex-col items-center justify-center overflow-y-auto bg-bg p-4 [scrollbar-gutter:stable_both-edges]", explicit && options && "pt-12")}
      onKeyDown={e => {
        if (e.key === "Escape") close();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void create(); }
      }}>
      {explicit && <IconButton label="Close new chat" className="absolute right-4 top-4" onClick={close} />}
      <div className="flex max-h-full w-full max-w-[760px] flex-col">
        {!options && <div className="mb-7 flex shrink-0 flex-col items-center gap-2 [@media(max-height:700px)]:mb-4">
          {/* The art is made for a dark page; the light one goes without. It has empty space around it. */}
          <div data-orbit-mark className="on-dark -mb-4 -mt-6"><OrbitHero size={window.innerHeight < 700 ? 128 : 184} /></div>
          <h1 className="text-[24px] font-semibold tracking-tight">What should we work on?</h1>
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
                <FolderPlus className="size-3.5" /> Add project
              </Button>
            )}
            <div data-chip className={chip}>
              <ModelMenu aria-label="Model" agent={agent} model={model} effort={effort} local={localModels} onAgent={chooseAgent}
                onChange={(m, e) => { setModel(m); setEffort(e); }} />
            </div>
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
            {task && <p data-new-chat-task className="flex items-center gap-2 px-4 pr-14 pt-3 text-[12px] text-dim">
              <span className="min-w-0 truncate" title={task.goal}>Part of “{shortGoal(task.goal, 80)}”</span>
              <button type="button" className="shrink-0 rounded text-mute hover:text-fg" aria-label="Make it a task of its own" title="Make it a task of its own" onClick={() => setTask(null)}><X className="size-3.5" /></button>
            </p>}
            {draftWarning && <p role="status" className="px-4 pr-14 pt-3 text-[12px] text-fg">{draftWarning}</p>}
            {(blocked || needs) && <p role="status" data-start-needs className="px-4 pr-14 pt-3 text-[12px] font-medium text-fg">{blocked || needs}</p>}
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
              placeholder="Describe the task in your own words"
              className={options ? "min-h-[72px]" : "min-h-[108px] [@media(max-height:700px)]:min-h-[72px]"}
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
              onClick={() => { if (goalMode) chooseMode("once"); else { chooseMode("goal"); setOptions(true); } }} />
            <ActionToggle label="Skills" on={skillsOpen && !skillsBlocker} disabled={!!skillsBlocker} icon={<Zap className="size-[18px]" />}
              title={skillsBlocker || "Skills (or type /)"}
              onMouseDown={(e) => e.preventDefault()} onClick={() => { setSkillsOpen(!skillsOpen); ref.current?.focus(); }} />
          </>}
          submit={<div className="flex shrink-0 items-center gap-1">
            <MicButton wsId={voiceId} shortcut={false} />
            <Button variant="primary" className="h-9 rounded-full px-4" title={untrusted ? UNTRUSTED_NOTE : needs || (prompt.trim() || withImage ? "Ctrl+Enter" : "Create the chat now. The agent starts with your first message (Ctrl+Enter)")} onClick={() => void create()} disabled={untrusted || !!blocked || !!needs || !repoId || busy}>
              {busy && <LoaderCircle className="size-3.5 animate-spin" />}
              {orchestrate ? "Plan parts" : waiting ? "Queue" : attempts ? `Start ${count} attempts` : "Start"}
            </Button>
          </div>}
        />
        {!options && <Suggestions templates={templates} onPick={suggest} />}
        {untrusted && (
          <div data-testid="untrusted-project" className="mt-2 flex shrink-0 items-center gap-2 px-2 py-1 text-[13px] text-dim">
            <ShieldAlert aria-hidden className="size-4 shrink-0 text-mute" />
            <span className="min-w-0 flex-1">{UNTRUSTED_NOTE}</span>
            <Button variant="outline" onClick={() => askToTrust(repoId)}>Trust project</Button>
          </div>
        )}
        {!options && (model && model !== defaultModelFor(agent, settings) || name || pickedTemplate || profile || remote || after || goalMode || orchestrate || count > 1) && <button className="mt-2 shrink-0 truncate text-center text-[12px] text-mute hover:text-fg" onClick={() => setOptions(true)}>
          {[model && model !== defaultModelFor(agent, settings) && (modelLabelFor(agent,model,modelLists) || model), name, pickedTemplate && chipLabel(pickedTemplate.name), profile?.name, remote && "Remote", after && "Waiting", goalMode && "Until it’s done", orchestrate && "In parts", count > 1 && `${count} attempts`].filter(Boolean).join(" · ")}
        </button>}
        <section id="workspace-options" aria-label="Workspace options" hidden={!options} className="mt-3 min-h-0 overflow-y-auto rounded-2xl bg-panel p-5">
          <h2 id="run-title" className="text-[13px] font-medium">How should it run?</h2>
          <div role="group" aria-labelledby="run-title" className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {runModes.map(({ id, icon: Icon, label, detail }) => (
              <button type="button" key={id} data-run={id} data-attempts={id === "once" ? 1 : undefined} aria-pressed={mode === id}
                disabled={id === "compare" && waiting} title={id === "compare" && waiting ? "Set Start to Now first" : undefined}
                onClick={() => { chooseMode(id); ref.current?.focus(); }}
                className={cn("flex flex-col items-start justify-start rounded-xl border p-3 text-left hover:bg-hover disabled:opacity-40", mode === id ? "border-fg bg-raised" : "border-line")}>
                <Icon aria-hidden className="size-4 text-dim" />
                <span className="mt-2 text-[13px] font-medium">{label}</span>
                <span className="mt-0.5 text-[12px] leading-snug text-mute">{detail}</span>
              </button>
            ))}
          </div>

          {goalMode && <div className="mt-3 [&>div]:border-0 [&>div]:px-0"><GoalFields testFirst={testFirst} setTestFirst={setTestFirst} checks={checks} setChecks={setChecks} turns={turns} setTurns={setTurns} minutes={minutes} setMinutes={setMinutes} repoId={repoId} /></div>}
          {orchestrate && <p className="mt-3 text-[13px] text-mute">You check the proposed parts, agents and order before anything starts.</p>}
          {mode === "compare" && (
            <div data-testid="attempts-control" className="mt-3">
              <Line label="Attempts">
                <div className="flex gap-1">
                  {[2, 3, 4].map((n) => (
                    <button type="button" key={n} data-attempts={n} aria-pressed={count === n}
                      onClick={() => { setCount(n); useApp.setState({ newWorkspaceAttempts: 1 }); }}
                      className={cn("size-8 rounded-lg text-[13px] font-medium tabular-nums", count === n ? "bg-fg text-bg" : "text-dim hover:bg-hover")}>
                      {n}
                    </button>
                  ))}
                </div>
              </Line>
              {!prompt.trim() && !withImage && <p className="text-[12px] text-mute">Write a task to run it as several attempts.</p>}
              {extras.slice(0, count - 1).map((x, i) => (
                <div key={i} className="flex min-h-10 items-center gap-2" data-extra-attempt={i}>
                  <span className="flex-1 text-[13px] text-mute">Attempt {"BCD"[i]}</span>
                  <AgentIcon agent={x.agent} />
                  <QuietSelect aria-label={`Agent for attempt ${"BCD"[i]}`} value={x.agent}
                    onChange={(e) => { const a = e.target.value as AgentKind; patchExtra(i, { agent: a, model: defaultModelFor(a, settings), effort: defaultEffortFor(a, settings) }); }}>
                    {offeredAgents(catalog, x.agent).map((a) => <option key={a} value={a}>{agentLabel[a]}</option>)}
                  </QuietSelect>
                  <ModelMenu aria-label={`Model for attempt ${"BCD"[i]}`} agent={x.agent} model={x.model} effort={x.effort}
                    onChange={(m, e) => patchExtra(i, { model: m, effort: e })}
                    className="h-8 max-w-[260px] rounded-lg px-2 hover:bg-hover" />
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-x-8 sm:grid-cols-2">
            {candidates.length > 0 && !goalMode && !orchestrate && (
              <Line label="Start" data-testid="start-after">
                <QuietSelect aria-label="Start" data-testid="start-after-select" value={after} onChange={(e) => setAfterId(e.target.value)} className="max-w-40">
                  <option value="">Now</option>
                  {candidates.map((w) => <option key={w.id} value={w.id}>After {w.name}</option>)}
                </QuietSelect>
                {after && (
                  <QuietSelect aria-label="When that chat" data-testid="start-after-mode" value={afterMode} onChange={(e) => setAfterMode(e.target.value as "merged" | "done")}>
                    <option value="merged">merges</option>
                    <option value="done">finishes</option>
                  </QuietSelect>
                )}
              </Line>
            )}
            {targets.length > 0 && (
              <Line label="Run on" data-testid="where-control">
                <QuietSelect aria-label="Run on" data-testid="where-select" value={remote} onChange={(e) => setTargetId(e.target.value)}
                  title={remote ? "Works there: chat, stop, resume, changes and Ship" : undefined}>
                  <option value="">This PC</option>
                  {targets.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.kind === "ssh" ? "SSH" : "Docker"})</option>)}
                </QuietSelect>
              </Line>
            )}
            {profiles.length > 0 && (
              <Line label="Role">
                <QuietSelect aria-label="Role" data-testid="role-select" value={profile?.id ?? ""}
                  onChange={(e) => { const p = profiles.find((x) => x.id === e.target.value); if (p) pickProfile(p); else setProfileId(""); }}>
                  <option value="">None</option>
                  {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.readonly ? " (read only)" : ""}</option>)}
                </QuietSelect>
              </Line>
            )}
            <Line label="Start from" data-testid="template-picker">
              <QuietSelect ref={templateRef} aria-label="Start from" data-testid="template-select" value={templateId}
                onChange={(e) => e.target.value === "issue" ? startFromIssue() : pickTemplate(e.target.value)}>
                <option value="">Blank</option>
                {templates.length > 0 && <optgroup label="Templates">
                  {templates.map((t) => <option key={t.id} value={t.id}>{chipLabel(t.name)}</option>)}
                </optgroup>}
                <option value="issue">A GitHub or Linear issue…</option>
              </QuietSelect>
            </Line>
            <Line label="Name">
              <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)"
                className="h-8 w-44 min-w-0 rounded-lg bg-transparent px-2 text-right text-[13px] font-medium placeholder:font-normal placeholder:text-mute hover:bg-hover" />
            </Line>
          </div>
          {profile?.description && <p className="mt-2 text-[12px] text-mute">{profile.name}: {profile.description}</p>}
          {slots.length > 0 && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              {slots.map((p) => (
                <label key={p.name} className="min-w-0 text-[12px] text-mute">
                  {p.name}
                  <input data-template-field={p.name} value={tvals[p.name] ?? ""} onChange={(e) => setSlot(p.name, e.target.value)}
                    placeholder={p.def ?? "required"}
                    className="mt-1 block h-8 w-full rounded-lg bg-raised px-2 text-[13px] text-fg placeholder:text-mute" />
                </label>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
