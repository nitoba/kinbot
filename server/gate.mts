// The gatekeeper (#306, stage 2.1): every HTTP request and WebSocket upgrade the gateway answers is checked here, once, before
// any handler runs. `route-classes.mts` says what a path is (public, a bot's, the server owner's, an organization's) and, for an
// organization's, which action it is and where its organization is named; this says who may. The decision is allow, 404 (a
// resource the person can't see is not there for them: 403 would say it exists) or 401 (nobody is signed in).
//
// - public: as before, nobody is asked.      - bot: the bots' own tool servers, which check their bearer; a person never reaches them.
// - self: an account's own session (sign-out, password, two steps, devices): anyone signed in, for themselves; never a bot.
// - owner (and all of /t3): the server's owner only.
// - org: the server's owner, as before; a person only when the organization the request is about is found and their role there
//   has the action's permission (`ACTION_PERMISSION`), for that room or bot when the permission has a scope; a route whose
//   handler doesn't keep to an organization yet (`unscoped`) is refused to them.
// - Nothing the table doesn't know is let through: an unclassified path is the server owner's, and the refusal is logged.
//
// Who asks is a `PrincipalResolver`, given in; what is where (which bot is in which organization) is a `GateWorld`, given in.
import type { IncomingMessage } from "node:http";
import {
  ACTION_PERMISSION,
  SELF_AUTHENTICATED,
  SUBJECT_PATHS,
  SUBJECT_SHAPES,
  T3_PATH,
  matchRequest,
  orgRuleFor,
  roleRank,
  type OrgAction,
  type OrgAsk,
  type Subject,
} from "./route-classes.mts";
import type { Membership, Principal, PrincipalResolver } from "./principal.mts";
import { can } from "./permission-check.mts";
import { effectivePermissions, isAll, type Perm } from "../shared/permissions.mts";

type Maybe<T> = T | Promise<T>;

/** Where things are, as the organizations' registry knows. A thing that is nowhere answers null. */
export type GateWorld = {
  orgExists(orgId: string): Maybe<boolean>;
  botOrg(slug: string): Maybe<string | null>;
  roomOrg(roomId: string): Maybe<string | null>;
  /**
   * (stage 2.5) The channel a discussion was opened from, or null for a room that is not one. A discussion is a room of its own, so a
   * person is never "given" it; they may open it when they may open its channel, in the same organization.
   */
  roomParent?(roomId: string): Maybe<string | null>;
  /** The organization of the bot whose T3 project this is. */
  projectOrg(projectId: string): Maybe<string | null>;
  /** The organization of the bot or room a conversation belongs to (its id, with or without its `%3A`). */
  threadOrg(threadId: string): Maybe<string | null>;
  vaultItemOrg(itemId: string): Maybe<string | null>;
  /**
   * Whether the organization has an Executor of its own. One that uses the first organization's (the server owner's) or
   * shares it reaches the owner's Executor, which no person manages.
   */
  ownsExecutor(orgId: string): Maybe<boolean>;
  /**
   * (stage 3) The organization and the one person a private chat belongs to; null for a chat that isn't there. Without it no person
   * reaches a private chat. A chat is the person's alone: the gate lets in only them for `dm.use`, whatever their role.
   */
  dmChat?(chatId: string): Maybe<{ orgId: string; personId: string } | null>;
  /**
   * (stage 4) The rooms a bot is in, and the bot a conversation is one of: what a custom role whose scope names only some bots
   * or rooms is held to. Without them such a role reaches neither.
   */
  botRooms?(slug: string): Maybe<readonly string[]>;
  threadBot?(threadId: string): Maybe<string | null>;
  /** The room a conversation is a member's in, or null for a bot's own: a custom role that doesn't read the room has neither. */
  threadRoom?(threadId: string): Maybe<{ id: string; parentId?: string | null } | null>;
};

