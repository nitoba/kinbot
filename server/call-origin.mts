// Which conversations a call that waits for a person may come from ("Acesso fino"). T3's own tools say which conversation calls;
// Executor and the bots' own server can't, so there it is every conversation of the bot's that is going on now. Who may see and
// answer the request is decided from this (fine-access.mts), so what can't be told is said to be unknown (none), never guessed.
import type { CallPlace } from "./call-approvals.mts";
import { chainOf, isLive, type LateRoom, type LateThread } from "./late-work.mts";

export function createCallOrigin({
  rooms,
  threads,
  projectOf,
  mainOf,
}: {
  rooms: () => Promise<readonly LateRoom[]>;
  /** Every thread there is where this bot lives, helpers too, as they are now. It throws when a machine can't say. */
  threads: (slug: string) => Promise<readonly LateThread[]>;
  projectOf: (slug: string) => Promise<string | null>;
  mainOf: (slug: string) => Promise<string | null>;
}) {
  return async (slug: string, threadId: string | null = null): Promise<CallPlace[]> => {
    const [inRooms, all, projectId, main] = await Promise.all([rooms(), threads(slug), projectOf(slug), mainOf(slug)]);
    const byId = new Map(all.map((thread) => [thread.id, thread]));
    // A list without the bot's own main conversation isn't the whole of where it talks.
    if (main && !byId.has(main)) return [];
    const roomOf = new Map<string, LateRoom>();
    const found = new Set<string>();
    for (const room of inRooms) {
      for (const member of [...(room.formerMembers ?? []), ...room.members])
        if (member.slug === slug && member.threadId) roomOf.set(member.threadId, room);
      const member = room.members.find((one) => one.slug === slug);
      if (threadId || !member || !room.turns.some((turn) => turn.status === "running")) continue;
      // The bot answers there, or is about to: a conversation with no thread yet can't be named.
      if (!member.threadId) return [];
      found.add(member.threadId);
    }
    const rootOf = (id: string) => (byId.has(id) ? chainOf(byId.get(id)!, byId).at(-1)! : id);
    if (threadId) found.add(rootOf(threadId));
    else
      for (const thread of all) {
        if (!isLive(thread)) continue;
        const root = rootOf(thread.id);
        // Work going on for a conversation that isn't in the list may be for this bot's.
        if (!byId.has(root)) return [];
        if (roomOf.has(root) || (projectId && byId.get(root)?.projectId === projectId)) found.add(root);
      }
    if ([...found].some((id) => !byId.has(id))) return [];
    return [...found].map((id) => {
      const room = roomOf.get(id);
      const mark = room?.privateChat as { personId?: unknown } | undefined;
      return {
        threadId: id,
        rooms: room && !room.privateChat ? [room.id, ...(room.parentId ? [room.parentId] : [])] : [],
        privateChat: Boolean(room?.privateChat),
        ...(room && typeof mark?.personId === "string" ? { chat: { id: room.id, personId: mark.personId } } : {}),
      };
    });
  };
}
