// What somebody's role reaches of an organization, for the pages a role holder shares with the server's owner (docs/internals.md,
// "The pages a role opens"). The gatekeeper says whether the role may use a page at all; this says which bots and rooms are in it.
// Asked again right before each change: what a person holds may have changed while the request was on its way.
//
// - A ready-made admin or owner of the organization reaches every bot and room of it.
// - A custom role reaches the bots it manages, those it talks alone with, and those of the rooms it reads.
// - What isn't reached is never named: a page counts it ("and 3 more that you don't reach"), and asking for it is "not found".
import type { Membership, Principal } from "./principal.mts";
import { can } from "./permission-check.mts";

export type ReachBot = {
  slug: string;
  name: string;
  color?: string | null;
  shape?: string | null;
  material?: string | null;
  avatarImage?: string | null;
  projectId?: string | null;
  mainThreadId?: string | null;
  adopted?: boolean;
};
export type ReachRoom = {
  id: string;
  name: string;
  parentId?: string | null;
  members: ReadonlyArray<{ slug: string; threadId?: string | null }>;
  formerMembers?: ReadonlyArray<{ slug: string; threadId?: string | null }>;
};
export type PersonPrincipal = Extract<Principal, { kind: "person" }>;

export type RoleReachDeps = {
  /** What a person holds in an organization now; null when nothing. */
  rights: (personId: string, orgId: string) => Membership | null;
  bots: () => Promise<readonly ReachBot[]>;
  rooms: () => Promise<readonly ReachRoom[]>;
  botOrg: (slug: string) => string | null;
  roomOrg: (roomId: string) => string | null;
};

/** Whether the role reads a room, or the channel a discussion was opened from. `perm`: writing in it, instead. */
export const inRoom = (
  held: Membership,
  room: { id: string; parentId?: string | null },
  perm: "rooms.read" | "rooms.post" = "rooms.read",
) => can(held, perm, room.id) || Boolean(room.parentId && can(held, perm, room.parentId));

export function createRoleReach(deps: RoleReachDeps) {
  /** The organization as this person's role sees it now, or null when they are no longer in it. */
  return async function reachOf(personId: string, orgId: string) {
    const [bots, rooms] = await Promise.all([deps.bots(), deps.rooms()]);
    // Read last: the lists above took a moment, and a right taken away meanwhile counts.
    const held = deps.rights(personId, orgId);
    if (!held) return null;
    const ownBots = bots.filter((bot) => !bot.adopted && deps.botOrg(bot.slug) === orgId);
    const ownRooms = rooms.filter((room) => deps.roomOrg(room.id) === orgId);
    const reaches = (slug: string) =>
      !held.custom ||
      can(held, "bots.manage", slug) ||
      can(held, "bots.private", slug) ||
      ownRooms.some((room) => room.members.some((member) => member.slug === slug) && inRoom(held, room));
    return { held, orgBots: ownBots, bots: ownBots.filter((bot) => reaches(bot.slug)), rooms: ownRooms };
  };
}
export type RoleReach = ReturnType<typeof createRoleReach>;
export type Reached = NonNullable<Awaited<ReturnType<RoleReach>>>;
