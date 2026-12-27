// People, roles and invites in the running gateway (organizations stage 2): the pieces of people.mts and the routes, with what
// they need from the rest of Kinbot (rooms, bots, isolation, the Vault, the AI accounts) handed in, so the gateway only
// says where each thing is. Nothing here decides who may reach what outside its own routes: that is the gatekeeper's.
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { InviteReach, SessionMembership } from "../shared/people.mts";
import { allows, effectivePermissions, pruneScopes } from "../shared/permissions.mts";
import type { Account } from "./account.mts";
import { reachOfRooms, subscriptionWarning, type AiAccount, type ReachFacts } from "./invite-reach.mts";
import { organizationLabel } from "./organization-routes.mts";
import type { OrganizationsStore } from "./organizations-store.mts";
import { createPeople, createPrincipalResolver, type ResolverOptions } from "./people.mts";
import { createInviteRoutes } from "./routes/invites.mts";
import { createPeopleRoutes } from "./routes/people.mts";
type ComponentProps<T extends (...args: never[]) => unknown> = Parameters<T>[0];
import type { createAccountRoutes } from "./routes/account.mts";
import type { SendFn } from "./routes/router.mts";

/** A logo that comes with the invite is a small picture: past this the page shows the organization's initial instead. */
const MAX_INLINE_LOGO = 256 * 1024;
const LOGO_TYPES = { png: "image/png", jpg: "image/jpeg", svg: "image/svg+xml" } as const;

export type PeopleWireDeps = {
  account: Account;
  organizations: () => OrganizationsStore | null;
  /** The folder of the organizations' logos (organization-routes.mts). */
  logoDir: string;
  rooms: () => Promise<
    ReadonlyArray<{
      id: string;
      name: string;
      parentId?: string | null;
      members: ReadonlyArray<{ slug: string }>;
      /** The folder of this computer it works in (people.mts). */
      folder?: string;
    }>
  >;
  /** Every bot, by name, for what a role's scope may name (stage 4). Without it, the bots of the rooms. */
  bots?: () => Promise<ReadonlyArray<{ slug: string; name: string }>>;
  /** What is known of a bot, or null when there is none. */
  bot: (slug: string) => Promise<ReachFacts | null>;
  platform?: string;
  /** Isolation is on and working, and the provider the bot runs on is wrapped by it. */
  isolated: (slug: string) => Promise<boolean>;
  /** How many connected apps a bot may use, and how many Vault items. */
  apps: (slug: string) => Promise<number>;
  vaultItems: (slug: string) => Promise<number>;
  /** The AI accounts an organization may use (organization-connections), as the providers report them. */
  aiAccounts: (orgId: string) => Promise<AiAccount[]>;
  owner: ResolverOptions["owner"];
  botSlug?: ResolverOptions["bot"];
  door?: ResolverOptions["door"];
  /** The request comes over a network with no HTTPS: a link made now would travel in the open. */
  insecure?: (req: IncomingMessage) => boolean;
  /** Where links (invites, password links) point: a configured way in, never a header the request wrote. Null: none matches. */
  linkOrigin?: (req: IncomingMessage) => string | null | Promise<string | null>;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  send: SendFn;
  now?: () => number;
  implicitOwner?: boolean;
  /** Team usage and limits (stage 3): the routes behind Settings › Team usage and a person's own use. */
  usage?: ComponentProps<typeof createPeopleRoutes>["usage"];
  /** A person has no organization left: what is theirs outside the account goes with them (people.mts). */
  forgotten?: (personId: string) => void;
  /** Whether a channel lets its Members approve (people.mts). */
  membersApprove?: (roomId: string) => boolean;
  /** The organizations' action log (stage 4), behind Settings › Log. */
  actionLog?: ComponentProps<typeof createPeopleRoutes>["actionLog"];
};

