// An answer its AI plan stopped goes on in another run (#423), and whose it is, and what waits for it (a room's turn, a chat app, a
// routine's history, a limit), goes by the run it began with. T3's window drops an old run as soon as none of its items fits
// (scripts/t3-rules.mts), which a long second half does to the first. So when a window has a run that goes on from one it lacks, the
// whole conversation is read once, and the runs it began with are put back in this window and the next ones: they ended, and stay as
// they are.
import { goesOnFrom } from "../shared/reserve.mts";
import { wholeThread } from "./whole-thread.mts";

type Run = { id?: unknown; userMessageId?: unknown };
type Seen = { runs?: Run[] | null; messages?: { id?: unknown }[] | null } | null;
type Older = { runs: Run[]; messages: { id?: unknown }[] };
type Client = {
  call: (tag: string, payload?: any, options?: any) => Promise<any>;
  stream: Parameters<typeof wholeThread>[0]["stream"];
};
const KEPT = 200;
/** A window is answered this late at most: without the runs it lacks, and the next one has them. */
const WAIT_MS = 5_000;

const lacking = (runs: readonly Run[]) => {
  const ids = new Set(runs.map((run) => run.id));
  return runs.some((run) => {
    const before = goesOnFrom(run);
    return before !== null && !ids.has(before);
  });
};

/** What isn't there any more, before what is. */
const add = <T extends { id?: unknown }>(old: readonly T[], now: readonly T[]) => {
  const there = new Set(now.map((one) => one.id));
  return [...old.filter((one) => !there.has(one.id)), ...now];
};

/** The same client, whose windows have the runs their answers went on from. */
export function withOrigins<C extends Client>(client: C, waitMs = WAIT_MS): C {
  const kept = new Map<string, Older>();
  const reading = new Map<string, Promise<void>>();
  const call = client.call.bind(client);

  const read = (threadId: string) => {
    let going = reading.get(threadId);
    if (!going) {
      going = wholeThread(client, threadId)
        .then((all: { runs: Run[]; messages: { id?: unknown }[] }) => {
          const wanted = new Set(all.runs.map(goesOnFrom));
          const runs = all.runs.filter((run) => typeof run.id === "string" && wanted.has(run.id));
          const asked = new Set(runs.map((run) => run.userMessageId));
          kept.delete(threadId);
          kept.set(threadId, { runs, messages: all.messages.filter((message) => asked.has(message.id)) });
          if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
        })
        .finally(() => reading.delete(threadId));
      reading.set(threadId, going);
    }
    return going;
  };
  const putBack = (seen: NonNullable<Seen>, threadId: string): NonNullable<Seen> => {
    const older = kept.get(threadId);
    if (!older) return seen;
    return {
      ...seen,
      runs: add(older.runs, seen.runs ?? []),
      ...(seen.messages ? { messages: add(older.messages, seen.messages) } : {}),
    };
  };

  client.call = async (tag: string, payload?: any, options?: any) => {
    const seen = await call(tag, payload, options);
    if (tag !== "orchestration.getThreadProjection" || !Array.isArray(seen?.runs) || !lacking(seen.runs)) return seen;
    const { threadId } = payload as { threadId: string };
    const known = putBack(seen, threadId);
    if (!lacking(known.runs!)) return known;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      read(threadId).catch(() => {}),
      new Promise((resolve) => (timer = setTimeout(resolve, waitMs))),
    ]);
    clearTimeout(timer);
    return putBack(seen, threadId);
  };
  return client;
}
