// Who is who in an organization, for the room's requests and pushes (room-requests.mts `Directory`), read from the people store
// at the moment of asking: a role or a removal counts from the next question, never from a copy.
import type { Directory } from "./room-requests.mts";
import type { PeopleStore } from "./people-store.mts";
import type { Membership } from "./principal.mts";
import { can } from "./permission-check.mts";
import { isGuest, turnAuthor } from "./room-author.mts";

export function peopleDirectory(store: Pick<PeopleStore, "roleOf" | "rights" | "roster">): Directory {
  return {
    roleOf: (personId, orgId) => store.roleOf({ kind: "person", personId }, orgId),
    rights: (personId, orgId) => store.rights(personId, orgId),
    // A custom role's scope names channels: a discussion is its channel's. A built-in role reads as before.
    mayOpen(personId, roomId, orgId, channelId) {
      const held = store.rights(personId, orgId);
      return (
        can(held, "rooms.read", roomId) || Boolean(held?.custom && channelId && can(held, "rooms.read", channelId))
      );
    },
    admins: (orgId) =>
      store
        .roster(orgId)
        .filter((row) => !row.custom && (row.role === "admin" || row.role === "owner"))
        .map((row) => row.personId),
    approvers: (orgId, roomId, channelId) =>
      store
        .roster(orgId)
        .filter(
          (row) => can(row, "rooms.approve", roomId) || Boolean(channelId && can(row, "rooms.approve", channelId)),
        )
        .map((row) => row.personId),
  };
}

/**
 * (stage 4) Whether a person may bring this bot into a room of the organization. A built-in role adds the organization's bots as
 * before (the room's own check keeps the others out); a custom one, only a bot it talks alone with or manages: everyone in
 * the room reaches the bot from then on.
 */
export const mayAddBot = (held: Membership | null, slug: string, botOrg: (slug: string) => string | null): boolean =>
  held !== null &&
  (!held.custom ||
    (botOrg(slug) === held.orgId && (can(held, "bots.private", slug) || can(held, "bots.manage", slug))));

/**
 * (stage 4) Whether the one who wrote a waiting message may still talk in its room (or, for a discussion, its channel). The
 * server owner's and a program's always may.
 */
export function authorMayPost(
  turn: { author?: unknown; fromKey?: string },
  room: { id: string; parentId?: string | null; privateChat?: unknown },
  rights: (personId: string) => Membership | null,
): boolean {
  const author = turnAuthor(room, turn);
  if (!isGuest(author)) return true;
  const held = rights(author.personId);
  return can(held, "rooms.post", room.id) || Boolean(room.parentId && can(held, "rooms.post", room.parentId));
}