export function createPeopleWire(deps: PeopleWireDeps) {
  const { account, organizations, send, readBody, requireJson } = deps;
  const people = createPeople({
    account,
    organizations,
    rooms: deps.rooms,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.implicitOwner === undefined ? {} : { implicitOwner: deps.implicitOwner }),
    ...(deps.forgotten ? { forgotten: deps.forgotten } : {}),
    ...(deps.membersApprove ? { membersApprove: deps.membersApprove } : {}),
  });
  const principal = createPrincipalResolver({
    account,
    people: people.store,
    owner: deps.owner,
    ...(deps.botSlug ? { bot: deps.botSlug } : {}),
    ...(deps.door ? { door: deps.door } : {}),
  });

  /** What the bots of these rooms reach, and whether the AI account is a personal subscription. */
  async function reach(orgId: string, roomIds: string[]): Promise<InviteReach> {
    const wanted = new Set(roomIds);
    const rooms = (await deps.rooms()).filter((room) => wanted.has(room.id));
    const known = new Map<string, ReachFacts | null>();
    for (const room of rooms)
      for (const member of room.members)
        if (!known.has(member.slug)) known.set(member.slug, await deps.bot(member.slug));
    const isolated = new Map<string, boolean>();
    for (const slug of known.keys()) isolated.set(slug, await deps.isolated(slug).catch(() => false));
    return {
      rooms: await reachOfRooms({
        rooms,
        bot: (slug) => known.get(slug) ?? null,
        ...(deps.platform ? { platform: deps.platform } : {}),
        isolated: (slug) => isolated.get(slug) ?? false,
        apps: (slug) => deps.apps(slug).catch(() => 0),
        vaultItems: (slug) => deps.vaultItems(slug).catch(() => 0),
      }),
      subscriptionWarning: subscriptionWarning(await deps.aiAccounts(orgId).catch(() => [])),
    };
  }

  /** What a link's page shows of the organization, before there is any account: its name, colour and a small logo. */
  async function organizationCard(orgId: string) {
    const store = organizations();
    const row = store?.find(orgId);
    if (!store || !row) return null;
    const look = store.look(orgId);
    let logo: string | null = null;
    if (look.logo) {
      const bytes = await readFile(path.join(deps.logoDir, `${orgId}.${look.logo.kind}`)).catch(() => null);
      if (bytes && bytes.length <= MAX_INLINE_LOGO)
        logo = `data:${LOGO_TYPES[look.logo.kind]};base64,${bytes.toString("base64")}`;
    }
    return { name: organizationLabel(row), color: look.color, logo };
  }

  /**
   * Where a signed-in person stands now, for the app's `/api/session`: each organization they are in (their name, colour and
   * logo), their role there and the rooms they may open. Read fresh each time: a role or a removal counts from the next one.
   */
  const inviterName = (id: string | null) => {
    const user = id ? account.store.user(id) : null;
    return user ? { name: user.name } : null;
  };

  async function sessionMemberships(personId: string): Promise<SessionMembership[]> {
    await people.refreshRooms();
    const owner = account.store.owner();
    const out: SessionMembership[] = [];
    for (const membership of people.store.membershipsOf(personId)) {
      const card = await organizationCard(membership.orgId);
      if (!card) continue;
      const all = people.roomIds(membership.orgId);
      const permissions = pruneScopes(effectivePermissions(membership), {
        room: (id) => all.includes(id),
        bot: (slug) => organizations()?.botOrganization(slug) === membership.orgId,
      });
      // A member's and a visitor's rooms keep the order they were given in.
      const roomIds = membership.custom
        ? all.filter((id) => allows(permissions, "rooms.read", id))
        : membership.role === "admin" || membership.role === "owner"
          ? all
          : membership.rooms.filter((id) => all.includes(id));
      const custom = membership.roleId ? people.store.roleColorOf(membership.orgId, membership.roleId) : null;
      out.push({
        orgId: membership.orgId,
        ...card,
        role: membership.role,
        roleId: membership.roleId ?? membership.role,
        ...(membership.custom ? { roleName: membership.roleName ?? "" } : {}),
        ...(custom ? { roleColor: custom } : {}),
        permissions,
        roomIds,
        // Only the owner's name: their e-mail is theirs, and every member reads this.
        owner: owner ? { name: owner.name } : null,
        invitedBy: inviterName(people.store.inviterOf(personId, membership.orgId)),
      });
    }
    return out;
  }

  /** The organization's rooms and bots by name. */
  async function named(orgId: string) {
    const store = organizations();
    // A discussion opens with its channel: a role names channels.
    const rooms = (await deps.rooms()).filter((room) => !room.parentId && store?.roomOrganization(room.id) === orgId);
    const bots =
      (await deps.bots?.()) ??
      [...new Set(rooms.flatMap((room) => room.members.map((member) => member.slug)))].map((slug) => ({
        slug,
        name: slug,
      }));
    return {
      rooms: rooms.map(({ id, name }) => ({ id, name })),
      bots: bots.filter((bot) => store?.botOrganization(bot.slug) === orgId).map(({ slug, name }) => ({ slug, name })),
    };
  }

  const peopleRoutes = createPeopleRoutes({
    people,
    principal,
    reach,
    named,
    ...(deps.insecure ? { insecure: deps.insecure } : {}),
    ...(deps.linkOrigin ? { origin: deps.linkOrigin } : {}),
    ...(deps.usage ? { usage: deps.usage } : {}),
    ...(deps.actionLog ? { actionLog: deps.actionLog } : {}),
    ready: () => account.status() === "ready",
    readBody,
    requireJson,
    send,
  });

  return {
    people,
    principal,
    sessionMemberships,
    peopleRoutes,
    /** The invite's routes, once the account's routes exist: they share its sign-in. */
    inviteRoutes: (shared: NonNullable<ReturnType<typeof createAccountRoutes>>["shared"]) =>
      createInviteRoutes({
        account,
        people,
        shared,
        organization: organizationCard,
        reach,
        readBody,
        requireJson,
        send,
      }),
  };
}
