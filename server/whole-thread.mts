// A whole conversation from T3, for what is decided by all that was said in it: whose it is, what it read, whether it may be deleted.
//
// `orchestration.getThreadProjection` gives a window: the newest 75 or so items (or 1 MB of them), the messages and the runs those are
// of, and the runs still going and the newest one with all their messages. Older runs and messages are left out, the one that began the
// conversation too, and nothing says so. `orchestration.subscribeThread` opens with all of it. Read in T3's server bundle and tried on
// it, nightly 0.1.17 of 2026-12-17: a conversation of 6,000 items takes 0.6 s and 16 MB whole, and 20 ms as a window.
type Item = { id?: unknown; type?: unknown; messageId?: unknown; ordinal?: unknown };
type Run = { id?: unknown; ordinal?: unknown; userMessageId?: unknown; requestedAt?: unknown };
type Message = {
  id?: unknown;
  role?: unknown;
  runId?: unknown;
  scheduledTaskId?: unknown;
  createdBy?: unknown;
  creationSource?: unknown;
};
type Seen = {
  thread?: unknown;
  runs?: readonly Run[] | null;
  messages?: readonly Message[] | null;
  turnItems?: readonly Item[] | null;
} | null;
type Stream = { done: Promise<unknown>; cancel: () => void };
type Client = {
  stream: (tag: string, payload: object, onItem: (frame: any) => void) => Stream | Promise<Stream>;
};
type Read<T> = (threadId: string) => Promise<T>;

/** All of a conversation. Throws when T3 doesn't give all of it. */
export async function wholeThread(client: Client, threadId: string, timeoutMs = 20_000): Promise<any> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stream: Stream | undefined;
  let over = false;
  const letGo = () => {
    try {
      stream?.cancel();
    } catch {
      // The connection is gone, and what it was reading with it.
    }
  };
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("T3 didn't give the conversation in time")), timeoutMs);
      const opened = client.stream(
        "orchestration.subscribeThread",
        { threadId, acceptBoundedSnapshot: false },
        (frame) => {
          if (frame?.kind !== "snapshot") return;
          const { projection } = frame;
          const all = [projection?.runs, projection?.messages, projection?.turnItems].every(Array.isArray);
          if (!all || frame.hasMoreHistory === true) return reject(new Error("T3 didn't give the whole conversation"));
          resolve(projection);
        },
      );
      Promise.resolve(opened)
        .then((open) => {
          stream = open;
          if (over) letGo();
          return open.done;
        })
        .then(() => reject(new Error("T3 ended before the conversation came")), reject);
    });
  } finally {
    clearTimeout(timer);
    over = true;
    letGo();
  }
}

/**
 * Whether a window holds the conversation from its first message on, so nothing is missing: a window has no gap after its oldest message.
 * One T3 brought from its first version (`historyOrigin`) has messages from before its first run.
 */
export function fromTheStart(seen: Seen): boolean {
  if ((seen?.thread as { historyOrigin?: unknown } | null | undefined)?.historyOrigin) return false;
  const first = seen?.runs?.find((run) => run.ordinal === 1)?.userMessageId;
  return first !== undefined && first !== null && opens(seen, first);
}
/** Whether a window still has the message with this id among its items: then it has all that came after it. */
export const opens = (seen: Seen, messageId: unknown) =>
  (seen?.turnItems ?? []).some((item) => item.messageId === messageId);

/** At most `most` of these reads at a time: the first look at a bot's long conversations asks for them all at once. */
export function fewAtATime<T>(read: Read<T>, most = 3): Read<T> {
  const waiting: (() => void)[] = [];
  let going = 0;
  return async (threadId) => {
    if (going >= most) await new Promise<void>((resolve) => waiting.push(resolve));
    else going++;
    try {
      return await read(threadId);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else going--;
    }
  };
}

/** Reads a conversation whole: in T3's window when that has it all, else all of it. */
export const readWhole =
  <T extends Seen>(window: Read<T>, whole: Read<T>): Read<T> =>
  async (threadId) => {
    const seen = await window(threadId);
    return !seen || fromTheStart(seen) ? seen : whole(threadId);
  };

/** The runs of a conversation and who sent its messages: the bot's own are left out. */
export type Written = { runs: Run[]; messages: Message[] };
/** What T3 adds to a window from before the rest of it: a request that waits, a stop. */
const FROM_FURTHER: ReadonlySet<unknown> = new Set(["approval_request", "user_input_request", "run_interrupt_request"]);
const newestOf = (seen: Seen) =>
  (seen?.turnItems ?? [])
    .filter((item) => !FROM_FURTHER.has(item.type))
    .reduce<Item | null>((last, item) => (last && Number(last.ordinal) >= Number(item.ordinal) ? last : item), null);
/** How many conversations are kept: what a long one said costs a second to read again. */
const KEPT = 500;
/** How many are kept whole, and for how long after they were last asked for: only ones that took longer than anybody waited. */
const KEPT_WHOLE = 2;
const WHOLE_MS = 5 * 60_000;
/** The parts of a conversation in their order, each with what a newer window says of it. */
const joined = <P extends { id?: unknown; ordinal?: unknown }>(
  old: readonly P[] | null | undefined,
  seen: readonly P[] | null | undefined,
) =>
  [...new Map([...(old ?? []), ...(seen ?? [])].map((part) => [part.id, part])).values()].toSorted(
    (a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0),
  );

