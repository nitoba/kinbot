// An answer its AI plan stopped goes on in another run (#423), and whose it is, and what waits for it (a room's turn, a chat app, a
// routine's history, a limit), goes by the run it began with. T3's window drops an old run as soon as none of its items fits
// (scripts/t3-rules.mts), which a long second half does to the first. So when a window has a run that goes on from one it lacks, the
// whole conversation is read once, and the runs it began with are put back in this window and the next ones: they ended, and stay as
// they are.
import { goesOnFrom } from "../shared/reserve.mts";
import { wholeThread } from "./whole-thread.mts";

type Run = { id?: unknown; userMessageId?: unknown };
type Seen = { runs?: Run[] | null; messages?: { id?: unknown }[] | null } | null;
type Older = {
  runs: Map<unknown, Run>;
  messages: { id?: unknown }[];
  /** The runs an answer says it goes on from that aren't in the conversation either. */
  gone: Set<string>;
};
type Client = {
  call: (tag: string, payload?: any, options?: any) => Promise<any>;
  stream: Parameters<typeof wholeThread>[0]["stream"];
};
const KEPT = 200;
/** A window is answered this late at most: without the runs it lacks, and the next one has them. */
const WAIT_MS = 5_000;
/** A conversation that couldn't be read, or took longer, isn't asked for or waited for again for this long. */
const REST_MS = 30_000;

/** The runs these answers went on from that aren't among them. */
const lacking = (runs: readonly Run[]) => {
  const ids = new Set(runs.map((run) => run.id));
  return runs.map(goesOnFrom).filter((before) => before !== null && !ids.has(before)) as string[];
};

/** What isn't there any more, before what is. */
const add = <T extends { id?: unknown }>(old: readonly T[], now: readonly T[]) => {
  const there = new Set(now.map((one) => one.id));
  return [...old.filter((one) => !there.has(one.id)), ...now];
};

/** The same client, whose windows have the runs their answers went on from. */
export function withOrigins<C extends Client>(
  client: C,
  { waitMs = WAIT_MS, restMs = REST_MS, now = Date.now } = {},
): C {
  const kept = new Map<string, Older>();
  const resting = new Map<string, number>();
  const reading = new Map<string, Promise<void>>();
  const call = client.call.bind(client);

  const rest = (threadId: string) => {
    resting.delete(threadId);
    resting.set(threadId, now() + restMs);
    if (resting.size > KEPT) resting.delete(resting.keys().next().value!);
  };
  const read = (threadId: string) => {
    let going = reading.get(threadId);
    if (!going) {
      going = wholeThread(client, threadId)
        .then((all: { runs: Run[]; messages: { id?: unknown }[] }) => {
          const wanted = new Set(all.runs.map(goesOnFrom));
          const runs = all.runs.filter((run) => typeof run.id === "string" && wanted.has(run.id));
          const asked = new Set(runs.map((run) => run.userMessageId));
          kept.delete(threadId);
          kept.set(threadId, {
            runs: new Map(runs.map((run) => [run.id, run])),
            messages: all.messages.filter((message) => asked.has(message.id)),
            gone: new Set(lacking(all.runs)),
          });
          if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
          resting.delete(threadId);
        })
        .catch(() => rest(threadId))
        .finally(() => reading.delete(threadId));
      reading.set(threadId, going);
    }
    return going;
  };
  /**
   * Only what this window's answers went on from: an older one that went on and ended, put back without what it went on in, would look
   * like one that failed.
   */
  const putBack = (seen: NonNullable<Seen>, threadId: string): NonNullable<Seen> => {
    const older = kept.get(threadId);
    if (!older) return seen;
    const back = new Set<Run>();
    for (let next = lacking(seen.runs ?? []); next.length;) {
      const found = next.flatMap((id) => older.runs.get(id) ?? []).filter((run) => !back.has(run));
      for (const run of found) back.add(run);
      next = lacking(found);
    }
    const runs = [...older.runs.values()].filter((run) => back.has(run));
    const asked = new Set(runs.map((run) => run.userMessageId));
    return {
      ...seen,
      runs: add(runs, seen.runs ?? []),
      ...(seen.messages
        ? {
            messages: add(
              older.messages.filter((message) => asked.has(message.id)),
              seen.messages,
            ),
          }
        : {}),
    };
  };
  const complete = (seen: NonNullable<Seen>, threadId: string) =>
    lacking(seen.runs ?? []).every((id) => kept.get(threadId)?.gone.has(id));

  client.call = async (tag: string, payload?: any, options?: any) => {
    const seen = await call(tag, payload, options);
    if (tag !== "orchestration.getThreadProjection" || !Array.isArray(seen?.runs) || !lacking(seen.runs).length)
      return seen;
    const { threadId } = payload as { threadId: string };
    const known = putBack(seen, threadId);
    if (complete(known, threadId) || now() < (resting.get(threadId) ?? 0)) return known;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One that takes longer goes on being read, and the next look has it.
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        rest(threadId);
        resolve();
      }, waitMs);
    });
    await Promise.race([read(threadId), late]);
    clearTimeout(timer);
    return putBack(seen, threadId);
  };
  return client;
}
