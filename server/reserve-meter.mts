// What an account paid by use is spending while a bot answers on it (#423). T3 keeps on a running turn only its LAST step
// (`providerTurns[].tokenUsage`: Claude's last message, Codex's `last`, OpenCode's and Pi's last step; read in its server bundle, nightly
// 0.1.17 of 2026-12-17), and the whole turn's use (`turnTokenUsage`) when it ends. An answer of sixty steps would look like one. So the
// gateway follows the conversations answering on such an account (`orchestration.subscribeThread`), adds up each step as it is
// reported, and keeps the sum on disk: a restart in the middle doesn't forget what was spent.
//
// A step is told from the same one reported again by what it read (`inputTokens`): another step reads the conversation again, longer.
// What was missed while nobody listened is made up from the turn's items at the highest step seen: never less than it was.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Tokens } from "../shared/spend.mts";
import { readJson } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";

type Reading = { inputTokens?: unknown; cachedInputTokens?: unknown; outputTokens?: unknown; usedTokens?: unknown };
type FinalUse = Reading & {
  usageStatus?: unknown;
  cacheCreationTokens?: unknown;
  /** What Claude's helpers inside the turn used: T3 says it only here, when the turn ends. */
  otherUsage?: { inputTokens?: unknown; outputTokens?: unknown } | null;
};
type Turn = {
  id?: unknown;
  status?: unknown;
  completedAt?: unknown;
  model?: unknown;
  tokenUsage?: Reading | null;
  turnTokenUsage?: FinalUse | null;
};
type Item = { id?: unknown; type?: unknown; status?: unknown; providerTurnId?: unknown };
export type ThreadFrame = {
  kind?: string;
  projection?: { providerTurns?: Turn[] | null; turnItems?: Item[] | null } | null;
  event?: { type?: string; payload?: unknown } | null;
};

/** One turn on an account paid by use. `key` is the usage ledger's, so the two are never added to each other. */
export type Metered = {
  key: string;
  day: string;
  instance: string;
  model: string;
  tokens: Tokens;
  /** The last step alone: what the next one costs, at least. */
  last: Tokens;
  steps: number;
  running: boolean;
  /** T3 said all the turn used, by kind: before that, what was read anew may have been written to the cache. */
  exact?: boolean;
};
type Entry = Metered & { read: number };
export type Followed = { instanceId: string; model: string };

const NO_TOKENS: Tokens = { input: 0, cached: 0, cacheWrite: 0, output: 0 };
/** Items a model makes one step (or part of one) each. */
const STEPS = new Set([
  "assistant_message",
  "dynamic_tool",
  "mcp_tool_call",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "subagent",
]);
/** A turn that did this much and reported nothing: its provider doesn't say what it uses, whatever it is supposed to do. */
const BLIND_ITEMS = 3;
const KEPT = 2_000;
const RETRY_MS = 2_000;
const SAVE_MS = 500;

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const add = (a: Tokens, b: Tokens, times = 1): Tokens => ({
  input: a.input + b.input * times,
  cached: a.cached + b.cached * times,
  cacheWrite: a.cacheWrite + b.cacheWrite * times,
  output: a.output + b.output * times,
});

function stepOf(reading: Reading): Tokens | null {
  const output = count(reading.outputTokens);
  const read = count(reading.inputTokens) || Math.max(0, count(reading.usedTokens) - output);
  if (!read && !output) return null;
  const cached = Math.min(count(reading.cachedInputTokens), read);
  return { input: read - cached, cached, cacheWrite: 0, output };
}

