// Reads the calls that wait for a person on a thread of their own, with a deadline and a memory limit: the gateway answers every bot
// and every page on one thread, and no call a bot can write may hold it. A call that isn't read in time is refused, not shown half
// read: what can't be checked can't be approved. The caps (call-caps.mts) come first, on the gateway's thread, in one short pass.
import { Worker } from "node:worker_threads";
import { CAPS, CallRefused, checkCaps, tooBig } from "./call-caps.mts";
import { masked, type CallRead } from "./call-subject.mts";
import { readTask, type ReadAnswer, type ReadTask } from "./call-worker.mts";

/** How long a call may take to read, once its thread is up; and how long the thread may take to be. */
export const READ_MS = 2_000;
const START_MS = 15_000;
const MEMORY_MB = 256;
/** Calls of one bot waiting to be read (more than may wait for a person), for how long, and threads at once for all bots. */
const MAX_WAITING = 20;
const LINE_MS = 40_000;
const MAX_THREADS = 3;
/** Where no thread can be started (Node's permission model), only calls this small are read, on the gateway's own. */
const SMALL = 50_000;

const sizeOf = (task: ReadTask) => JSON.stringify(task).length;

export function createCallReader({
  mask = (text) => text,
  readMs = READ_MS,
  lineMs = LINE_MS,
  start = (task) =>
    new Worker(new URL("./call-worker.mts", import.meta.url), {
      workerData: { readCalls: task },
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB, maxYoungGenerationSizeMb: 32 },
    }),
}: {
  mask?: (text: string) => string;
  readMs?: number;
  lineMs?: number;
  start?: (task: ReadTask) => Worker;
} = {}) {
  /** The last reading of each bot, for the next to come after it. */
  const lines = new Map<string, { last: Promise<unknown>; waiting: number }>();
  let threads = 0;
  const free: (() => void)[] = [];

  function onThread(task: ReadTask): Promise<{ reads: CallRead[] } | { refused: string }> {
    let worker: Worker;
    try {
      worker = start(task);
    } catch {
      if (sizeOf(task) > SMALL) throw tooBig("Kinbot can't check one this size here");
      return readTask(task);
    }
    return new Promise((resolve, reject) => {
      let timer = setTimeout(() => end(() => reject(new CallRefused(SLOW))), START_MS);
      const end = (settle: () => void) => {
        clearTimeout(timer);
        worker.removeAllListeners();
        // A late failure of a thread that was cut is nobody's.
        worker.on("error", () => {});
        void worker.terminate();
        settle();
      };
      worker.on("message", (answer: ReadAnswer) => {
        if ("ready" in answer) {
          clearTimeout(timer);
          timer = setTimeout(() => end(() => reject(new CallRefused(SLOW))), readMs);
        } else if ("failed" in answer) end(() => reject(new CallRefused(ODD)));
        else end(() => resolve(answer));
      });
      // Out of memory, or gone without a word.
      worker.on("error", () => end(() => reject(new CallRefused(SLOW))));
      worker.on("exit", () => end(() => reject(new CallRefused(ODD))));
    });
  }

  async function read(task: ReadTask, until: number): Promise<CallRead[]> {
    if (threads >= MAX_THREADS) await new Promise<void>((resolve) => free.push(resolve));
    threads++;
    try {
      // The bot's call is held only so long: one that waited past it is nobody's any more.
      if (Date.now() > until) throw new CallRefused(BUSY);
      const answer = await onThread(task);
      if ("refused" in answer) throw new CallRefused(answer.refused);
      return answer.reads.map((one) => masked(one, mask));
    } finally {
      threads--;
      free.shift()?.();
    }
  }

  /** What the cards of these calls of a bot say, one bot's after another. Throws `CallRefused` with the words for the bot. */
  return async function readCalls(slug: string, task: ReadTask): Promise<CallRead[]> {
    for (const { input } of task) checkCaps(input);
    const line = lines.get(slug) ?? { last: Promise.resolve(), waiting: 0 };
    if (line.waiting >= MAX_WAITING) throw new CallRefused(BUSY);
    line.waiting++;
    const until = Date.now() + lineMs;
    const mine = line.last.then(() => read(task, until));
    line.last = mine.catch(() => {});
    lines.set(slug, line);
    try {
      return await mine;
    } finally {
      if (--line.waiting === 0) lines.delete(slug);
    }
  };
}
export type CallReader = ReturnType<typeof createCallReader>;

const SLOW = `This call takes too long to check, so a person can't be asked about it. Nothing ran. Make it smaller and simpler (it may have at most ${CAPS.values} values), or split it into several calls.`;
const ODD = "Kinbot couldn't read this call to ask a person about it. Nothing ran. Write it again more simply.";
const BUSY = "Other calls of yours are still being checked. Nothing ran. Wait for them, then make this one again.";
