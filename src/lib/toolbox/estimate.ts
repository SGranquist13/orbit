// A rough range for the tokens a run will use: what the start form and the plan screen say. Pure; the
// window only words it. Counts "new" tokens, as runs do (input, output and cache writes), and leaves out
// opening a PR, which the token limit does not cover.
import type { AgentKind, Toolbox, ToolboxRun } from "../ipc";
import { number } from "./view";

export type Range = [low: number, high: number];
type Step = ToolboxRun["calls"][number]["step"];

/** Tokens per call until a project has runs of its own. Claude's figures stand in for Codex, which has not
 * been measured. */
export const START: Record<Step, Range> = {
  // Not measured on a real run since planner and reviewer requests were trimmed. The request's own overhead
  // is about 2,100 (measured against a stand-in API); the rest is a guess at what it reads and answers.
  planning: [8_000, 30_000],
  // One real run's one-line change used 36,006, on a setup with many user skills.
  writing: [30_000, 60_000],
  // One reviewer. Not measured on a real run since the trim, like planning.
  reviewing: [6_000, 25_000],
};
/** More per writing turn with connected apps. Measured: about 200 to list a 40-tool connector by name, and
 * about 390 for each tool loaded in full. */
export const CONNECTED_APPS: Range = [200, 4_000];
/** Writing a file the plan adds, a guess. */
export const NEW_FILE = 1_500;
/** The usual rule of thumb for text and code. */
export const BYTES_PER_TOKEN = 4;
/** Finished runs needed before a project's own numbers are used, and the most of them looked at. */
export const MIN_RUNS = 3;
export const LAST_RUNS = 10;

/** What the plan names, as the backend measured it. */
export interface PlanFiles { bytes: number; newFiles: number }

export interface Estimate {
  low: number;
  high: number;
  /** How many of the project's runs it rests on; 0 for the built-in starting values. */
  runs: number;
}

const finished = (r: ToolboxRun) => r.state === "handoff" || r.state === "complete" || r.state === "escaped";

/** The value a fraction of the way through the sorted numbers. */
const at = (sorted: number[], fraction: number) => {
  const i = (sorted.length - 1) * fraction;
  const [a, b] = [sorted[Math.floor(i)], sorted[Math.ceil(i)]];
  return a + (b - a) * (i - Math.floor(i));
};

/**
 * Low is one pass that needs no fix. High is every pass the toolbox allows, each after the first fixing
 * something and reviewed again. A targeted re-review runs only some reviewers; half of them is assumed.
 * With `files`, planning is done and only what is left is counted.
 */
export function estimate(toolbox: Toolbox, repoId: string, all: ToolboxRun[], files?: PlanFiles): Estimate {
  const here = all.filter((r) => r.repoId === repoId).sort((a, b) => b.createdAt - a.createdAt);
  const done = here.filter((r) => finished(r) && r.calls.length).slice(0, LAST_RUNS);
  // Stopped and failed runs add the calls that did complete, but do not count towards having enough.
  const since = done.length ? done[done.length - 1].createdAt : 0;
  const calls = done.length >= MIN_RUNS ? here.filter((r) => r.createdAt >= since).flatMap((r) => r.calls) : [];
  let learned = done.length >= MIN_RUNS;
  const per = (step: Step, agent: AgentKind): Range => {
    const seen = calls.filter((c) => c.step === step && c.agent === agent).map((c) => c.tokens).sort((a, b) => a - b);
    // The middle half of what was seen.
    if (seen.length >= MIN_RUNS) return [at(seen, 0.25), at(seen, 0.75)];
    learned = false;
    return START[step];
  };

  const { implementer, planner } = toolbox;
  const apps: Range = toolbox.useConnectedApps && implementer.agent === "claude" ? CONNECTED_APPS : [0, 0];
  const read = files ? files.bytes / BYTES_PER_TOKEN : 0;
  const writing = per("writing", implementer.agent);
  const extra = read + (files?.newFiles ?? 0) * NEW_FILE;
  const turn: Range = [writing[0] + apps[0] + extra, writing[1] + apps[1] + extra];
  const reviews = toolbox.lanes.filter((l) => l.enabled).map((l) => {
    const [low, high] = per("reviewing", l.agent ?? planner.agent);
    // A reviewer may also read the changed files whole.
    return [low, high + read] as Range;
  });
  const sum = (i: 0 | 1) => reviews.reduce((total, r) => total + r[i], 0);
  const passes = toolbox.loop.maxIterations;
  const again = toolbox.loop.reReview === "full" || !reviews.length ? 1 : Math.ceil(reviews.length / 2) / reviews.length;
  const plan: Range = files ? [0, 0] : per("planning", planner.agent);

  return {
    low: plan[0] + turn[0] + sum(0),
    high: plan[1] + passes * turn[1] + sum(1) * (1 + (passes - 1) * again),
    runs: learned ? done.length : 0,
  };
}

/** Two significant figures: anything finer would read as a promise. */
export function rough(tokens: number) {
  if (tokens < 100) return Math.round(tokens);
  const step = 10 ** (Math.floor(Math.log10(tokens)) - 1);
  return Math.round(tokens / step) * step;
}

/** The two ends say what they mean: a clean first pass, and every allowed pass spent on fixes. */
export function range({ low, high }: Estimate, passes: number) {
  const [from, to] = [number(rough(low)), number(rough(high))];
  return passes > 1 ? `about ${from} tokens if the first pass is clean, up to ${to} if every pass is needed` : `${from} to ${to} tokens`;
}

export const basis = ({ runs }: Estimate) => (runs ? `Based on your last ${runs} runs here.` : "A rough guess until you have run a few here.");

/** What to say beside a token limit the estimate reaches. `used` is what the run has spent already. */
export function limitNote({ low, high }: Estimate, limit: number | null, used = 0): { warn: boolean; text: string } | null {
  if (limit === null || used + high <= limit) return null;
  return used + low > limit
    ? { warn: true, text: "Even the low estimate is above this limit, so the run will probably stop early." }
    : { warn: false, text: "A run that needs more passes may stop at this limit." };
}
