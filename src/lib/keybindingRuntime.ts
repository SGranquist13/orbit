import { go } from "../stores/navigation";
import { workspaceShortcutOrder } from "./recents";
import { useDetail } from "../stores/detail";
import { openTranscriptSearch } from "../stores/transcriptNavigation";
import { shareRun } from "../components/ShareRun";
import { usePreview } from "../stores/preview";
import { openSelectedInEditor } from "./openEditor";
import { useApp } from "../stores/app";
import { useCode } from "../stores/code";
import { useTheme } from "./theme";
import { registerHandler, createDispatcher, normalizeEvent, bindings } from "./keybindings";
import { useVoice } from "../stores/voice";
import { explorerAction } from "../components/code/Explorer";
import { openCodeFolder } from "../components/code/FolderSwitcher";
import { discardReview, reviewTarget, sendReview } from "../stores/review";

export let recordingKeys = false;
export function setRecordingKeys(value: boolean) {
  recordingKeys = value;
}

export async function showCode(explorer = false, quick = false) {
  const s = useApp.getState(),
    code = useCode.getState(),
    ws = s.workspaces.find((w) => w.id === s.selectedId);
  if (!code.activeRoot && ws && !ws.targetId) await code.openRoot(ws.path, { workspaceId: ws.id });
  s.setView("code");
  if (quick) code.setQuickOpen(true);
  if (explorer) useCode.setState({ explorerHidden: false, explorerFocus: Date.now() });
}

/** The workspace voice input should target: the open chat, or the Code view's workspace. */
export function voiceTarget(): string | null {
  const s = useApp.getState(),
    c = useCode.getState();
  if (s.view === "code") return c.roots.find((r) => r.path === c.activeRoot)?.workspaceId ?? s.selectedId;
  return s.view === "workspace" ? s.selectedId : s.view === "inbox" ? s.inboxThread : null;
}