/** What a person who got in may see: the organizations their role allows the route, and the rooms they may open. */
export type GateScope = {
  principal: Extract<Principal, { kind: "person" }>;
  /** The organizations where the person's role allows what they asked, with the membership. */
  orgs: ReadonlyMap<string, Membership>;
  /** Whether the person may open this room: it is in an organization where they have a role for it, and they were given it. */
  mayOpenRoom(room: { id: string; parentId?: string | null }): Promise<boolean>;
};

export type GateVerdict =
  | { allow: true; principal: Principal | null; scope: GateScope | null }
  | { allow: false; status: 401 | 404; principal: Principal | null; reason: string };

/**
 * A room as a list holds it, for `mayOpenRoom`: its `parentId` said even when it has none, so a channel is never looked up again
 * (`roomParent` reads the rooms' file) to learn it has no parent.
 */
export const listedRoom = (room: { id: string; parentId?: string | null }) => ({
  id: room.id,
  parentId: room.parentId ?? null,
});

const SCOPES = new WeakMap<IncomingMessage, GateScope>();
const PRINCIPALS = new WeakMap<IncomingMessage, Principal>();
/** The scope the gate gave a person's request: the handler that answers a list keeps to it. Null for the server's owner. */
export const gateScopeOf = (req: IncomingMessage): GateScope | null => SCOPES.get(req) ?? null;
/** Who the gate decided a request is, when it asked. */
export const gatePrincipalOf = (req: IncomingMessage): Principal | null => PRINCIPALS.get(req) ?? null;
/** Whether the gate let this request in for a person (anyone but the server's owner). */
export const askedByPerson = (req: IncomingMessage) => gatePrincipalOf(req)?.kind === "person";
/** Whether it is the server's owner, or the gate asked nobody (one install with no accounts): never a person, a bot or nobody known. */
export const askedByOwner = (req: IncomingMessage) => {
  const principal = gatePrincipalOf(req);
  return principal === null || principal.kind === "server-owner";
};
/**
 * (#306, owner's decision) What a person is told when a change would let a bot do more on its own than it may now: Full
 * access, an "Always allow" rule, removing a "Never" rule, Executor's automatic approval. Only the server's owner gives a bot
 * more freedom; a person (even an organization's owner) only takes it away. Nothing is saved.
 */
export const MORE_ACCESS_REFUSED = {
  error: "Only the server's owner can let a bot do more by itself.",
  code: "server-owner-only",
} as const;

const word = (segment: string) => (/^[a-z][a-z0-9-]{0,31}$/i.test(segment) ? segment : ":id");
/** A path without what could be a secret in it: the first two words, then a placeholder per segment. */
export function pathPattern(pathname: string): string {
  const [, first = "", second = "", ...rest] = pathname.split("/");
  return ["", word(first), ...(second ? [word(second)] : []), ...rest.map(() => ":id")].join("/");
}

const READS = new Set(["GET", "HEAD"]);

const no = (status: 401 | 404, principal: Principal | null, reason: string): GateVerdict => ({
  allow: false,
  status,
  principal,
  reason,
});

/** The value a request names a thing by, or null. */
function named(about: Exclude<Subject, { of: "unscoped" | "list" }>, req: IncomingMessage, url: URL): string | null {
  let value: string | null | undefined;
  if (about.from === "path") {
    value = SUBJECT_PATHS[about.of as keyof typeof SUBJECT_PATHS]?.exec(url.pathname)?.[1];
    // A path is read by the handler decoded: a name that changes when decoded is two different names.
    if (value && about.of !== "thread" && value.includes("%")) return null;
  } else if (about.from === "query") value = url.searchParams.get(about.name);
  else {
    const header = req.headers[about.name];
    value = typeof header === "string" ? header : null;
  }
  return value && SUBJECT_SHAPES[about.of].test(value) ? value : null;
}

/** Whether the membership's role has the action's permission at all, for some room or bot when it has a scope. */
const mayDo = (membership: Membership, action: OrgAction) => {
  const needs = ACTION_PERMISSION[action];
  return needs === null || needs.some((perm) => can(membership, perm));
};

