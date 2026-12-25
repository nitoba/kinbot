// What a run has used so far, read from T3 while the run is still going (issue #56: "pause before the next turn" has
// to include the turn that is running). The ledger only learns of a turn when it finishes, so a run that spends past its
// cap in one long turn would never be seen. T3's thread projection (`orchestration.getThreadProjection`) already holds:
//
// - `providerTurns[].tokenUsage` (`OrchestrationV2ProviderTurnTokenUsage`: usedTokens, inputTokens, cachedInputTokens,
//   outputTokens, updatedAt): T3's running snapshot of a turn that has not finished. `turnTokenUsage` replaces it once the
//   turn completes, and the ledger takes that one.
// - `providerThreads[].pendingBackgroundTasks`: a subagent, command or monitor T3 still tracks for the thread.
// - `runs[].userMessageId` → `messages[].scheduledTaskId`: which routine started the run (empty for a person or a bot).
// - `contextUsage` (`ThreadTokenUsageSnapshot`, with an optional `cost { amount, currency }`) is the provider thread's
//   own total, not one run's, so it is not used to price a run: a run is priced from its tokens at T3's own prices.
//
// Verified against T3 Code's contract (OrchestrationV2ThreadProjection). A provider whose running turn carries no
// `tokenUsage` is `reported: false`: its runs can only be judged when a turn finishes, and the app says so.
import { originRun } from "../shared/reserve.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";
import type { Tokens } from "../shared/spend.mts";

export type LiveTurn = { key: string; model: string; tokens: Tokens };

export type LiveRun = {
  /** The routine whose message started the run, or null for a person or another bot. */
  task: string | null;
  /** The turns of the run that have not finished, with what each has used so far. They never reach the ledger. */
  turns: LiveTurn[];
  /** true: a running turn reported usage. false: one is running and reports none. null: no turn is running yet. */
  reported: boolean | null;
  /** Grows while the run works (tokens used so far): a change is progress, whatever T3 writes to the thread. */
  mark: number;
  /** T3 still tracks background work (a subagent, a command) for the run's thread: the run is waiting on it, not stuck. */
  pendingBackground: boolean;
};

type Turn = {
  id?: unknown;
  runAttemptId?: unknown;
  status?: unknown;
  completedAt?: unknown;
  model?: unknown;
  tokenUsage?: unknown;
  turnTokenUsage?: unknown;
};

/** The parts of T3's thread projection this reads. */
export type LiveProjection = {
  thread?: { id?: unknown } | null;
  threadId?: unknown;
  runs?:
    | {
        id?: unknown;
        userMessageId?: unknown;
        providerThreadId?: unknown;
        modelSelection?: { model?: unknown } | null;
      }[]
    | null;
  attempts?: { id?: unknown; runId?: unknown }[] | null;
  providerThreads?: { id?: unknown; pendingBackgroundTasks?: unknown }[] | null;
  providerTurns?: Turn[] | null;
  messages?: { id?: unknown; scheduledTaskId?: unknown }[] | null;
};

const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);
const has = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown) => (typeof value === "string" && value ? value.slice(0, 200) : null);
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,99}$/;
const model = (value: unknown) => (typeof value === "string" && MODEL.test(value) ? value : null);

/** The run's state in a projection, or null when the projection doesn't hold that run. */
export function liveRunFromProjection(
  projection: LiveProjection | null | undefined,
  runId: string | null,
): LiveRun | null {
  if (!projection || !runId) return null;
  const threadId = text(projection.thread?.id) ?? text(projection.threadId);
  const run = (projection.runs ?? []).find((entry) => entry?.id === runId);
  if (!threadId || !run) return null;
  // (#423) A routine that goes on in another run after its AI plan stopped is still the routine.
  const origin = originRun(projection.runs ?? [], run);
  const message = (projection.messages ?? []).find((entry) => entry?.id === origin.userMessageId);
  const task = text(message ? message.scheduledTaskId : scheduledIn(origin.userMessageId));
  const attempts = new Set((projection.attempts ?? []).filter((attempt) => attempt?.runId === runId).map((a) => a.id));
  const runModel = model(run.modelSelection?.model) ?? "unknown";
  const turns: LiveTurn[] = [];
  let reported: boolean | null = null;
  let mark = 0;
  for (const turn of projection.providerTurns ?? []) {
    if (!turn || typeof turn !== "object" || !attempts.has(turn.runAttemptId)) continue;
    if (typeof turn.completedAt === "string" && turn.completedAt) {
      const done = (turn.turnTokenUsage ?? {}) as { inputTokens?: unknown; outputTokens?: unknown };
      mark += count(done.inputTokens) + count(done.outputTokens);
      continue;
    }
    if (turn.status !== "running") continue;
    const usage = turn.tokenUsage;
    if (!usage || typeof usage !== "object") {
      reported ??= false;
      continue;
    }
    reported = true;
    const u = usage as Record<string, unknown>;
    const output = count(u.outputTokens);
    // T3's input figure counts cache reads too (as in `turnTokenUsage`); without it, what was used minus what was written.
    const input = has(u.inputTokens) ? count(u.inputTokens) : Math.max(0, count(u.usedTokens) - output);
    const cached = Math.min(count(u.cachedInputTokens), input);
    mark += count(u.usedTokens) || input + output;
    const id = text(turn.id);
    if (!id) continue;
    turns.push({
      key: `${threadId}:${id}`,
      model: model(turn.model) ?? runModel,
      tokens: { input: input - cached, cached, cacheWrite: 0, output },
    });
  }
  const providerThread = (projection.providerThreads ?? []).find((entry) => entry?.id === run.providerThreadId);
  const background = providerThread?.pendingBackgroundTasks;
  return { task, turns, reported, mark, pendingBackground: Array.isArray(background) && background.length > 0 };
}

/** Wraps a read so the same key asked again within `ttlMs` shares one answer: a refresh and a live look at one thread cost one call. */
export function recently<T>(read: (key: string) => Promise<T>, ttlMs: number, now: () => number = Date.now) {
  const cache = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string): Promise<T> => {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const value = read(key);
    cache.set(key, { at: now(), value });
    value.catch(() => cache.delete(key));
    if (cache.size > 50) cache.delete(cache.keys().next().value!);
    return value;
  };
}
