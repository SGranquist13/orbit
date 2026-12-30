import { create } from "zustand";
import { nextPlace, visit, type Trail } from "../lib/history";
import { useApp } from "./app";
import { useToolbox } from "./toolbox";
import { useTranscriptNavigation } from "./transcriptNavigation";

type Scrolled = { path: number[]; top: number };
type Place = {
  key: string;
  chat: string | null;
  app: Partial<ReturnType<typeof useApp.getState>>;
  toolbox?: Partial<ReturnType<typeof useToolbox.getState>>;
  settings?: string;
  scrolled?: Scrolled[];
  reading?: { seq: number; top: number };
};

export const useNavigation = create<Trail<Place>>(() => ({ places: [], at: -1 }));

const exists = (p: Place) => {
  const id = p.chat ?? p.app.inboxThread;
  return !id || useApp.getState().workspaces.some(w => w.id === id);
};
export const canGo = (trail: Trail<Place>, step: 1 | -1) => nextPlace(trail, step, exists) >= 0;

function here(): Place {
  const s = useApp.getState();
  if (s.newWorkspaceOpen) return { key: "new", chat: null, app: { view: s.view, previousView: s.previousView } };
  const { view, previousView } = s;
  const base = { view, previousView };
  if (view === "workspace") return { key: "chat:" + s.selectedId, chat: s.selectedId, app: base };
  if (view === "plugins") return { key: "plugins:" + s.pluginTab, chat: null, app: { ...base, pluginTab: s.pluginTab, pluginsFrom: s.pluginsFrom } };
  if (view === "attempts") return { key: "attempts:" + s.selectedAttemptGroup, chat: null, app: { ...base, selectedAttemptGroup: s.selectedAttemptGroup } };
  if (view === "routines") return { key: ["routines", s.routinesTab, s.selectedRoutine].join(":"), chat: null,
    app: { ...base, routinesTab: s.routinesTab, selectedRoutine: s.selectedRoutine, backlogRepo: s.backlogRepo } };
  if (view === "toolbox") {
    const { tab, selectedRun } = useToolbox.getState();
    return { key: ["toolbox", tab, selectedRun].join(":"), chat: null, app: base, toolbox: { tab, selectedRun } };
  }
  if (view === "inbox") return { key: "inbox:" + s.inboxThread, chat: null, app: { ...base, inboxThread: s.inboxThread } };
  return { key: view, chat: null, app: base };
}

// ---- where on the page ----

const page = () => document.querySelector("[data-app-frame]");

function where(): Pick<Place, "scrolled" | "reading" | "settings"> {
  const root = page();
  if (!root) return {};
  const chat = root.querySelector<HTMLElement>("[data-transcript]");
  let reading: Place["reading"];
  // At the end of a chat, coming back means the newest message.
  if (chat && chat.scrollHeight - chat.scrollTop - chat.clientHeight >= 80) {
    const top = chat.getBoundingClientRect().top;
    const row = [...chat.querySelectorAll<HTMLElement>("[data-event-seq]")].find(r => r.getBoundingClientRect().bottom > top + 1);
    if (row) reading = { seq: Number(row.dataset.eventSeq), top: row.getBoundingClientRect().top - top };
  }
  const scrolled: Scrolled[] = [];
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (el.scrollTop <= 0 || el === chat || el.matches("textarea, option") || el.closest("[data-sidebar], .cm-editor, .xterm")) continue;
    const path: number[] = [];
    for (let at: Element = el; at !== root; at = at.parentElement!) path.unshift([...at.parentElement!.children].indexOf(at));
    scrolled.push({ path, top: el.scrollTop });
  }
  const settings = root.querySelector<HTMLElement>('[data-settings-nav][aria-current="true"]')?.dataset.settingsNav;
  return { scrolled, reading, settings };
}