/**
 * The person's membership in an organization, when their role allows `action`. Held twice, the lower role counts: a person
 * is never more than the least they were made.
 */
function allowed(principal: Extract<Principal, { kind: "person" }>, orgId: string, action: OrgAction) {
  const held = principal.memberships
    .filter((membership) => membership.orgId === orgId)
    .toSorted((a, b) => roleRank(a.role) - roleRank(b.role))[0];
  return held && mayDo(held, action) ? held : undefined;
}

export function createGate({
  resolve,
  world,
  log = (line) => console.warn(line),
  now = () => Date.now(),
}: {
  resolve: PrincipalResolver;
  world: GateWorld;
  log?: (line: string) => void;
  now?: () => number;
}) {
  const logged = new Map<string, number>();
  /** One line for each refused kind of request, a minute apart: a scan of paths doesn't fill the log. */
  function refused(method: string, pathname: string) {
    const line = `gate: refused ${method} ${pathPattern(pathname)}`;
    const at = now();
    if (at - (logged.get(line) ?? -Infinity) < 60_000) return;
    if (logged.size > 200) logged.clear();
    logged.set(line, at);
    log(line);
  }

  async function principalOf(req: IncomingMessage): Promise<Principal> {
    try {
      const principal = await resolve(req);
      PRINCIPALS.set(req, principal);
      return principal;
    } catch {
      return { kind: "anonymous" }; // who asks can't be told: nobody
    }
  }

  /** Whether the membership has `perm` in a room: for the room, or for the channel a discussion of it was opened from. */
  async function inRoom(
    membership: Membership,
    perm: Perm,
    orgId: string,
    roomId: string,
    parentId?: string | null,
  ): Promise<boolean> {
    if (can(membership, perm, roomId)) return true;
    const parent = parentId === undefined ? ((await world.roomParent?.(roomId)) ?? null) : parentId;
    return Boolean(parent && (await world.roomOrg(parent)) === orgId && can(membership, perm, parent));
  }

  /** Why a person with the action's permission still can't have this thing, outside their role's scope; null when they can. */
  async function outOfScope(
    membership: Membership,
    action: OrgAction,
    orgId: string,
    of: Exclude<Subject, { of: "unscoped" | "list" }>["of"],
    value: string,
  ): Promise<string | null> {
    if (of === "room") {
      if (!(await inRoom(membership, "rooms.read", orgId, value))) return "a room the person was not given";
      const needs = ACTION_PERMISSION[action] ?? [];
      const ofRooms = needs.filter((perm) => perm.startsWith("rooms."));
      for (const perm of ofRooms) if (await inRoom(membership, perm, orgId, value)) return null;
      return ofRooms.length ? `a room where the role can't ${action}` : null;
    }
    // A built-in role's scope over bots is all of them or none, which the permission itself already said.
    if (!membership.custom) return null;
    if (action === "bot.avatar") {
      // A face is seen wherever the bot is: in a room they read, or a bot they talk alone with or manage.
      if (can(membership, "bots.private", value) || can(membership, "bots.manage", value)) return null;
      const rooms = (await world.botRooms?.(value)) ?? [];
      return rooms.some((room) => can(membership, "rooms.read", room)) ? null : "a bot outside the role";
    }
    // The list of the bots a role manages names none: its handler keeps to them (role-bots.mts).
    if (action === "bot.list") return null;
    // Deleting a bot is held to the scope of `bots.delete`, the rest of a bot's actions to that of `bots.manage`.
    const botPerm = ACTION_PERMISSION[action]?.includes("bots.delete") ? "bots.delete" : "bots.manage";
    const ofBots = ACTION_PERMISSION[action]?.includes(botPerm) || (action === "vault.manage" && of === "bot");
    if (!ofBots) return null;
    if (of === "bot") return can(membership, botPerm, value) ? null : "a bot outside the role";
    if (of === "thread") {
      const room = await world.threadRoom?.(value);
      if (room && !(await inRoom(membership, "rooms.read", orgId, room.id, room.parentId ?? null)))
        return "a conversation of a room the role doesn't read";
    }
    if (isAll(effectivePermissions(membership).bots.manage)) return null;
    const slug = of === "thread" ? await world.threadBot?.(value) : null;
    return slug && can(membership, "bots.manage", slug) ? null : "not a bot of the role's";
  }

  /** The organization a thing is in, or null when it is nowhere. */
  async function orgOfThing(
    about: Exclude<Subject, { of: "unscoped" | "list" }>,
    value: string,
  ): Promise<string | null> {
    switch (about.of) {
      case "dm":
        return (await world.dmChat?.(value))?.orgId ?? null;
      case "org":
        return (await world.orgExists(value)) ? value : null;
      case "bot":
        return world.botOrg(value);
      case "room":
        return world.roomOrg(value);
      case "project":
        return world.projectOrg(value);
      case "thread":
        return world.threadOrg(value);
      case "vault-item":
        return world.vaultItemOrg(value);
    }
  }

  async function personVerdict(
    principal: Extract<Principal, { kind: "person" }>,
    req: IncomingMessage,
    url: URL,
    ask: OrgAsk,
    rule: { action: OrgAction; about: Subject },
  ): Promise<GateVerdict> {
    const { action, about } = rule;
    const orgs = new Map(
      principal.memberships
        .filter((membership) => allowed(principal, membership.orgId, action))
        .map((membership) => [membership.orgId, allowed(principal, membership.orgId, action)!] as const),
    );
    const scope: GateScope = {
      principal,
      orgs,
      async mayOpenRoom(room) {
        const org = await world.roomOrg(room.id);
        const membership = org ? orgs.get(org) : undefined;
        return Boolean(
          org &&
          membership &&
          (await world.orgExists(org)) &&
          (await inRoom(membership, "rooms.read", org, room.id, room.parentId)),
        );
      },
    };
    if (about.of === "unscoped") return no(404, principal, `${action} is not kept to an organization yet`);
    if (about.of === "list") {
      if (orgs.size === 0) return no(404, principal, `no role that may ${action}`);
      SCOPES.set(req, scope);
      return { allow: true, principal, scope };
    }
    const value = named(about, req, url);
    if (!value) return no(404, principal, `${about.of} is not named`);
    const org = await orgOfThing(about, value);
    if (!org || !(await world.orgExists(org))) return no(404, principal, `${about.of} is nowhere`);
    const membership = orgs.get(org);
    if (!membership) return no(404, principal, `no role in the organization that may ${action}`);
    if (about.of !== "dm") {
      const beyond = await outOfScope(membership, action, org, about.of, value);
      if (beyond) return no(404, principal, beyond);
    } else if (action === "dm.approve" && !isAll(effectivePermissions(membership).rooms.approve))
      // A private chat is in no room: only who approves everywhere answers what its bot asks.
      return no(404, principal, "a role that doesn't approve everywhere");
    // (stage 3) A private chat is its person's alone: not an admin's, not the organization's owner's. Answering an approval it raised
    // (`dm.approve`) is the admins', and is the only thing here that is not.
    if (about.of === "dm" && action !== "dm.approve") {
      const chat = await world.dmChat?.(value);
      if (!chat || chat.personId !== principal.personId) return no(404, principal, "a private chat that isn't theirs");
    }
    if (action === "executor.manage" && !(await world.ownsExecutor(org)))
      return no(404, principal, "the server owner's Executor");
    SCOPES.set(req, scope);
    return { allow: true, principal, scope };
  }

  return {
    /** Decides one request (or one upgrade). Never throws: what can't be decided is refused. */
    async check(req: IncomingMessage, url: URL): Promise<GateVerdict> {
      const method = (req.method ?? "GET").toUpperCase();
      const pathname = url.pathname;
      const match = matchRequest(pathname);
      const t3 = T3_PATH.test(pathname);
      const kind = t3 ? "owner" : match.kind;
      if (kind === "public") return { allow: true, principal: null, scope: null };
      try {
        const principal = await principalOf(req);
        if (principal.kind === "server-owner") return { allow: true, principal, scope: null };
        const deny = (verdict: GateVerdict) => {
          if (!match.matched) refused(method, pathname);
          return verdict;
        };
        if (kind === "bot") {
          // The tool servers check their own bearer; a signed-in person never has one.
          return principal.kind === "person"
            ? deny(no(404, principal, "tool servers are the bots'"))
            : { allow: true, principal, scope: null };
        }
        if (kind === "self") {
          // An account's own session: the module answers for the session that asks (nobody signed in: its sign-in or 401).
          return principal.kind === "bot"
            ? deny(no(401, principal, "sign in"))
            : { allow: true, principal, scope: null };
        }
        if (kind === "owner") {
          if (principal.kind === "person") return deny(no(404, principal, "the server owner's"));
          // Nobody known: the account module answers its own sign-in and says 401 itself.
          if (!t3 && principal.kind === "anonymous" && SELF_AUTHENTICATED.test(pathname))
            return { allow: true, principal, scope: null };
          return deny(no(401, principal, "sign in"));
        }
        // org
        if (principal.kind !== "person") return no(401, principal, "sign in");
        const ask: OrgAsk = { write: !READS.has(method), pathname, method };
        return await personVerdict(principal, req, url, ask, orgRuleFor(match, ask));
      } catch {
        refused(method, pathname);
        return no(404, null, "the gate could not decide");
      }
    },
  };
}

