// What a role of an organization may do (organizations stage 4, custom roles), for the gateway and the app. A permission is a
// switch per resource; the ones about rooms and bots carry a scope (all, or only these). The four built-in roles are fixed sets
// of the same permissions, equal to what each could do before there were custom roles; a custom role is a set of its own.
//
// What no role can be given has no key here: full access and approve-everything, T3, other machines, updates and everything
// that is the server owner's. A request that names one is refused (`parsePermissions`), never ignored.

/** All of them, or only these (room ids for `rooms.*`, bot slugs for `bots.*`). */
export type Scope = { all: true } | { only: string[] };

export type Permissions = {
  /** `post` and `approve` are never wider than `read`. */
  rooms: { read: Scope | null; post: Scope | null; approve: Scope | null };
  /** `delete` (deleting or releasing a bot) is never wider than `manage`; managing alone deletes nothing. */
  bots: { private: Scope | null; manage: Scope | null; delete: Scope | null };
  org: {
    usage: boolean;
    usageLimits: boolean;
    vault: boolean;
    connectors: boolean;
    people: boolean;
    routines: boolean;
    log: boolean;
    settings: boolean;
    deleteOrg: boolean;
    manageAdmins: boolean;
  };
};

export const BUILT_IN_ROLES = ["visitor", "member", "admin", "owner"] as const;
export type BuiltInRole = (typeof BUILT_IN_ROLES)[number];
export const isBuiltInRole = (value: unknown): value is BuiltInRole =>
  (BUILT_IN_ROLES as readonly unknown[]).includes(value);

export type RoleDef = {
  /** A built-in role's id is its name; a custom role's is a random UUID. */
  id: string;
  orgId: string;
  name: string;
  /** A palette name or `#rrggbb` (shared/avatar-color.mts). */
  color: string;
  builtIn: BuiltInRole | null;
  permissions: Permissions;
};

export const CUSTOM_ROLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ROLE_NAME_MAX = 40;
export const MAX_ROLES = 50;
export const MAX_SCOPE = 200;

export const ORG_PERMS = [
  "usage",
  "usageLimits",
  "vault",
  "connectors",
  "people",
  "routines",
  "log",
  "settings",
  "deleteOrg",
  "manageAdmins",
] as const satisfies ReadonlyArray<keyof Permissions["org"]>;
export const SCOPED_PERMS = [
  "rooms.read",
  "rooms.post",
  "rooms.approve",
  "bots.private",
  "bots.manage",
  "bots.delete",
] as const;
export type ScopedPerm = (typeof SCOPED_PERMS)[number];
export type Perm = ScopedPerm | `org.${(typeof ORG_PERMS)[number]}`;

const ALL: Scope = { all: true };
const nothing = (): Permissions["org"] => ({
  usage: false,
  usageLimits: false,
  vault: false,
  connectors: false,
  people: false,
  routines: false,
  log: false,
  settings: false,
  deleteOrg: false,
  manageAdmins: false,
});
export const noPermissions = (): Permissions => ({
  rooms: { read: null, post: null, approve: null },
  bots: { private: null, manage: null, delete: null },
  org: nothing(),
});

/**
 * A built-in role's permissions. A visitor's and a member's rooms are the ones given to each person (`rooms` here); a member
 * talks alone with the bots of those rooms only (private-chats.mts narrows the `all`). An admin and an owner have every room
 * and every bot, and delete bots; only an owner changes admins and deletes the organization.
 */
export function builtInPermissions(role: BuiltInRole, rooms: readonly string[] = []): Permissions {
  if (role === "visitor" || role === "member") {
    const given: Scope = { only: [...rooms] };
    return {
      rooms: { read: given, post: role === "member" ? given : null, approve: null },
      bots: { private: role === "member" ? ALL : null, manage: null, delete: null },
      org: nothing(),
    };
  }
  const org = Object.fromEntries(ORG_PERMS.map((key) => [key, true])) as Permissions["org"];
  if (role === "admin") {
    org.deleteOrg = false;
    org.manageAdmins = false;
  }
  return { rooms: { read: ALL, post: ALL, approve: ALL }, bots: { private: ALL, manage: ALL, delete: ALL }, org };
}

/** A membership as far as permissions go: a built-in role with the rooms given to the person, or a custom role's set. */
export type Held = { role: BuiltInRole; rooms?: readonly string[]; custom?: Permissions };

export const effectivePermissions = (held: Held): Permissions =>
  held.custom ?? builtInPermissions(held.role, held.rooms);

export const scopeHas = (scope: Scope | null, id: string): boolean =>
  scope !== null && ("all" in scope || scope.only.includes(id));
export const isAll = (scope: Scope | null): boolean => scope !== null && "all" in scope;

export function scopeOf(permissions: Permissions, perm: ScopedPerm): Scope | null {
  const [group, key] = perm.split(".") as ["rooms" | "bots", string];
  return (permissions[group] as Record<string, Scope | null>)[key] ?? null;
}

/** Whether the permissions allow `perm`: at all, or (a scoped one, with `resource`) for that room or bot. */
export function allows(permissions: Permissions, perm: Perm, resource?: string): boolean {
  if (perm.startsWith("org.")) return permissions.org[perm.slice(4) as keyof Permissions["org"]] === true;
  const scope = scopeOf(permissions, perm as ScopedPerm);
  return resource === undefined ? scope !== null : scopeHas(scope, resource);
}