let stopRestoring = () => {};
/** Lists load after the page opens, so keep trying for a moment, and stop as soon as the user moves. */
function restore(scrolled: Scrolled[]) {
  stopRestoring();
  let left = scrolled, frame = 0;
  const until = performance.now() + 2000;
  const inputs = ["wheel", "pointerdown", "keydown"] as const;
  const stop = () => {
    cancelAnimationFrame(frame);
    inputs.forEach(i => window.removeEventListener(i, stop, true));
  };
  const step = () => {
    left = left.filter(({ path, top }) => {
      const el = path.reduce<Element | null | undefined>((at, i) => at?.children[i], page());
      if (!el || el.scrollHeight - el.clientHeight < top - 1) return true;
      el.scrollTop = top;
      return false;
    });
    if (left.length && performance.now() < until) frame = requestAnimationFrame(step);
    else stop();
  };
  inputs.forEach(i => window.addEventListener(i, stop, { capture: true, passive: true }));
  stopRestoring = stop;
  frame = requestAnimationFrame(step);
}

// ---- moving ----

function leave() {
  const { places, at } = useNavigation.getState();
  if (places[at]) useNavigation.setState({ places: places.map((p, i) => i === at ? { ...p, ...where() } : p) });
}

let moving = false;
function open(at: number) {
  const place = useNavigation.getState().places[at];
  moving = true;
  useNavigation.setState({ at });
  const app = useApp.getState();
  if (place.key === "new") app.setNewWorkspaceOpen(true);
  else {
    if (place.toolbox) useToolbox.setState(place.toolbox);
    const thread = place.chat ?? place.app.inboxThread;
    if (thread) useTranscriptNavigation.setState({ reading: place.reading ? { workspaceId: thread, ...place.reading } : null });
    if (place.chat) {
      app.select(place.chat);
    } else {
      if (app.newWorkspaceOpen) app.setNewWorkspaceOpen(false);
      useApp.setState({ ...place.app, ...(place.settings ? { settingsSection: place.settings } : {}) });
      if (thread) app.openInboxThread(thread);
    }
  }
  moving = false;
  restore(place.scrolled ?? []);
}

export function go(step: 1 | -1) {
  const at = nextPlace(useNavigation.getState(), step, exists);
  if (at < 0) return false;
  leave();
  open(at);
}

let settling = false;
function changed() {
  if (moving || settling) return;
  const trail = useNavigation.getState();
  if (trail.places[trail.at]?.key === here().key) return;
  // One action can pass through a page on its way (closing New chat, then opening a chat).
  settling = true;
  leave();
  queueMicrotask(() => {
    settling = false;
    const now = useNavigation.getState(), place = here();
    const current = now.places[now.at];
    if (current?.key === place.key) return;
    stopRestoring();
    // Closing New chat or Settings is going back, not somewhere new.
    if ((current?.key === "new" || current?.key === "settings") && now.places[now.at - 1]?.key === place.key) {
      const back = now.places[now.at - 1];
      useNavigation.setState({ at: now.at - 1 });
      if (back.reading && back.chat) useTranscriptNavigation.setState({ reading: { workspaceId: back.chat, ...back.reading } });
      restore(back.scrolled ?? []);
      return;
    }
    useNavigation.setState(visit(now, place, now.places.length === 1 && current.key === "chat:null"));
  });
}

/** Follows every page change, whoever made it, and the back and forward buttons on a mouse. */
export function initNavigation() {
  const offApp = useApp.subscribe(changed), offToolbox = useToolbox.subscribe(changed);
  changed();
  const mouse = (e: MouseEvent) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (e.type === "mouseup" && !document.querySelector('[aria-modal="true"]')) go(e.button === 3 ? -1 : 1);
  };
  window.addEventListener("mousedown", mouse);
  window.addEventListener("mouseup", mouse);
  return () => {
    offApp();
    offToolbox();
    window.removeEventListener("mousedown", mouse);
    window.removeEventListener("mouseup", mouse);
  };
}