export type Gate = ReturnType<typeof createGate>;

/** Who claims each conversation: one organization (or null, for a bot or room in none) per bot or room that claims it. */
export type ThreadClaims = ReadonlyMap<string, ReadonlyArray<string | null>>;

/**
 * The conversations bots and rooms claim: a bot its main conversation, a room the conversations its members answer in. Any
 * other conversation is nobody's here (only the server's owner).
 */
export function threadClaimsOf({
  bots,
  rooms,
  botOrg,
  roomOrg,
}: {
  bots: ReadonlyArray<{ slug: string; mainThreadId?: string | null }>;
  rooms: ReadonlyArray<{ id: string; members: ReadonlyArray<{ threadId?: string | null }> }>;
  botOrg: (slug: string) => string | null;
  roomOrg: (roomId: string) => string | null;
}): ThreadClaims {
  const claims = new Map<string, (string | null)[]>();
  const claim = (threadId: string, org: string | null) => claims.set(threadId, [...(claims.get(threadId) ?? []), org]);
  for (const bot of bots) if (bot.mainThreadId) claim(bot.mainThreadId, botOrg(bot.slug));
  for (const room of rooms)
    for (const threadId of new Set(room.members.flatMap((member) => (member.threadId ? [member.threadId] : []))))
      claim(threadId, roomOrg(room.id));
  return claims;
}

