// Folds the flat normalized event stream into blocks the chat view renders.
import { isAuthFailure } from "./signin";
import type { AgentEvent, FileRef, ImageRef, StoredEvent } from "./ipc";

export interface ToolCallView {
  id: string;
  name: string;
  input: unknown;
  output?: string;
  isError?: boolean;
  images?: ImageRef[];
}

export type Block =
  | { kind: "pairNotes"; key: string; notes: import("./ipc").PairNote[] }
  | { kind: "preview"; key: string; image: ImageRef; url: string; width: number }
  | { kind: "info"; key: string; message: string }
  | { kind: "commentsAddressed"; key: string; total: number; resolved: number; repliedOnly: number; prNumber: number }
  | { kind: "orchestration"; key: string; event: Extract<AgentEvent, { type: "orchestration" }> }
  | { kind: "goal"; key: string; event: Extract<AgentEvent, { type: "goal" }> }
  | { kind: "checks"; key: string; event: Extract<AgentEvent, { type: "checks" }>; sentFix?: boolean }
  | { kind: "user"; origin?: "mcp" | "slack" | "linear"; key: string; text: string; skill?: string; images?: ImageRef[]; files?: FileRef[]; rewindSeq?: number }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | { kind: "tools"; key: string; calls: ToolCallView[] }
  | {
      kind: "turnEnd";
      key: string;
      durationMs: number | null;
      costUsd: number | null;
      /** Total tokens the turn consumed (input + output + cache), from its `usage` event. */
      tokens: number | null;
      error: string | null;
      interrupted: boolean;
      /** Why the turn was cut off, when the user didn't stop it. */
      note?: string;
    }
  | { kind: "plan"; key: string; done: number; total: number }
  | { kind: "handoffBrief"; key: string; text: string; fallback: boolean }
  | { kind: "sessionReset"; key: string }
  | { kind: "error"; key: string; message: string };

