// Finishes what a deleted room or private chat left in T3 (left-threads.mts): stops what such a conversation, or a helper it started,
// still runs, and deletes it. Tried when T3 refused, at the start and every minute. One that still won't go is a row of the Health page
// and of Needs you, with "Stop and delete". What is on record stays so after the deletion: a helper of one may still answer for it.
import type { HealthCheck } from "../shared/health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { chainOf, isLive, type LateThread } from "./late-work.mts";
import { leftTitle, type LeftThreads } from "./left-threads.mts";
import { tr } from "./owner-language.mts";

const EVERY_MS = 60_000;
export const LEFT_CHECK = "left-chats";

export function createLeftCleanup({
  left,
  threads,
  held,
  moveRoutines,
  dispatch,
  pauseMs = 1_000,
  log = (line) => console.warn(line),
}: {
  left: Pick<LeftThreads, "list" | "gone">;
  /** Every thread T3 has now. */
  threads: () => Promise<readonly LateThread[]>;
  /** The threads of the rooms and private chats there are: never touched. Throws when that can't be told. */
  held: () => Promise<ReadonlySet<string>>;
  /** Moves the routines bound to a thread to conversations of their own: they would go with it. Throws when one can't be. */
  moveRoutines: (thread: { threadId: string; slug: string }) => Promise<unknown>;
  dispatch: (command: {
    type: "run.interrupt" | "thread.delete";
    threadId: string;
    runId?: string;
  }) => Promise<unknown>;
  /** T3 takes a moment to end a run it was told to stop. */
  pauseMs?: number;
  log?: (line: string) => void;
}) {
  /** What still runs after the last pass, by thread; its name, null for a private chat's. */
  let stuck = new Map<string, string | null>();
  /** How many T3 still has, running or not. */
  let undeleted = 0;
  let running: Promise<void> | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];

  function refused(what: string, error: unknown) {
    log(`left threads: ${what} (${(error as Error).message})`);
  }

  async function once() {
    const listed = left.list();
    if (!listed.length) return;
    const kept = await held();
    const ours = listed.filter(({ threadId }) => !kept.has(threadId));
    if (!ours.length) return void ((stuck = new Map()), (undeleted = 0));
    const ids = new Set(ours.map(({ threadId }) => threadId));
    const look = async () => {
      const all = await threads();
      const byId = new Map(all.map((thread) => [thread.id, thread]));
      return { byId, going: all.filter((one) => isLive(one) && chainOf(one, byId).some((id) => ids.has(id))) };
    };
    const before = await look();
    for (const { id: threadId, activeRunId: runId } of before.going)
      if (runId)
        await dispatch({ type: "run.interrupt", threadId, runId }).catch((error) =>
          refused(`${threadId} not stopped`, error),
        );
    if (before.going.length) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const done = new Set<string>();
    for (const { threadId, slug, gone } of ours) {
      if (gone && !before.byId.has(threadId)) continue;
      try {
        await moveRoutines({ threadId, slug });
        await dispatch({ type: "thread.delete", threadId });
        done.add(threadId);
        await left.gone(threadId);
      } catch (error) {
        refused(`${threadId} not deleted`, error);
      }
    }
    const { byId, going } = await look();
    let remaining = 0;
    for (const { threadId } of ours)
      if (!byId.has(threadId))
        await left.gone(threadId); // T3 refused because it has none
      else if (!done.has(threadId)) remaining += 1;
    // One that does nothing any more is in nobody's way: it is only tried again.
    stuck = new Map();
    for (const thread of going) {
      const from = chainOf(thread, byId).find((id) => ids.has(id))!;
      if (thread.id !== from || !done.has(from)) stuck.set(from, leftTitle((byId.get(from) ?? thread).title));
    }
    undeleted = remaining;
  }
  /** One pass; a call while one runs waits for it. Never throws: with T3 away, what was known stays. */
  function pass(): Promise<void> {
    return (running ??= once()
      .catch((error: Error) => log(`left threads: couldn't look (${error.message})`))
      .finally(() => (running = null)));
  }

  return {
    pass,
    /** "Stop and delete": whether nothing is left. */
    async clear(): Promise<boolean> {
      await running;
      await pass();
      return stuck.size === 0 && undeleted === 0;
    },
    checks(): HealthCheck[] {
      if (!stuck.size) return [];
      const names = [...new Set([...stuck.values()].map((title) => (title ? `“${title}”` : tr("hd.leftPrivate"))))];
      return [
        {
          id: LEFT_CHECK,
          group: "kinbot",
          title: tr("hd.leftTitle"),
          state: "warn",
          message: tr("hd.leftText", { names: names.join(", "), product: PRODUCT_NAME }),
          action: { id: "clear-left", label: tr("hd.leftClear") },
          needsYou: true,
        },
      ];
    },
    /** A room was just deleted, with a thread T3 refused. */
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
