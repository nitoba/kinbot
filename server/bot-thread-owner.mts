// Which bot a T3 conversation belongs to, for the tools on `/mcp/bot`: a bot uses them from any of its conversations (its main
// one, a chat the person opened, a room thread, what one of them started, its own project's threads), never from another bot's or
// from the person's own conversations in an adopted bot's project. The rule is `ownsThread` (access-levels.mts), as the bot's
// "Never" rules apply it.
import { ownsThread } from "./access-levels.mts";

type Bot = Parameters<typeof ownsThread>[0];
type Thread = Parameters<typeof ownsThread>[1];
type Room = { members: ReadonlyArray<{ slug: string; threadId: string | null }> };

export function createThreadOwnerFinder<B extends Bot>({
  botsByEnvironment,
  threadsOn,
  rooms,
}: {
  /** The bots, by the machine their conversations are on ("local" for this one). */
  botsByEnvironment: () => Promise<Map<string, B[]>>;
  /** The threads T3 has on that machine. */
  threadsOn: (environmentId: string) => Promise<Thread[]>;
  rooms: () => Promise<ReadonlyArray<Room>>;
}) {
  /** The bot whose conversation `threadId` is, and the machine it is on; null when it is no bot's. */
  return async (threadId: string): Promise<{ bot: B; environmentId: string } | null> => {
    const groups = await botsByEnvironment();
    for (const [environmentId, bots] of groups) {
      const bot = bots.find((one) => one.mainThreadId === threadId);
      if (bot) return { bot, environmentId };
    }
    const roomList = await rooms();
    const roomThreadsOf = (slug: string) =>
      new Set(
        roomList.flatMap((room) =>
          room.members.flatMap((member) => (member.slug === slug && member.threadId ? [member.threadId] : [])),
        ),
      );
    for (const [environmentId, bots] of groups) {
      const threads = await threadsOn(environmentId).catch(() => []);
      const thread = threads.find((one) => one.id === threadId);
      if (!thread) continue;
      const byId = new Map(threads.map((one) => [one.id, one]));
      const bot = bots.find((one) =>
        ownsThread(one, thread, { roomThreads: roomThreadsOf(one.slug), byId: (id) => byId.get(id), underRules: true }),
      );
      if (bot) return { bot, environmentId };
    }
    return null;
  };
}