/** `thinking` keeps the agent's reasoning; left out otherwise, so it never splits a run of steps. */
export function fold(events: StoredEvent[], thinking = false): Block[] {
  const blocks: Block[] = [];
  const calls = new Map<string, ToolCallView>();
  let turnTokens: number | null = null;
  let lastTurnSeq: number | undefined;
  let pairBlock: Extract<Block, { kind: "pairNotes" }> | undefined;

  for (const { seq, event: ev } of events) {
    const key = String(seq);
    const last = blocks[blocks.length - 1];
    switch (ev.type) {
      case "pairNotes":
        if (pairBlock) pairBlock.notes.push(...ev.notes);
        else { pairBlock = { kind: "pairNotes", key, notes: [...ev.notes] }; blocks.push(pairBlock); }
        break;
      case "preview": {
        const block: Block = { kind: "preview", key, image: ev.image, url: ev.url, width: ev.width };
        const turn = ev.turnSeq === undefined ? -1 : blocks.findIndex(b => b.kind === "turnEnd" && b.key === String(ev.turnSeq));
        if (turn < 0) blocks.push(block);
        else blocks.splice(turn + 1, 0, block);
        break;
      }
      case "commentsAddressed":
        blocks.push({ kind: "commentsAddressed", key, total: ev.total, resolved: ev.resolved, repliedOnly: ev.repliedOnly, prNumber: ev.prNumber });
        break;
      case "info":
        blocks.push({ kind: "info", key, message: ev.message });
        break;
      case "orchestration":
        blocks.push({ kind: "orchestration", key, event: ev });
        break;
      case "goal":
        if (ev.status !== "running" && last?.kind === "checks" && last.event.status === "running") blocks.pop();
        blocks.push({ kind: "goal", key, event: ev });
        break;
      case "checks":
        if (last?.kind === "checks" && last.event.status === "running") last.event = ev;
        else blocks.push({ kind: "checks", key, event: ev });
        break;
      case "plan":
        if (ev.items.length) blocks.push({ kind: "plan", key, done: ev.items.filter((i) => i.status === "done").length, total: ev.items.length });
        break;
      case "turnStarted":
        pairBlock = undefined;
        if (last?.kind === "checks" && last.event.status === "running") blocks.pop();
        break;
      case "userMessage":
        if (last?.kind === "checks" && last.event.status === "running") blocks.pop();
        if (ev.skill === "orbit:checks" && last?.kind === "checks") last.sentFix = true;
        blocks.push({ kind: "user", key, origin: ev.origin, text: ev.text, skill: ev.skill, images: ev.images, files: ev.files, rewindSeq: lastTurnSeq });
        break;
      case "message":
        if (ev.text.trim()) blocks.push({ kind: "assistant", key, text: ev.text });
        break;
      case "thinking":
        if (thinking) blocks.push({ kind: "thinking", key, text: ev.text });
        break;
      case "toolCall": {
        const call: ToolCallView = { id: ev.id, name: ev.name, input: ev.input };
        calls.set(ev.id, call);
        // Consecutive tool calls collapse into one group, like "5 tool calls".
        if (last?.kind === "tools") last.calls.push(call);
        else blocks.push({ kind: "tools", key, calls: [call] });
        break;
      }
      case "toolResult": {
        const call = calls.get(ev.id);
        if (call) {
          call.output = ev.output;
          call.isError = ev.isError;
          if (ev.images?.length) call.images = ev.images;
        }
        break;
      }
      case "usage":
        turnTokens = turnUsageTokens(ev);
        break;
      case "handoffBrief":
        blocks.push({ kind: "handoffBrief", key, text: ev.text, fallback: ev.fallback });
        break;
      case "sessionReset":
        pairBlock = undefined;
        blocks.push({ kind: "sessionReset", key });
        break;
      case "turnCompleted":
        lastTurnSeq = seq;
        // Claude prints a failure as a reply and again as the turn's error. Show it once.
        if (ev.isError && last?.kind === "assistant" && last.text.trim() === ev.error?.trim()) blocks.pop();
        blocks.push({
          kind: "turnEnd",
          key,
          durationMs: ev.durationMs,
          costUsd: ev.costUsd,
          tokens: turnTokens,
          error: ev.isError ? withNextStep(ev.error ?? "Turn failed") : null,
          interrupted: !!ev.interrupted,
          note: ev.interrupted && !ev.isError ? (ev.error ?? undefined) : undefined,
        });
        turnTokens = null;
        break;
      case "error":
        blocks.push({ kind: "error", key, message: ev.message });
        break;
      case "exited":
        // A turn cut short by this exit already says so, with the same output.
        if (ev.code !== null && ev.code !== 0 && !(last?.kind === "turnEnd" && last.error?.startsWith("The agent exited ("))) {
          blocks.push({
            kind: "error",
            key,
            message: `Agent exited with code ${ev.code}${ev.stderr ? `\n${ev.stderr}` : ""}`,
          });
        }
        break;
    }
  }
  return blocks;
}

/** Adds what to do next to an agent failure that doesn't say. */
export function withNextStep(error: string): string {
  const step = isAuthFailure(error)
    ? "Sign in again, then send your message again."
    : /hit your (usage )?limit|usage limit|rate.?limit|\b429\b/i.test(error)
      ? "Send it again after the limit resets, or switch to the other agent."
      : error.startsWith("The agent exited (")
        ? "Send a message to try again with a new agent process."
        : "";
  return step ? `${error}\n${step}` : error;
}

/** Tokens a turn added: input + output + cache writes (cache re-reads excluded, see lib/usage.ts). */
export function turnUsageTokens(u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) {
  return u.inputTokens + u.outputTokens + u.cacheWriteTokens;
}

