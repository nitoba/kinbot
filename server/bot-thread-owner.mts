// Which bot a T3 conversation belongs to, for the tools on `/mcp/bot`: a bot uses them from any of its conversations (its main
// one, a chat the person opened, a room thread, what one of them started, its own project's threads, a routine's), never from
// another bot's or from the person's own conversations in an adopted bot's project. The rule is `ownsThread` (access-levels.mts),
// as the bot's "Never" rules apply it, plus a routine's conversation in an adopted bot's project, as the model guard counts it.
import { ownsThread } from "./access-levels.mts";
import { ROUTINE_THREAD_PREFIX } from "./model-guard.mts";
import { withTimeout } from "./timeout.mts";

type Bot = Parameters<typeof ownsThread>[0];
type Thread = Parameters<typeof ownsThread>[1];
type Room = { members: ReadonlyArray<{ slug: string; threadId: string | null }> };

/** An owner found is believed this long: a conversation doesn't change bots. The bot itself is read fresh each time. */
const OWNER_FRESH_MS = 30_000;
/** How long another machine gets to answer before it is skipped. */
const REMOTE_WAIT_MS = 4_000;

/** A helper's thread id as T3 keeps it (`x%3Ay`), when it was written without its `%3A`: T3 takes both. */
const TASK = "thread:delegated-task:";
const canonical = (id: string) =>
  id.startsWith(TASK) && !id.includes("%") ? TASK + encodeURIComponent(id.slice(TASK.length)) : id;

export function createThreadOwnerFinder<B extends Bot>({
  botsByEnvironment,
  threadsOn,
  rooms,
  now = Date.now,
  remoteWaitMs = REMOTE_WAIT_MS,
}: {
  /** The bots, by the machine their conversations are on ("local" for this one). */
  botsByEnvironment: () => Promise<Map<string, B[]>>;
  /** The threads T3 has on that machine. */
  threadsOn: (environmentId: string) => Promise<Thread[]>;
  rooms: () => Promise<ReadonlyArray<Room>>;
  now?: () => number;
  remoteWaitMs?: number;
}) {
  type Found = { bot: B; environmentId: string };
  const known = new Map<string, { slug: string; environmentId: string; at: number }>();

  async function look(threadId: string): Promise<Found | null> {
    const groups = await botsByEnvironment();
    for (const [environmentId, bots] of groups) {
      const bot = bots.find((one) => one.mainThreadId && canonical(one.mainThreadId) === threadId);
      if (bot) return { bot, environmentId };
    }
    const roomList = await rooms();
    const roomThreadsOf = (slug: string) =>
      new Set(
        roomList.flatMap((room) =>
          room.members.flatMap((member) =>
            member.slug === slug && member.threadId ? [member.threadId, canonical(member.threadId)] : [],
          ),
        ),
      );
    const ownerOn = (environmentId: string, bots: B[], threads: Thread[]): Found | null => {
      const byId = new Map(threads.map((one) => [canonical(one.id), one]));
      const thread = byId.get(threadId);
      if (!thread) return null;
      const lookUp = (id: string) => byId.get(canonical(id));
      const routine =
        thread.id.startsWith(ROUTINE_THREAD_PREFIX) &&
        thread.lineage?.sideChat !== true &&
        thread.lineage?.workflowStep !== true;
      const bot = bots.find(
        (one) =>
          ownsThread(one, thread, { roomThreads: roomThreadsOf(one.slug), byId: lookUp, underRules: true }) ||
          (routine && !!one.projectId && thread.projectId === one.projectId),
      );
      return bot ? { bot, environmentId } : null;
    };
    // This machine first; the others together, each given a short while, so one that is off doesn't hold the answer up.
    const local = groups.get("local");
    if (local) {
      const found = ownerOn("local", local, await threadsOn("local").catch(() => []));
      if (found) return found;
    }
    const remote = [...groups].filter(([environmentId]) => environmentId !== "local");
    const answers = await Promise.all(
      remote.map(([environmentId, bots]) =>
        withTimeout(threadsOn(environmentId), remoteWaitMs, "T3 timed out")
          .catch(() => [])
          .then((threads) => ownerOn(environmentId, bots, threads)),
      ),
    );
    return answers.find((found) => found) ?? null;
  }

  /** The bot whose conversation `threadId` is, and the machine it is on; null when it is no bot's. */
  return async (threadId: string): Promise<Found | null> => {
    const id = canonical(threadId);
    const cached = known.get(id);
    if (cached && now() - cached.at < OWNER_FRESH_MS) {
      const bot = (await botsByEnvironment()).get(cached.environmentId)?.find((one) => one.slug === cached.slug);
      if (bot) return { bot, environmentId: cached.environmentId };
    }
    known.delete(id);
    const found = await look(id);
    if (found) known.set(id, { slug: found.bot.slug, environmentId: found.environmentId, at: now() });
    return found;
  };
}
