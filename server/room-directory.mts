// Who is who in an organization, for the room's requests and pushes (room-requests.mts `Directory`), read from the people store
// at the moment of asking: a role or a removal counts from the next question, never from a copy.
import type { Directory } from "./room-requests.mts";
import type { PeopleStore } from "./people-store.mts";

export function peopleDirectory(store: Pick<PeopleStore, "roleOf" | "membership" | "roster">): Directory {
  const roleOf = (personId: string, orgId: string) => store.roleOf({ kind: "person", personId }, orgId);
  return {
    roleOf,
    mayOpen(personId, roomId, orgId) {
      const role = roleOf(personId, orgId);
      if (!role) return false;
      if (role === "admin" || role === "owner") return true;
      return store.membership(personId, orgId)?.rooms.includes(roomId) === true;
    },
    admins: (orgId) =>
      store
        .roster(orgId)
        .filter((row) => row.role === "admin" || row.role === "owner")
        .map((row) => row.personId),
  };
}