/** Whether everything in `a` is in `b`. An `only` list that holds nothing is in anything. */
export function scopeWithin(a: Scope | null, b: Scope | null): boolean {
  if (a === null || ("only" in a && a.only.length === 0)) return true;
  if (b === null) return false;
  if ("all" in b) return true;
  return "only" in a && a.only.every((id) => b.only.includes(id));
}

/** The ceiling: whether `a` asks for nothing `b` doesn't have. */
export const permissionsWithin = (a: Permissions, b: Permissions): boolean =>
  SCOPED_PERMS.every((perm) => scopeWithin(scopeOf(a, perm), scopeOf(b, perm))) &&
  ORG_PERMS.every((key) => !a.org[key] || b.org[key]);

/** What makes a role as high as an admin's own: only who may change admins gives it, changes it or takes it away. */
export const isAdminLevel = (held: Held): boolean =>
  held.custom
    ? held.custom.org.manageAdmins || held.custom.org.deleteOrg
    : held.role === "admin" || held.role === "owner";

/** Names a request might use for what no role can have. Any other unknown name is refused too, as a bad request. */
export const NEVER_GRANTABLE = [
  "fullAccess",
  "approveAll",
  "approveEverything",
  "t3",
  "machines",
  "updates",
  "serverOwner",
] as const;

export type ParsedPermissions =
  { ok: true; permissions: Permissions } | { ok: false; code: "bad-permissions" | "never-grantable" };

class Refused extends Error {
  code: "bad-permissions" | "never-grantable";
  constructor(code: "bad-permissions" | "never-grantable" = "bad-permissions") {
    super(code);
    this.code = code;
  }
}

const SCOPE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An object with only the keys it may have; a missing one is off. */
function section(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Refused();
  for (const key of Object.keys(value)) {
    if (!keys.includes(key))
      throw new Refused((NEVER_GRANTABLE as readonly string[]).includes(key) ? "never-grantable" : "bad-permissions");
  }
  return value as Record<string, unknown>;
}

function parseScope(value: unknown): Scope | null {
  if (value === null || value === undefined) return null;
  const given = section(value, ["all", "only"]);
  if (Object.keys(given).length !== 1) throw new Refused();
  if (given.all === true) return { all: true };
  const only = given.only;
  if (!Array.isArray(only) || only.length === 0 || only.length > MAX_SCOPE) throw new Refused();
  if (!only.every((id): id is string => typeof id === "string" && SCOPE_ID.test(id))) throw new Refused();
  return { only: [...new Set(only)].toSorted() };
}

/**
 * The permissions a request asks for, or why they are refused: a name that isn't a permission, a scope that is not one, talking
 * or approving in a room that isn't read, deleting a bot that isn't managed, limits without seeing the usage. Whether the rooms and bots named are the
 * organization's is the store's to say.
 */
export function parsePermissions(value: unknown): ParsedPermissions {
  try {
    if (!value) throw new Refused();
    const top = section(value, ["rooms", "bots", "org"]);
    const rooms = section(top.rooms, ["read", "post", "approve"]);
    const bots = section(top.bots, ["private", "manage", "delete"]);
    const org = section(top.org, ORG_PERMS);
    const permissions = noPermissions();
    permissions.rooms = {
      read: parseScope(rooms.read),
      post: parseScope(rooms.post),
      approve: parseScope(rooms.approve),
    };
    // A role saved before deleting was its own permission has no `delete`: it reads as off.
    permissions.bots = {
      private: parseScope(bots.private),
      manage: parseScope(bots.manage),
      delete: parseScope(bots.delete),
    };
    for (const key of ORG_PERMS) {
      if (org[key] !== undefined && typeof org[key] !== "boolean") throw new Refused();
      permissions.org[key] = org[key] === true;
    }
    if (!scopeWithin(permissions.rooms.post, permissions.rooms.read)) throw new Refused();
    if (!scopeWithin(permissions.rooms.approve, permissions.rooms.read)) throw new Refused();
    if (!scopeWithin(permissions.bots.delete, permissions.bots.manage)) throw new Refused();
    if (permissions.org.usageLimits && !permissions.org.usage) throw new Refused();
    return { ok: true, permissions };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code };
    throw error;
  }
}

function cut(scope: Scope | null, there: (id: string) => boolean): Scope | null {
  if (scope === null || "all" in scope) return scope;
  const only = scope.only.filter(there);
  return only.length ? { only } : null;
}

/**
 * The permissions with every room and bot that is not there any more taken out; a switch left with nothing is off. `keeps`
 * says whether an id is still the organization's.
 */
export function pruneScopes(
  permissions: Permissions,
  keeps: { room: (id: string) => boolean; bot: (slug: string) => boolean },
): Permissions {
  return {
    rooms: {
      read: cut(permissions.rooms.read, keeps.room),
      post: cut(permissions.rooms.post, keeps.room),
      approve: cut(permissions.rooms.approve, keeps.room),
    },
    bots: {
      private: cut(permissions.bots.private, keeps.bot),
      manage: cut(permissions.bots.manage, keeps.bot),
      delete: cut(permissions.bots.delete, keeps.bot),
    },
    org: { ...permissions.org },
  };
}
