// Finishes the deletion of a room or private chat when T3 refused to delete its conversation (left-threads.mts).
//
// - On its own, Kinbot only finishes a deletion the person asked for just now (`FINISH_MS` from when it was asked, over a restart too).
//   After that, and for what older versions wrote down, only the "Stop and delete" button does, for exactly what it named.
// - Nothing of the owner's may be lost. T3 deletes with a conversation the side conversations and the helpers under it, at any depth, so
//   all of them are read before anything is stopped and again right before the deletion. Whatever isn't plainly Kinbot's own
//   (`ownersOwn`), or can't be read, is left alone and never looked at again.
// - The conversations a room, a private chat or a bot has are never touched. When those can't be told, nothing is done.
// - Each conversation is on one machine, and is deleted only when that machine said so.
// What is on record stays so after the deletion: what one of them started may still answer for it (`late-work.mts`).
import { createHash } from "node:crypto";
import type { HealthCheck } from "../shared/health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { isLive, type LateProjection, type LateThread } from "./late-work.mts";
import { leftTitle, type LeftEntry, type LeftThreads } from "./left-threads.mts";
import { tr } from "./owner-language.mts";

const EVERY_MS = 60_000;
export const LEFT_CHECK = "left-chats";

export type FoundThread = LateThread & { pinnedAt?: string | null };
type Message = { createdBy?: unknown; creationSource?: unknown; scheduledTaskId?: unknown };

/** Whether one conversation has something of the owner's: anything that isn't plainly a room's or its helper's counts. */
function ownersOwn(thread: FoundThread, entry: LeftEntry, seen: LateProjection): boolean {
  const root = thread.id === entry.threadId;
  if (thread.pinnedAt || !seen || !Array.isArray(seen.messages)) return true;
  // Only a person opens a side conversation or a copy.
  if (!root && (thread.lineage?.sideChat || thread.lineage?.relationshipToParent !== "subagent")) return true;
  const messages = seen.messages as readonly Message[];
  if (root) {
    const named = entry.name === undefined ? (thread.title ?? "").startsWith("#") : thread.title === entry.name;
    if (!named || !messages.some((one) => one?.creationSource === "server")) return true;
  }
  // What a room or a routine says carries who sent it. Anyone else's is the owner's, whatever its date: each machine has its own clock.
  return messages.some(
    (one) => one?.createdBy !== "agent" && one?.creationSource !== "server" && !one?.scheduledTaskId,
  );
}

