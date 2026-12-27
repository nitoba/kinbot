// People of the organizations, in the running gateway (organizations stage 2): the store of who is in what (people-store.mts)
// with what has to happen around it: the rooms an invite may name, the sessions and open connections a removal ends, and
// `PrincipalResolver`, which says who a request is for the gatekeeper (principal.mts).
import type { IncomingMessage } from "node:http";
import type { Person } from "../shared/account.mts";
import type { Account } from "./account.mts";
import type { Ended } from "./account-store.mts";
import { createPeopleStore, type Actor, type PeopleStore } from "./people-store.mts";
import type { Principal, PrincipalResolver } from "./principal.mts";
import type { OrganizationsStore } from "./organizations-store.mts";

export type People = ReturnType<typeof createPeople>;

export function createPeople({
  account,
  organizations,
  rooms,
  now = Date.now,
  implicitOwner = true,
  forgotten = () => {},
  membersApprove,
}: {
  account: Account;
  /** The organizations, or null while they can't be read. */
  organizations: () => OrganizationsStore | null;
  /** Every room there is (with its name and bots), read when a route needs to know which rooms an organization has. */
  rooms: () => Promise<
    ReadonlyArray<{
      id: string;
      name?: string;
      parentId?: string | null;
      members?: ReadonlyArray<{ slug: string }>;
      /** The folder of this computer it works in, while rooms can have one (room-folder.mts). */
      folder?: string;
    }>
  >;
  now?: () => number;
  /** Whether the install's owner owns every organization with no row. Always, today; a test turns it off to see the last owner. */
  implicitOwner?: boolean;
  /** A person has nothing left here (they lost their last organization): what is theirs outside the account goes (their push devices). */
  forgotten?: (personId: string) => void;
  /** Whether a channel lets its Members approve (private-chat-rules.mts): part of what a Member of it may do. */
  membersApprove?: (roomId: string) => boolean;
}) {
  // The store works inside transactions, which can't wait for the rooms: a route reads them first (`refreshRooms`).
  let roomOrgs = new Map<string, string>();
  let roomBots = new Map<string, string[]>();
  let roomNames = new Map<string, string>();
  let channels = new Map<string, string>();
  let folderRooms = new Map<string, string[]>();
  async function refreshRooms() {
    const store = organizations();
    const next = new Map<string, string>();
    const bots = new Map<string, string[]>();
    const names = new Map<string, string>();
    const parents = new Map<string, string>();
    const folders = new Map<string, string[]>();
    if (store)
      for (const room of await rooms()) {
        const org = store.roomOrganization(room.id);
        if (!org) continue;
        next.set(room.id, org);
        if (room.folder) folders.set(org, [...(folders.get(org) ?? []), room.id]);
        // A discussion's name is a conversation's title: the action log, which these names are for, never holds one.
        if (room.name && !room.parentId) names.set(room.id, room.name);
        // A discussion opens with its channel, so its bots are within the channel's reach.
        const channel = room.parentId ?? room.id;
        parents.set(room.id, channel);
        const here = (room.members ?? [])
          .map((member) => member.slug)
          .filter((slug) => store.botOrganization(slug) === org);
        bots.set(channel, [...(bots.get(channel) ?? []), ...here]);
      }
    roomOrgs = next;
    roomBots = bots;
    roomNames = names;
    channels = parents;
    folderRooms = folders;
  }
  const roomIds = (orgId: string) => [...roomOrgs].filter(([, org]) => org === orgId).map(([id]) => id);

  const store: PeopleStore = createPeopleStore(
    account.store,
    {
      exists: (orgId) => organizations()?.find(orgId) != null,
      roomOrg: (roomId) => roomOrgs.get(roomId) ?? null,
      // Every organization today was made by the install's owner, who owns it with no row (docs/internals.md).
      implicitOwner: () => implicitOwner,
      botOrg: (slug) => organizations()?.botOrganization(slug) ?? null,
      botsInRooms: (ids) => [...new Set(ids.flatMap((id) => roomBots.get(id) ?? []))].toSorted(),
      membersApproveIn: (ids) => ids.filter((id) => membersApprove?.(channels.get(id) ?? id) === true),
      orgRooms: roomIds,
      folderRooms: (orgId) => folderRooms.get(orgId) ?? [],
    },
    { now },
  );

  /** What ends with a person's access: their sessions (all of them, when it was their last organization) and what is open. */
  function applyEnded(userId: string, ended: Ended) {
    if (ended.length) {
      account.ended(ended);
      forgotten(userId);
    } else account.closeUser(userId); // sessions stay for the organizations they still have; the connections start over
  }

  return {
    store,
    refreshRooms,
    /** Channels by name, as of the last `refreshRooms` (a discussion is left out). */
    roomNames: (ids: readonly string[]) => ids.flatMap((id) => roomNames.get(id) ?? []),
    /** The rooms an organization has, as of the last `refreshRooms`. */
    roomIds,
    /** A person leaves, or an admin or owner removes them. Their access ends now, in every browser that has it open. */
    remove(actor: Actor, orgId: string, personId: string) {
      const result = store.remove(actor, orgId, personId);
      applyEnded(personId, result.ended);
      return result;
    },
    /** An organization was deleted: its people go, and those with nowhere left are signed out. */
    forgetOrganization(orgId: string) {
      const ended = store.forgetOrganization(orgId);
      if (ended.length) account.ended(ended);
    },
    /** A person's role changed or their rooms did: what they have open starts over, and the next request is checked anew. */
    changed: (personId: string) => account.closeUser(personId),
    /** A room or a bot was deleted: the custom roles stop naming it. */
    forgetScoped: (gone: { room?: string; bot?: string }) => store.forgetScoped(gone),
  };
}

/** Who a request is, for a route that must answer to the people it was made for. */
export type ResolverOptions = {
  /** `null` without an account (the install can't read it). */
  account: Account | null;
  /** `null` without an account: nobody is a person then. */
  people: PeopleStore | null;
  /** The server's owner, by today's rules (the gateway's `who`): their session, or the open install's owner. */
  owner: (req: IncomingMessage) => Promise<Pick<Person, "id"> | null>;
  /** The bot a bearer on this loopback request belongs to, or null. */
  bot?: (req: IncomingMessage) => Promise<string | null>;
  /** Whether a person's session may enter by this request's door (Tailscale's allowed users); the owner's own check is in `owner`. */
  door?: (req: IncomingMessage) => boolean;
};

/**
 * Session → `server-owner` | `person` with the memberships they have now | `bot` | `anonymous`. Memberships are read for each
 * request, never kept: a role or a removal counts from the next one. Deny by default: a request that proves nothing is
 * anonymous, and a person with no organization is a person with no memberships.
 */
export function createPrincipalResolver({
  account,
  people,
  owner,
  bot,
  door = () => true,
}: ResolverOptions): PrincipalResolver {
  return async (req): Promise<Principal> => {
    const slug = await bot?.(req);
    if (slug) return { kind: "bot", slug };
    const first = await owner(req);
    if (first) return { kind: "server-owner", personId: first.id };
    if (people && account?.status() === "ready" && door(req)) {
      const found = account.signedIn(req);
      // The owner's own session was answered above (and may have been refused at its door): never a person.
      if (found && !found.serverOwner)
        return { kind: "person", personId: found.user.id, memberships: people.membershipsOf(found.user.id) };
    }
    return { kind: "anonymous" };
  };
}