/**
 * Reads conversations whole for whoever decides by all of them. `all`: the conversation. `writtenIn`: who wrote in it, ever; that is
 * kept, and T3's window is added to it for as long as it reaches back to the newest thing read before.
 *
 * A message waits at most `waitMs` for a whole read, and one that took longer or failed isn't waited for again for `restMs`: until then
 * the conversation is one nobody can tell about, at once. Whoever starts a session waits 5 s for all of it (`people-lock.mts`). The read itself goes on, so a conversation that takes long is known the next
 * time: what it gave is kept for a while, and T3's window added to it. With `alone`, nobody but the owner ever had an account here: nothing is decided by it, and T3 is asked for its window only.
 */
export function createWholeThreads<T extends Seen>({
  window,
  whole,
  alone = () => false,
  most = 3,
  waitMs = 3_000,
  restMs = 30_000,
  now = Date.now,
}: {
  window: Read<T>;
  whole: Read<T>;
  alone?: () => boolean;
  most?: number;
  waitMs?: number;
  restMs?: number;
  now?: () => number;
}): { all: Read<T>; writtenIn: Read<Written | null> } {
  type Known = { runs: Map<unknown, Run>; messages: Map<unknown, Message>; newest: Item };
  const kept = new Map<string, Known>();
  const resting = new Map<string, number>();
  /** The reads that didn't start yet: what they give is no older than the question of whoever joins. */
  const waiting = new Map<string, Promise<T>>();
  /** What came after nobody waited for it any more. */
  const late = new Map<string, { seen: NonNullable<T>; timer: ReturnType<typeof setTimeout> }>();
  const drop = (threadId: string) => {
    clearTimeout(late.get(threadId)?.timer);
    late.delete(threadId);
  };
  const keepWhole = (threadId: string, seen: T) => {
    drop(threadId);
    if (!seen) return;
    const timer = setTimeout(() => late.delete(threadId), WHOLE_MS);
    timer.unref?.();
    late.set(threadId, { seen, timer });
    if (late.size > KEPT_WHOLE) drop(late.keys().next().value!);
  };
  /** All of a conversation kept whole, up to T3's window: one that reaches back to the newest thing it had, as in `writtenIn`. */
  const goneOn = (threadId: string, seen: NonNullable<T>): T | null => {
    const had = late.get(threadId)?.seen;
    const newest = had && newestOf(had);
    if (!newest || !seen.turnItems?.some(({ id, ordinal }) => id === newest.id && ordinal === newest.ordinal))
      return null;
    const all = {
      ...seen,
      runs: joined(had.runs, seen.runs),
      messages: joined(had.messages, seen.messages),
      turnItems: joined(had.turnItems, seen.turnItems),
    };
    keepWhole(threadId, all);
    return all;
  };

  const add = (threadId: string, seen: T): Written => {
    const { runs, messages } = kept.get(threadId) ?? { runs: new Map(), messages: new Map() };
    for (const { id, ordinal, userMessageId, requestedAt } of seen?.runs ?? [])
      runs.set(id, { id, ordinal, userMessageId, requestedAt });
    for (const { id, role, runId, scheduledTaskId, createdBy, creationSource } of seen?.messages ?? [])
      if (role !== "assistant") messages.set(id, { id, runId, scheduledTaskId, createdBy, creationSource });
    const newest = newestOf(seen);
    kept.delete(threadId);
    if (typeof newest?.id === "string")
      kept.set(threadId, { runs, messages, newest: { id: newest.id, ordinal: newest.ordinal } });
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
    return { runs: [...runs.values()], messages: [...messages.values()] };
  };

  const few = fewAtATime((threadId) => {
    waiting.delete(threadId);
    return whole(threadId);
  }, most);
  const begin = (threadId: string) => {
    // Begun only after it is in `waiting`, which its beginning takes it out of.
    const read = Promise.resolve()
      .then(() => few(threadId))
      .then(
        (seen) => {
          add(threadId, seen);
          if (resting.delete(threadId)) keepWhole(threadId, seen);
          return seen;
        },
        (error: unknown) => {
          resting.set(threadId, now() + restMs);
          throw error;
        },
      );
    waiting.set(threadId, read);
    return read;
  };
  async function readAll(threadId: string): Promise<T> {
    if (now() < (resting.get(threadId) ?? 0)) throw new Error("T3 didn't give the conversation a moment ago");
    resting.delete(threadId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        resting.set(threadId, now() + restMs);
        reject(new Error("T3 takes long to give the conversation"));
      }, waitMs);
    });
    try {
      return await Promise.race([waiting.get(threadId) ?? begin(threadId), tooLong]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async all(threadId) {
      const seen = await window(threadId);
      if (!seen || alone() || fromTheStart(seen)) return seen;
      return goneOn(threadId, seen) ?? readAll(threadId);
    },
    async writtenIn(threadId) {
      const seen = await window(threadId);
      if (!seen) return null;
      if (alone()) return { runs: [...(seen.runs ?? [])], messages: [...(seen.messages ?? [])] };
      const newest = kept.get(threadId)?.newest;
      // In the same place: T3 may move one to the end, past what came since.
      const goesOn =
        newest && seen.turnItems?.some(({ id, ordinal }) => id === newest.id && ordinal === newest.ordinal);
      if (goesOn || fromTheStart(seen)) return add(threadId, seen);
      const all = await readAll(threadId);
      return all ? add(threadId, all) : null;
    },
  };
}
