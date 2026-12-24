// The routines that answer in a conversation about to be deleted. T3 deletes with a conversation every routine bound to it, their words
// included (`scheduled-tasks.cleanup`), one Kinbot starts and one with a time of day alike. So before the conversations of a room are
// or of a private chat are deleted, theirs move out: the owner's to the bot's own chat, a person's to a new conversation each run (the
// bot's chat is the owner's). All of them, or the conversations stay: what moved goes back, and the caller deletes nothing.
import { randomUUID } from "node:crypto";
import { RoomsError } from "./rooms.mts";
import { tr } from "./owner-language.mts";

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
  keepAlone,
  unlinked = async () => false,
  nameOf = async (slug) => slug,
  log = () => {},
}: {
  /** T3's routines asked now, of the machine a bot is on. */
  tasks: (slug: string) => Promise<readonly BoundTask[]>;
  upsert: (slug: string, task: Record<string, unknown>) => Promise<unknown>;
  /** The conversation of the bot's own chat; null when it has none (or there is no such bot). */
  mainThread: (slug: string) => Promise<string | null>;
  /** Whether a routine runs for a person. Throws when it can't be told. */
  isPersons: (taskId: string) => boolean;
  /**
   * Writes down that a routine was of this person's private chat, before it leaves it (`routine-authors.mts`). Null: whose chat it was
   * isn't known any more.
   */
  keepAlone: (taskId: string, personId: string | null) => Promise<void>;
  /** Whether a bot is on a machine that was taken out of Kinbot: nothing there can be asked any more. */
  unlinked?: (slug: string) => Promise<boolean>;
  nameOf?: (slug: string) => Promise<string>;
  log?: (line: string) => void;
}) {
  /** A bot's routines, or null when it is on a machine Kinbot doesn't reach any more. One that is only away now is an error. */
  async function listed(slug: string): Promise<readonly BoundTask[] | null> {
    try {
      return await tasks(slug);
    } catch (error) {
      if (await unlinked(slug)) return null;
      log(`[routines] couldn't be asked of the machine of ${slug} (${(error as Error).message})`);
      throw new RoomsError(tr("rooms.machineAway", { bot: await nameOf(slug) }), 409);
    }
  }
  return {
    /**
     * Moves out every routine bound to these conversations. Throws when one couldn't, with the others back where they were; the error
     * says why, in words for who asked. `left`: the conversations on a machine taken out of Kinbot, which stay there with theirs.
     * `personal`: whose own the conversations are (true: a person's no longer known), so nothing of theirs goes to the bot's chat, whoever a routine is said to be of.
     */
    async moveOut(
      threads: readonly { threadId: string; slug: string }[],
      { personal }: { personal?: string | boolean } = {},
    ): Promise<{ left: string[] }> {
      const moved: { slug: string; task: BoundTask }[] = [];
      const left: string[] = [];
      try {
        for (const { threadId, slug } of threads) {
          const bound = (await listed(slug))?.filter((task) => task.threadId === threadId);
          if (!bound) left.push(threadId);
          if (!bound?.length) continue;
          const main = personal ? null : await mainThread(slug);
          for (const task of bound) {
            const to: Binding =
              main && main !== threadId && !isPersons(task.id)
                ? { threadId: main, threadMode: "continue" }
                : { threadId: null, threadMode: "new_thread" };
            if (personal) await keepAlone(task.id, personal === true ? null : personal);
            moved.push({ slug, task });
            await upsert(slug, routineSave(task, to));
          }
          // T3's word that it took it isn't enough: what is still bound would be deleted.
          if ((await tasks(slug)).some((task) => task.threadId === threadId))
            throw new Error("a routine is still bound to the conversation");
          log(`[routines] ${bound.length} of ${slug} moved out of a conversation that is being deleted`);
        }
        return { left };
      } catch (error) {
        for (const { slug, task } of moved.toReversed())
          await upsert(slug, routineSave(task, {})).catch((failed: Error) =>
            log(`[routines] couldn't put ${task.id} back in its conversation (${failed.message})`),
          );
        log(`[routines] a conversation wasn't deleted: ${(error as Error).message}`);
        throw error instanceof RoomsError ? error : new RoomsError(tr("rooms.routinesStay"), 409);
      }
    },
  };
}
export type RoomRoutines = ReturnType<typeof createRoomRoutines>;