/** 12400 -> "12.4k", 1_500_000 -> "1.5M". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 100_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function formatCost(usd: number): string {
  return usd > 0 && usd < 0.1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

/** One-line summary of a tool call's input, e.g. the command or file it touched. */
export function toolSummary(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
  switch (name) {
    case "Bash":
      return str(i.command);
    case "Read":
    case "ViewImage":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      if (Array.isArray(i.files)) return i.files.map((f) => base(String(f))).join(", ");
      return base(str(i.file_path) || str(i.notebook_path) || str(i.path));
    case "Grep":
    case "Glob":
      return str(i.pattern);
    case "WebSearch":
      return str(i.query);
    case "WebFetch":
      return str(i.url);
    case "Task":
    case "Agent":
      return str(i.description);
    case "TodoWrite":
      return Array.isArray(i.todos) ? `${i.todos.length} todos` : "";
    default:
      return "";
  }
}

export function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

export interface SavedTurn { turn: number; seq: number; message: string; sha: string | null; previous: string | null; saved: boolean }
/** Completed turns retain the nearest preceding save point when a turn changed no files. */
export function turns_with_commits(events: StoredEvent[]): SavedTurn[] {
  const turns: SavedTurn[] = [];
  let message = "", nearest: string | null = null;
  for (const e of events) {
    if (e.event.type === "userMessage") message = e.event.text.split("\n")[0];
    if (e.event.type !== "turnCompleted") continue;
    const sha: string | null = e.commitSha ?? nearest;
    turns.push({ turn: turns.length + 1, seq: e.seq, message, sha, previous: nearest, saved: !!e.commitSha });
    nearest = sha;
  }
  return turns;
}
export function nearest_sha_for_turn(turns: SavedTurn[], turn: number): string | null {
  return turns.findLast(t => t.turn <= turn && t.sha !== null)?.sha ?? null;
}

/** Whether the agent went on after the tools at `index`: a failure among them was not where it stopped. */
export function carriedOn(blocks: Block[], index: number): boolean {
  for (let i = index + 1; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === "assistant" || b.kind === "tools" || b.kind === "thinking") return true;
    if (b.kind === "user" || b.kind === "turnEnd") return false;
  }
  return false;
}

/** The end of a failed command's output: the reason is nearly always in its last lines. */
export function failureTail(output: string, lines = 3): string {
  return output.split(/\r?\n/).filter((l) => l.trim()).slice(-lines).join("\n");
}

/** Describe observed operations without implying a command succeeded. */
export function describeTools(calls: ToolCallView[]) {
  const edits = new Set<string>();
  let reads = 0, commands = 0, tests = 0, searches = 0, other = 0;
  for (const call of calls) {
    if (call.isError || call.output === undefined) continue;
    const input = (call.input ?? {}) as Record<string,unknown>;
    if (["Edit","Write","MultiEdit","NotebookEdit"].includes(call.name)) {
      const files = Array.isArray(input.files) ? input.files : [input.file_path ?? input.path ?? input.notebook_path];
      for (const file of files) if (typeof file === "string") edits.add(file); else other++;
    } else if (call.name === "Read") reads++;
    else if (["Glob","Grep","WebSearch"].includes(call.name)) searches++;
    else if (call.name === "Bash") {
      if (/\b(?:bun|npm|cargo|yarn|pnpm) (?:run )?test\b|\b(?:pytest|vitest)\b/.test(String(input.command))) tests++;
      else commands++;
    } else other++;
  }
  const parts = [
    edits.size && "edited "+edits.size+(edits.size === 1 ? " file" : " files"),
    reads && "read "+reads+(reads === 1 ? " file" : " files"),
    tests && "ran tests", commands && "ran "+commands+(commands === 1 ? " command" : " commands"),
    searches && "searched "+searches+(searches === 1 ? " time" : " times"),
    other && other+(other === 1 ? " other action" : " other actions"),
  ].filter(Boolean).join(", ");
  return parts ? parts[0].toUpperCase()+parts.slice(1) : "Tool details";
}