const decoded = (id: string) => {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
};
/**
 * A conversation's organization (named with or without its `%3A`): only when exactly one bot or room claims it. Two claims
 * mean one of them is wrong (a bot.json can say anything), and a claim that may be forged never opens a conversation.
 */
export function threadOrgIn(claims: ThreadClaims, id: string): string | null {
  const found = [...new Set([id, decoded(id)])].flatMap((name) => claims.get(name) ?? []);
  return found.length === 1 ? found[0]! : null;
}

/** Which bots claim each conversation, for a role that manages only some bots. */
export function threadBotsOf({
  bots,
  rooms,
}: {
  bots: ReadonlyArray<{ slug: string; mainThreadId?: string | null }>;
  rooms: ReadonlyArray<{ members: ReadonlyArray<{ slug?: string; threadId?: string | null }> }>;
}): ReadonlyMap<string, ReadonlySet<string>> {
  const claims = new Map<string, Set<string>>();
  const claim = (threadId: string, slug: string) =>
    claims.set(threadId, (claims.get(threadId) ?? new Set<string>()).add(slug));
  for (const bot of bots) if (bot.mainThreadId) claim(bot.mainThreadId, bot.slug);
  for (const room of rooms)
    for (const member of room.members) if (member.threadId && member.slug) claim(member.threadId, member.slug);
  return claims;
}

