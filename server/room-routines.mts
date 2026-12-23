// The routines that answer in a conversation about to be deleted. T3 deletes with a conversation every routine bound to it, their words
// included (`scheduled-tasks.cleanup`), one Kinbot starts and one with a time of day alike. So before the conversations of a room are
// deleted, theirs move out: the owner's to the bot's own chat, a person's to a new conversation each run (the bot's chat is the owner's).
// All of them, or the conversations stay: what moved goes back, and the caller deletes nothing.
import { randomUUID } from "node:crypto";

/** A routine as T3 lists it. */
export type BoundTask = { id: string; threadId?: string | null; enabled?: boolean } & Record<string, unknown>;
type Binding = { threadId: string | null; threadMode: "continue" | "new_thread" | "fresh_session" };

const KEPT = [
  "title",
  "prompt",
  "schedule",
  "projectId",
  "workspaceStrategy",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "createdBy",
  "creationSource",
  "threadId",
  "threadMode",
];
/** What T3's upsert takes to change `patch` of a routine and nothing else. */
export const routineSave = (task: BoundTask, patch: Record<string, unknown>): Record<string, unknown> => ({
  ...Object.fromEntries(KEPT.filter((key) => task[key] !== undefined).map((key) => [key, task[key]])),
  id: task.id,
  requireExisting: true,
  commandId: randomUUID(),
  enabled: task.enabled === true,
  ...patch,
});

export function createRoomRoutines({
  tasks,
  upsert,
  mainThread,
  isPersons,
  log = () => {},
}: {
  /** T3's routines asked now, of the machine a conversation is on. */
  tasks: (threadId: string) => Promise<readonly BoundTask[]>;
  upsert: (threadId: string, task: Record<string, unknown>) => Promise<unknown>;
  /** The conversation of the bot's own chat; null when it has none (or there is no such bot). */
  mainThread: (slug: string) => Promise<string | null>;
  /** Whether a routine runs for a person. Throws when it can't be told. */
  isPersons: (taskId: string) => boolean;
  log?: (line: string) => void;
}) {
  return {
    /** Moves out every routine bound to these conversations. Throws when one couldn't, with the others back where they were. */
    async moveOut(threads: readonly { threadId: string; slug: string }[]): Promise<void> {
      const moved: { threadId: string; task: BoundTask }[] = [];
      try {
        for (const { threadId, slug } of threads) {
          const bound = (await tasks(threadId)).filter((task) => task.threadId === threadId);
          if (!bound.length) continue;
          const main = await mainThread(slug);
          for (const task of bound) {
            const to: Binding =
              main && main !== threadId && !isPersons(task.id)
                ? { threadId: main, threadMode: "continue" }
                : { threadId: null, threadMode: "new_thread" };
            moved.push({ threadId, task });
            await upsert(threadId, routineSave(task, to));
          }
          // T3's word that it took it isn't enough: what is still bound would be deleted.
          if ((await tasks(threadId)).some((task) => task.threadId === threadId))
            throw new Error("a routine is still bound to the conversation");
          log(`[rooms] ${bound.length} routine(s) of ${slug} moved out of a conversation that is being deleted`);
        }
      } catch (error) {
        for (const { threadId, task } of moved.toReversed())
          await upsert(threadId, routineSave(task, {})).catch((failed: Error) =>
            log(`[rooms] couldn't put ${task.id} back in its conversation (${failed.message})`),
          );
        throw error;
      }
    },
  };
}
export type RoomRoutines = ReturnType<typeof createRoomRoutines>;