export function createReserveMeter({
  file,
  stream,
  onUse = () => {},
  day,
  log = () => {},
  retryMs = RETRY_MS,
}: {
  file: string;
  /** T3's `orchestration.subscribeThread`. */
  stream: (
    threadId: string,
    onFrame: (frame: ThreadFrame) => void,
  ) => Promise<{ done: Promise<unknown>; cancel: () => void }>;
  /** Something was used: the limit is looked at again. */
  onUse?: () => void;
  /** Today, as the usage ledger writes it. */
  day: () => string;
  log?: (line: string) => void;
  retryMs?: number;
}) {
  const turns = new Map<string, Entry>();
  const items = new Map<string, Set<string>>();
  const open = new Map<string, { on: Followed; over: boolean; handle?: { cancel: () => void } }>();
  let saving: Promise<void> | null = null;
  let saveAgain = false;

  const loaded = readJson(file, log).then((saved) => {
    for (const entry of Array.isArray((saved as { turns?: unknown } | null)?.turns)
      ? (saved as { turns: Entry[] }).turns
      : [])
      if (entry && typeof entry.key === "string" && entry.tokens && entry.last && !turns.has(entry.key))
        turns.set(entry.key, { ...entry, running: false }); // running again when T3 says so: it may have ended meanwhile
  });

  function save() {
    if (saving) return void (saveAgain = true);
    saving = (async () => {
      await new Promise((resolve) => setTimeout(resolve, SAVE_MS).unref?.());
      const month = day().slice(0, 7);
      const kept = [...turns.values()].filter((entry) => entry.running || entry.day.startsWith(month)).slice(-KEPT);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await replaceFile(file, `${JSON.stringify({ turns: kept })}\n`, 0o600);
    })()
      .catch((error: Error) => log(`reserve: what an account spends couldn't be written down: ${error.message}`))
      .finally(() => {
        saving = null;
        if (saveAgain) {
          saveAgain = false;
          save();
        }
      });
  }

  /** `caughtUp`: the first look after nobody listened, when steps may have passed unseen. */
  function notice(threadId: string, on: Followed, turn: Turn, caughtUp: boolean) {
    if (typeof turn.id !== "string") return;
    const key = `${threadId}:${turn.id}`;
    const known = turns.get(key);
    const ended = typeof turn.completedAt === "string" && !!turn.completedAt;
    if (ended) items.delete(key);
    // A turn that ended before this conversation was followed is the ledger's alone.
    if (!known && ended) return;
    const entry: Entry = known ?? {
      key,
      day: day(),
      instance: on.instanceId,
      model: typeof turn.model === "string" && turn.model ? turn.model : on.model,
      tokens: NO_TOKENS,
      last: NO_TOKENS,
      steps: 0,
      running: true,
      read: -1,
    };
    const step = turn.tokenUsage ? stepOf(turn.tokenUsage) : null;
    if (step) {
      const read = step.input + step.cached;
      if (read === entry.read) {
        const more = Math.max(0, step.output - entry.last.output);
        entry.tokens = add(entry.tokens, { ...NO_TOKENS, output: more });
        entry.last = { ...entry.last, output: entry.last.output + more };
      } else {
        entry.tokens = add(entry.tokens, step);
        entry.last = step;
        entry.read = read;
        entry.steps += 1;
      }
    }
    const made = items.get(key)?.size ?? 0;
    if (caughtUp && entry.steps && made > entry.steps) {
      entry.tokens = add(entry.tokens, entry.last, made - entry.steps);
      entry.steps = made;
    }
    entry.running = !ended;
    if (ended) {
      const final = turn.turnTokenUsage;
      if (final?.usageStatus === "complete") {
        const cached = count(final.cachedInputTokens);
        const cacheWrite = count(final.cacheCreationTokens);
        entry.tokens = {
          input: Math.max(0, count(final.inputTokens) - cached - cacheWrite),
          cached,
          cacheWrite,
          output: count(final.outputTokens),
        };
        entry.tokens = add(entry.tokens, {
          ...NO_TOKENS,
          input: count(final.otherUsage?.inputTokens),
          output: count(final.otherUsage?.outputTokens),
        });
        entry.exact = true;
      }
    }
    turns.set(key, entry);
    save();
    if (step || ended) onUse();
  }

  function noticeItem(threadId: string, item: Item) {
    if (typeof item.id !== "string" || typeof item.providerTurnId !== "string") return;
    if (!STEPS.has(String(item.type))) return;
    const key = `${threadId}:${item.providerTurnId}`;
    let made = items.get(key);
    if (!made) items.set(key, (made = new Set()));
    made.add(item.id);
  }

  function frame(threadId: string, on: Followed, it: ThreadFrame) {
    if (it.kind === "snapshot") {
      // It opens with the whole conversation: what isn't going in it has ended, also when nobody saw the end.
      const ids = new Set((it.projection?.providerTurns ?? []).flatMap((turn) => (turn.completedAt ? [] : [turn.id])));
      for (const entry of turns.values())
        if (entry.key.startsWith(`${threadId}:`)) entry.running = ids.has(entry.key.slice(threadId.length + 1));
      for (const item of it.projection?.turnItems ?? []) noticeItem(threadId, item);
      for (const turn of it.projection?.providerTurns ?? []) notice(threadId, on, turn, true);
    } else if (it.event?.type === "provider-turn.updated")
      notice(threadId, on, (it.event.payload ?? {}) as Turn, false);
    else if (it.event?.type === "turn-item.updated") noticeItem(threadId, (it.event.payload ?? {}) as Item);
  }

  function listen(threadId: string, on: Followed) {
    const here: { on: Followed; over: boolean; handle?: { cancel: () => void } } = { on, over: false };
    open.set(threadId, here);
    void (async () => {
      await loaded.catch(() => {});
      while (!here.over) {
        try {
          const handle = await stream(threadId, (it) => !here.over && frame(threadId, on, it));
          here.handle = handle;
          if (here.over) return handle.cancel();
          await handle.done;
        } catch (error) {
          if (!here.over) log(`reserve: ${threadId}'s use isn't being read: ${(error as Error).message}`);
        }
        if (!here.over) await new Promise((resolve) => setTimeout(resolve, retryMs).unref?.());
      }
    })();
  }
  function leave(threadId: string) {
    const here = open.get(threadId);
    if (!here) return;
    open.delete(threadId);
    here.over = true;
    here.handle?.cancel();
    // A turn whose end nobody saw isn't running.
    for (const entry of turns.values()) if (entry.key.startsWith(`${threadId}:`)) entry.running = false;
    for (const key of items.keys()) if (key.startsWith(`${threadId}:`)) items.delete(key);
  }

  return {
    /** The conversations answering on an account paid by use now; the others aren't followed any more. */
    follow(now: ReadonlyMap<string, Followed>) {
      for (const [threadId, { on }] of open) if (now.get(threadId)?.instanceId !== on.instanceId) leave(threadId);
      for (const [threadId, on] of now) if (!open.has(threadId)) listen(threadId, on);
    },
    /** The turns of an account, those running and those that ended. Resolves once what was on disk is in. */
    async on(instanceId: string): Promise<Metered[]> {
      await loaded.catch(() => {});
      return [...turns.values()].filter((entry) => entry.instance === instanceId);
    },
    /** Whether the answer a conversation is giving now works on and its provider says nothing of what it uses. */
    blind: (threadId: string) =>
      [...items].some(
        ([key, made]) =>
          key.startsWith(`${threadId}:`) &&
          made.size >= BLIND_ITEMS &&
          turns.get(key)?.running === true &&
          !turns.get(key)!.steps,
      ),
    stop: () => [...open.keys()].forEach(leave),
  };
}
export type ReserveMeter = ReturnType<typeof createReserveMeter>;
