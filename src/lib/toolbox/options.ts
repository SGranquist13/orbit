// What the user changes for one run on the start form, over the toolbox it starts from. Pure.
import type { RunOptions, Toolbox } from "../ipc";

/** Numbers are text while they are typed. An empty limit means none. */
export interface OptionsDraft extends Omit<RunOptions, "maxIterations" | "maxTokens" | "maxMinutes" | "test"> {
  passes: string;
  tokens: string;
  minutes: string;
  test: string;
}

export function optionsOf(t: Toolbox): OptionsDraft {
  return {
    stopThreshold: t.loop.stopThreshold,
    passes: String(t.loop.maxIterations),
    tokens: t.loop.maxTokens == null ? "" : String(t.loop.maxTokens),
    minutes: t.loop.maxMinutes == null ? "" : String(t.loop.maxMinutes),
    lanes: t.lanes.filter((l) => l.enabled).map((l) => l.id),
    extraCheck: "",
    planner: { agent: t.planner.agent, model: t.planner.model },
    implementer: { agent: t.implementer.agent, model: t.implementer.model },
    useConnectedApps: !!t.useConnectedApps,
    test: t.environment.test.join("\n"),
  };
}

export type Preset = "quick" | "standard" | "thorough";

/** Quick is one pass with one reviewer, standard is the toolbox as it is, thorough is every reviewer. */
export function preset(t: Toolbox, kind: Preset, now: OptionsDraft): OptionsDraft {
  const own = optionsOf(t);
  const pick = (passes: string, lanes: string[]) => ({ ...now, passes, lanes, stopThreshold: own.stopThreshold });
  if (kind === "standard") return pick(own.passes, own.lanes);
  if (kind === "thorough") return pick(String(Math.max(3, t.loop.maxIterations)), t.lanes.map((l) => l.id));
  return pick("1", [t.lanes.find((l) => l.id === "correctness")?.id ?? own.lanes[0] ?? t.lanes[0]?.id].filter((id): id is string => !!id));
}

export function presetOf(t: Toolbox, now: OptionsDraft): Preset | null {
  const key = (d: OptionsDraft) => JSON.stringify([d.passes.trim(), [...d.lanes].sort(), d.stopThreshold]);
  return (["standard", "quick", "thorough"] as const).find((k) => key(preset(t, k, now)) === key(now)) ?? null;
}

/** Whole numbers only; thousands separators are fine. */
const whole = (text: string) => {
  const plain = text.replace(/[\s,_]/g, "");
  return /^\d+$/.test(plain) ? Number(plain) : NaN;
};

export function toOptions(d: OptionsDraft): { options: RunOptions; problems: string[] } {
  const limit = (text: string) => (text.trim() ? whole(text) : null);
  const [passes, tokens, minutes] = [whole(d.passes), limit(d.tokens), limit(d.minutes)];
  const problems = [
    !(passes >= 1 && passes <= 20) && "Choose 1 to 20 passes.",
    tokens !== null && !(tokens >= 1000) && "Set the token limit to 1,000 or more, or leave it empty for none.",
    minutes !== null && !(minutes >= 1 && minutes <= 1440) && "Set the time limit to 1 to 1,440 minutes, or leave it empty for none.",
  ].filter((p): p is string => !!p);
  const { stopThreshold, lanes, planner, implementer, useConnectedApps } = d;
  return {
    problems,
    options: {
      stopThreshold, lanes, planner, implementer, useConnectedApps, maxIterations: passes, maxTokens: tokens, maxMinutes: minutes,
      extraCheck: d.extraCheck.trim(), test: d.test.split("\n").map((l) => l.trim()).filter(Boolean),
    },
  };
}

/** The toolbox the run will use. Matches RunOptions::apply in toolbox/config.rs. */
export function withOptions(t: Toolbox, o: RunOptions): Toolbox {
  const lanes = t.lanes.map((l) => ({ ...l, enabled: o.lanes.includes(l.id) }));
  return {
    ...t,
    loop: { ...t.loop, stopThreshold: o.stopThreshold, maxIterations: o.maxIterations, maxTokens: o.maxTokens, maxMinutes: o.maxMinutes },
    lanes: o.extraCheck ? [...lanes.filter((l) => l.id !== "your_check"), { id: "your_check", enabled: true, prompt: o.extraCheck, agent: null, model: null }] : lanes,
    planner: { ...t.planner, ...o.planner },
    implementer: { ...t.implementer, ...o.implementer },
    useConnectedApps: o.useConnectedApps || undefined,
    environment: { ...t.environment, test: o.test },
  };
}