/** The one bot a conversation is of (named with or without its `%3A`), or null. */
export function threadBotIn(claims: ReadonlyMap<string, ReadonlySet<string>>, id: string): string | null {
  const found = [...new Set([id, decoded(id)])].flatMap((name) => [...(claims.get(name) ?? [])]);
  return new Set(found).size === 1 ? found[0]! : null;
}

type ThreadRoom = { id: string; parentId: string | null };
/** The room each member's conversation is in, those of members that left included. */
export function threadRoomsOf(
  rooms: ReadonlyArray<{
    id: string;
    parentId?: string | null;
    members: ReadonlyArray<{ threadId?: string | null }>;
    formerMembers?: ReadonlyArray<{ threadId?: string | null }>;
  }>,
): ReadonlyMap<string, ThreadRoom> {
  const found = new Map<string, ThreadRoom>();
  for (const room of rooms)
    for (const member of [...(room.formerMembers ?? []), ...room.members])
      if (member.threadId) found.set(member.threadId, { id: room.id, parentId: room.parentId ?? null });
  return found;
}
/** The room a conversation (named with or without its `%3A`) is in, or null. */
export const threadRoomIn = (rooms: ReadonlyMap<string, ThreadRoom>, id: string): ThreadRoom | null =>
  rooms.get(id) ?? rooms.get(decoded(id)) ?? null;
/** Whether a role reads a room, or the channel a discussion of it was opened from. */
export const readsRoom = (membership: Membership, room: ThreadRoom): boolean =>
  can(membership, "rooms.read", room.id) || (room.parentId !== null && can(membership, "rooms.read", room.parentId));

/**
 * Which chats a person's request may see: those of a conversation in an organization the gate's scope names, and, for a custom
 * role, of a bot it manages and (a room's) in a room it reads.
 */
export const chatsInScope =
  (
    scope: GateScope,
    claims: ThreadClaims,
    bots?: ReadonlyMap<string, ReadonlySet<string>>,
    rooms?: ReadonlyMap<string, ThreadRoom>,
  ) =>
  (threadId: string): boolean => {
    const org = threadOrgIn(claims, threadId);
    const membership = org === null ? undefined : scope.orgs.get(org);
    if (!membership) return false;
    if (!membership.custom) return true;
    const room = rooms ? threadRoomIn(rooms, threadId) : null;
    if (room && !readsRoom(membership, room)) return false;
    if (isAll(effectivePermissions(membership).bots.manage)) return true;
    const slug = bots ? threadBotIn(bots, threadId) : null;
    return slug !== null && can(membership, "bots.manage", slug);
  };

/**
 * What a person's event stream hears: only `rooms`, and only when a room they may open changed (or one was given or taken
 * from them). The rooms' file says nothing of which room changed, so each event is checked against what the stream last saw.
 */
export async function personRoomEvents<Room extends { id: string; parentId?: string | null }>(
  scope: GateScope,
  listRooms: () => Promise<readonly Room[]>,
): Promise<(event: string) => Promise<boolean>> {
  const look = async () => {
    const mine: Room[] = [];
    for (const room of await listRooms()) if (await scope.mayOpenRoom(listedRoom(room))) mine.push(room);
    return JSON.stringify(mine);
  };
  let seen = await look();
  return async (event) => {
    if (event !== "rooms") return false;
    const current = await look();
    if (current === seen) return false;
    seen = current;
    return true;
  };
}