export function createLeftCleanup({
  left,
  machines,
  threads,
  projection,
  rooms,
  bots,
  routines,
  moveRoutines,
  dispatch,
  pauseMs = 1_000,
  log = (line) => console.warn(line),
}: {
  left: Pick<LeftThreads, "list" | "settle" | "asked">;
  /** The machines the bots work on, for one written down without its own. */
  machines: () => Promise<readonly string[]>;
  /** Every conversation a machine has now, helpers and archived ones too. */
  threads: (machine: string) => Promise<readonly FoundThread[]>;
  /** All of a conversation (`readWhole`): what the owner wrote long ago is in it too. */
  projection: (machine: string, threadId: string) => Promise<LateProjection>;
  /** The conversations of the rooms and private chats there are. This and `bots` throw when it can't be told. */
  rooms: () => Promise<ReadonlySet<string>>;
  /** The bots' own chats, the removed bots' too. */
  bots: () => Promise<ReadonlySet<string>>;
  /** The conversations a machine's routines post in. */
  routines: (machine: string) => Promise<readonly (string | null | undefined)[]>;
  /** Moves the routines bound to these conversations out: they would go with them. Throws when one can't be. */
  moveRoutines: (threads: { threadId: string; slug: string }[], personal: boolean) => Promise<unknown>;
  dispatch: (
    machine: string,
    command: { type: "run.interrupt" | "thread.delete"; threadId: string; runId?: string },
  ) => Promise<unknown>;
  /** T3 takes a moment to end a run it was told to stop. */
  pauseMs?: number;
  log?: (line: string) => void;
}) {
  type Offer = { entry: LeftEntry; title: string | null; ids: string[] };
  /** What the button offers to delete: still running, past the time Kinbot finishes it by itself, with nothing of the owner's. */
  let offers: Offer[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let timers: ReturnType<typeof setTimeout>[] = [];
  const serial = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job);
    queue = next.catch(() => {});
    return next;
  };

  /** The conversation where it is now, with all that would be deleted with it. */
  type Found = { machine: string; root: FoundThread; family: FoundThread[] };
  async function find(entry: LeftEntry): Promise<Found | "gone" | "unknown"> {
    const look = async (machine: string): Promise<Found | null> => {
      const all = await threads(machine);
      const root = all.find(({ id }) => id === entry.threadId);
      if (!root) return null;
      const family = [root];
      const ids = new Set([root.id]);
      for (let at = 0; at < family.length; at++)
        for (const one of all)
          if (one.lineage?.parentThreadId === family[at]!.id && !ids.has(one.id)) {
            ids.add(one.id);
            family.push(one);
          }
      return { machine, root, family };
    };
    const here = entry.machine ? await look(entry.machine) : null;
    if (here) return here;
    // Its bot may have changed machines since. It is gone only when every machine answered and none has it.
    for (const machine of await machines()) {
      const found = machine === entry.machine ? null : await look(machine);
      if (found) return found;
    }
    return entry.machine ? "gone" : "unknown";
  }

  /** `mine`: all of it is Kinbot's to delete. `held`: a room still has it. `owners`: something in it may be the owner's. */
  async function judge(entry: LeftEntry, { machine, root, family }: Found): Promise<"mine" | "held" | "owners"> {
    const [inRooms, ofBots] = await Promise.all([rooms(), bots()]);
    if (inRooms.has(root.id)) return "held";
    if (family.some(({ id }) => inRooms.has(id) || ofBots.has(id))) return "owners";
    // The conversation itself last: it is where the owner would write.
    for (const thread of family.toReversed()) {
      const seen = await projection(machine, thread.id).catch(() => null);
      if (ownersOwn(thread, entry, seen)) return "owners";
    }
    return "mine";
  }

  /**
   * Stops and deletes one, if it still is Kinbot's to delete. `named`: the conversations the button named; without them it is Kinbot by
   * itself, while the person's asking is recent (`asked`). Throws when T3 or a routine is in the way, or it isn't the same any more.
   */
  async function finish(entry: LeftEntry, named?: readonly string[]): Promise<"deleted" | "kept" | "held"> {
    /** Looks again; a settled answer, or where it is. */
    const look = async (only?: readonly string[]) => {
      const found = await find(entry);
      if (found === "unknown") throw new Error("no machine has it");
      if (found === "gone") return (await left.settle(entry.threadId, "deleted"), "deleted" as const);
      if (only && found.family.some(({ id }) => !only.includes(id))) throw new Error("it started another conversation");
      const whose = await judge(entry, found);
      if (whose === "held") return "held" as const;
      if (whose === "owners") return (await left.settle(entry.threadId, "kept"), "kept" as const);
      return found;
    };
    const first = await look(named);
    if (typeof first === "string") return first;
    const ids = first.family.map(({ id }) => id);
    const going = first.family.filter((thread) => isLive(thread) && thread.activeRunId);
    for (const { id: threadId, activeRunId } of going)
      await dispatch(first.machine, { type: "run.interrupt", threadId, runId: activeRunId! }).catch((error: Error) =>
        log(`left threads: ${threadId} not stopped (${error.message})`),
      );
    if (going.length) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    await moveRoutines(
      ids.map((threadId) => ({ threadId, slug: entry.slug })),
      leftTitle(first.root.title) === null,
    );
    const bound = new Set(await routines(first.machine));
    if (ids.some((id) => bound.has(id))) throw new Error("a routine still posts in it");
    // The last thing before the deletion is to read it all again: nothing is asked of any machine in between.
    const last = await look(ids);
    if (typeof last === "string") return last;
    if (last.machine !== first.machine) throw new Error("it changed machines");
    // The computer may have slept since.
    if (!named && !left.asked(entry.threadId)) throw new Error("too long since it was asked for");
    await dispatch(last.machine, { type: "thread.delete", threadId: entry.threadId });
    await left.settle(entry.threadId, "deleted");
    return "deleted";
  }

  async function once() {
    const next: Offer[] = [];
    for (const entry of left.list().filter((one) => !one.settled))
      try {
        if (left.asked(entry.threadId)) {
          await finish(entry);
          continue;
        }
        const found = await find(entry);
        // One that does nothing any more is in nobody's way.
        if (typeof found === "string" || !found.family.some(isLive)) continue;
        const whose = await judge(entry, found);
        if (whose === "owners") await left.settle(entry.threadId, "kept");
        if (whose === "mine")
          next.push({ entry, title: leftTitle(found.root.title), ids: found.family.map(({ id }) => id) });
      } catch (error) {
        log(`left threads: ${entry.threadId} (${(error as Error).message})`);
        const known = offers.find((offer) => offer.entry.threadId === entry.threadId);
        if (known) next.push(known);
      }
    offers = next;
  }
  const pass = () => serial(once);
  /** What the button was shown for: another offer is another button. */
  const mark = () =>
    createHash("sha256")
      .update(JSON.stringify(offers.map(({ title, ids }) => [title, ids])))
      .digest("hex")
      .slice(0, 16);

  return {
    pass,
    /** "Stop and delete": exactly what the button named. `changed`: that isn't what there is any more, and nothing was done. */
    clear: (shown: unknown): Promise<"deleted" | "kept" | "failed" | "changed"> =>
      serial(async () => {
        if (!offers.length || shown !== mark()) return "changed";
        // Before the first is touched: one that started another conversation since isn't what the button named.
        for (const { entry, ids } of offers) {
          const found = await find(entry).catch(() => null);
          if (!found) return "failed";
          if (typeof found === "string" || found.family.every(({ id }) => ids.includes(id))) continue;
          await once();
          return "changed";
        }
        const outcomes: string[] = [];
        for (const { entry, ids } of offers)
          outcomes.push(
            await finish(entry, ids).catch((error: Error) => {
              log(`left threads: ${entry.threadId} (${error.message})`);
              return "failed";
            }),
          );
        offers = offers.filter((_offer, at) => outcomes[at] === "failed");
        return outcomes.includes("failed") ? "failed" : outcomes.some((one) => one !== "deleted") ? "kept" : "deleted";
      }),
    checks(): HealthCheck[] {
      if (!offers.length) return [];
      const names = offers
        .map(({ title, ids }) => {
          const helpers = ids.length - 1;
          const name = title ? `“${title}”` : tr("hd.leftPrivate");
          return helpers ? tr("hd.leftWith", { name, count: helpers }) : name;
        })
        .join(", ");
      return [
        {
          id: LEFT_CHECK,
          group: "kinbot",
          title: tr("hd.leftTitle"),
          state: "warn",
          message: tr("hd.leftText", { names }),
          action: {
            id: "clear-left",
            label: tr("hd.leftClear"),
            param: mark(),
            confirm: tr("hd.leftConfirm", { names, product: PRODUCT_NAME }),
          },
          needsYou: true,
        },
      ];
    },
    /** A room was just deleted, with a conversation T3 refused. */
    soon: () => void timers.push(unref(setTimeout(() => void pass(), 5_000))),
    start() {
      void pass();
      timers.push(unref(setInterval(() => void pass(), EVERY_MS)));
    },
    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers = [];
    },
  };
}
const unref = (timer: ReturnType<typeof setTimeout>) => (timer.unref?.(), timer);