export function installKeybindings(hint: (message: string) => void) {
  const off: (() => void)[] = [];
  const add = (id: string, fn: () => unknown) => off.push(registerHandler(id, fn));
  add("workbench.searchTranscripts", openTranscriptSearch);
  add("workbench.shareRun", () => { const id = useApp.getState().selectedId; if (id) shareRun(id); });
  add("workbench.commandPalette", () => useApp.getState().setPaletteOpen(true));
  add("workbench.openInEditor", () => openSelectedInEditor());
  add("code.quickOpen", () => void showCode(false, true));
  add("code.focusExplorer", () => void showCode(true));
  for (const v of ["inbox", "code", "routines", "issues", "review", "memory"] as const) {
    add(`views.${v}`, () => (v === "code" ? void showCode() : useApp.getState().setView(v)));
  }
  add("views.control", () => useApp.getState().setView("tasks"));
  add("views.toolbox", () => useApp.getState().setView("toolbox"));
  add("workbench.newWorkspace", () => useApp.getState().setNewWorkspaceOpen(true));
  for (let i = 1; i <= 9; i++) {
    add(`workbench.workspace${i}`, () => {
      const s = useApp.getState();
      const visible = [...document.querySelectorAll<HTMLElement>("aside [data-shortcut-id], aside [data-workspace]")]
        .filter(el => el.getClientRects().length)
        .map(el => el.dataset.shortcutId ?? el.dataset.workspace!);
      const projectOrder = s.repos.flatMap(r => s.workspaces.filter(w => w.repoId === r.id).map(w => w.id));
      const id = workspaceShortcutOrder(visible, projectOrder)[i - 1];
      if (!id) return false;
      s.select(id);
    });
  }
  add("review.send", () => {
    const id = reviewTarget();
    if (id) void sendReview(id);
    return !!id;
  });
  add("review.discard", () => {
    const id = reviewTarget();
    if (id) void discardReview(id);
    return !!id;
  });
  add("workbench.settings", () => useApp.getState().openSettings());
  add("workbench.keyboardShortcuts", () => {
    useApp.getState().openSettings();
    useApp.setState({ settingsSection: "shortcuts" });
  });
  add("workbench.theme", () => useTheme.getState().toggle());
  add("chat.detail", () => {
    if (useApp.getState().view !== "workspace") return false;
    useDetail.getState().cycle();
  });
  add("workbench.focusMode", () => {
    const s = useApp.getState();
    s.setFocusMode(!s.focusMode);
  });
  add("workbench.togglePreview", () => {
    const s = useApp.getState();
    const id = s.selectedId;
    if (!id) return false;
    const open = !s.shipOpen || !usePreview.getState().tabs[id];
    usePreview.getState().setTab(id, open);
    s.setShipOpen(open);
    s.setView("workspace");
  });
  add("workbench.toggleShip", () => {
    const s = useApp.getState();
    s.setShipOpen(!s.shipOpen);
  });
  // A terminal keeps these keys for moving by word.
  add("workbench.back", () => document.activeElement?.closest(".xterm") ? false : go(-1));
  add("workbench.forward", () => document.activeElement?.closest(".xterm") ? false : go(1));
  add("workbench.toggleSidebar", () => {
    if (useApp.getState().view === "code") useCode.setState((s) => ({ explorerHidden: !s.explorerHidden }));
    else {
      const s = useApp.getState();
      s.setSidebarCollapsed(!s.sidebarCollapsed);
    }
  });
  add("code.toggleActivity", () => useCode.setState((s) => ({ activityOpen: !s.activityOpen })));
  add("agent.openChat", () => {
    const s = useApp.getState(),
      c = useCode.getState();
    const id = s.view === "code" ? c.roots.find((r) => r.path === c.activeRoot)?.workspaceId : s.selectedId;
    if (!id) return false;
    s.select(id);
    s.setView("workspace");
  });
  // Tap toggles dictation, hold is push-to-talk: keydown starts, keyup (of the chord) ends.
  add("voice.dictate", () => {
    const id = voiceTarget();
    if (!id) return false;
    useVoice.getState().startHold(id);
  });
  add("voice.handsFree", () => {
    const id = voiceTarget();
    if (!id) return false;
    void useVoice.getState().toggleHandsFree(id);
  });
  const activeRel = () => {
    const s = useCode.getState();
    return s.roots.find((r) => r.path === s.activeRoot)?.activeRel;
  };
  const codeActions: Record<string, () => unknown> = {
    newFile: () => {
      useCode.setState({ explorerHidden: false });
      explorerAction("new-file");
    },
    openFolder: () => void openCodeFolder(),
    save: () => {
      const rel = activeRel();
      if (rel) void useCode.getState().save(rel);
    },
    saveAll: () => void useCode.getState().saveAll(),
    closeTab: () => {
      const rel = activeRel();
      if (rel) void useCode.getState().closeTab(rel);
    },
    closeAll: () => void useCode.getState().closeAllTabs(),
    reopenTab: () => void useCode.getState().reopenTab(),
    nextTab: () => useCode.getState().cycleTab(1),
    previousTab: () => useCode.getState().cycleTab(-1),
    toggleTerminal: () => useCode.getState().toggleTerminal(),
    newTerminal: () => useCode.getState().newTerminal(),
    togglePanel: () => useCode.setState((s) => ({ bottomOpen: !s.bottomOpen })),
    search: () => useCode.getState().openSearch(),
    toggleMode: () => useCode.getState().toggleMode(),
    toggleDiff: () => useCode.getState().toggleDiff(),
  };
  for (const [id, fn] of Object.entries(codeActions)) {
    add(`code.${id}`, () => (useApp.getState().view === "code" ? fn() : false));
  }
  const dispatcher = createDispatcher();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onKey = (e: KeyboardEvent) => {
    if (recordingKeys || e.isComposing || e.key === "Dead") return;
    const key = normalizeEvent(e);
    if (!key) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    const editor = !!target?.closest(".cm-editor"),
      terminal = !!target?.closest(".xterm");
    if (
      !dispatcher.pending &&
      !editor &&
      !terminal &&
      target?.closest("input, textarea, select, [contenteditable=true]") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !/^F\d+$/.test(e.key)
    )
      return;
    const context = { code: useApp.getState().view === "code", editor, terminal };
    const result = dispatcher.press(key, context, useApp.getState().settings?.keybindings ?? {});
    if (result.handled) {
      e.preventDefault();
      e.stopPropagation();
    }
    clearTimeout(timer);
    hint(result.hint);
    if (result.hint && !dispatcher.pending) timer = setTimeout(() => hint(""), 2000);
  };
  const modifierNames: Record<string, string> = { Control: "ctrl", Meta: "ctrl", Shift: "shift", Alt: "alt", AltGraph: "alt" };
  const onKeyUp = (e: KeyboardEvent) => {
    if (!useVoice.getState().holding()) return;
    const parts = (bindings("voice.dictate", useApp.getState().settings?.keybindings)[0] ?? "").split(" ").pop()!.split("+");
    const released = modifierNames[e.key] ?? normalizeEvent({ key: e.key, code: e.code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false });
    if (released && parts.includes(released)) useVoice.getState().endHold();
  };
  const cancel = () => {
    useVoice.getState().endHold();
    dispatcher.cancel();
    hint("");
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", cancel);
  window.addEventListener("keyup", onKeyUp, true);
  return () => {
    off.forEach((fn) => fn());
    clearTimeout(timer);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("keyup", onKeyUp, true);
  };
}
