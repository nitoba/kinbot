// Who is who in an organization, for the room's requests and pushes (room-requests.mts `Directory`), read from the people store
// at the moment of asking: a role or a removal counts from the next question, never from a copy.
import type { Directory } from "./room-requests.mts";
import type { PeopleStore } from "./people-store.mts";
import { can } from "./permission-check.mts";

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
