// Which conversations a call that waits for a person may come from ("Acesso fino"). T3's own tools say which conversation calls;
// Executor and the bots' own server can't, so there it is every conversation of the bot's that is going on now. Who may see and
// answer the request is decided from this (fine-access.mts), so what can't be told is said to be unknown (none), never guessed.
import type { CallPlace } from "./call-approvals.mts";
import { chainOf, isLive, type LateRoom, type LateThread } from "./late-work.mts";

export function createCallOrigin({
  rooms,
  threads,
  projectOf,
}: {
  rooms: () => Promise<readonly LateRoom[]>;
  /** Every thread T3 has, helpers too, as they are now. */
  threads: () => Promise<readonly LateThread[]>;
  projectOf: (slug: string) => Promise<string | null>;
}) {
  return async (slug: string, threadId: string | null = null): Promise<CallPlace[]> => {
    const [inRooms, all, projectId] = await Promise.all([rooms(), threads(), projectOf(slug)]);
    const byId = new Map(all.map((thread) => [thread.id, thread]));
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
        if (roomOf.has(root) || (projectId && byId.get(root)?.projectId === projectId)) found.add(root);
      }
    return [...found].map((id) => {
      const room = roomOf.get(id);
      return {
        threadId: id,
        rooms: room && !room.privateChat ? [room.id, ...(room.parentId ? [room.parentId] : [])] : [],
        privateChat: Boolean(room?.privateChat),
      };
    });
  };
}
