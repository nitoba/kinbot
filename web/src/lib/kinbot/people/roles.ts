// What the roles' screens decide, with no React (organizations stage 4, section 47 of the design): a role in plain words, the
// editor's switches and scopes, what changed between two sets of permissions, and the colours a role may have. The gateway
// decides what is allowed (server/people-rules.mts); this only shows it and keeps the editor from asking for what it refuses.
import { fmt, t } from "../../i18n.ts";
import {
  builtInPermissions,
  noPermissions,
  ORG_PERMS,
  scopeWithin,
  type BuiltInRole,
  type Permissions,
  type Scope,
} from "../../../../../shared/permissions.mts";
import type { RoleView } from "../../../../../shared/people.mts";

export const ROLE_COLORS = ["teal", "purple", "pink", "blue", "green", "orange", "amber", "red"] as const;

/** The switches of the editor, by group. `deleteOrg` has none: only the server's owner deletes an organization today. */
export const SCOPED = [
  { group: "rooms", key: "read" },
  { group: "rooms", key: "post" },
  { group: "rooms", key: "approve" },
  { group: "bots", key: "private" },
  { group: "bots", key: "manage" },
  { group: "bots", key: "delete" },
] as const;
export type ScopedKey = (typeof SCOPED)[number]["key"];
/** A switch that stays inside another: talking and approving inside reading, deleting bots inside managing them. */
export type ChildKey = "post" | "approve" | "delete";
const PARENT: Record<ChildKey, "read" | "manage"> = { post: "read", approve: "read", delete: "manage" };
export const parentOf = (key: ScopedKey): "read" | "manage" | null => (key in PARENT ? PARENT[key as ChildKey] : null);
const childrenOf = (key: ScopedKey): ChildKey[] =>
  (Object.keys(PARENT) as ChildKey[]).filter((child) => PARENT[child] === key);
export const ORG_SWITCHES = [
  "usage",
  "usageLimits",
  "vault",
  "connectors",
  "people",
  "routines",
  "log",
  "settings",
  "manageAdmins",
] as const satisfies ReadonlyArray<keyof Permissions["org"]>;
export type OrgSwitch = (typeof ORG_SWITCHES)[number];

/**
 * What the gateway already allows but a person's app has no screen for yet. The editor says "Coming soon" and turns none of them
 * on; one a role already has stays, and can be turned off. A key leaves this list with the pull request that adds its screen.
 */
export const COMING_SOON = new Set<ScopedKey | OrgSwitch>([
  "manage",
  "delete",
  "vault",
  "connectors",
  "routines",
  "settings",
]);

/** Room and bot names by id, as the roles' page has them. */
export type Names = { rooms: Readonly<Record<string, string>>; bots: Readonly<Record<string, string>> };

export type Draft = { name: string; color: string; permissions: Permissions };

const groupOf = (key: ScopedKey) => (key === "private" || key === "manage" || key === "delete" ? "bots" : "rooms");
export const scopeAt = (permissions: Permissions, key: ScopedKey): Scope | null =>
  (permissions[groupOf(key)] as Record<string, Scope | null>)[key] ?? null;
function withScope(permissions: Permissions, key: ScopedKey, scope: Scope | null): Permissions {
  const group = groupOf(key);
  return { ...permissions, [group]: { ...permissions[group], [key]: scope } };
}
const sameScope = (a: Scope | null, b: Scope | null) => scopeWithin(a, b) && scopeWithin(b, a) && !a === !b;

/** "As mesmas que lê" / "Os mesmos que gerencia": talking or approving where it reads, deleting the bots it manages. */
export const followsParent = (permissions: Permissions, key: ChildKey) =>
  scopeAt(permissions, key) !== null && sameScope(scopeAt(permissions, key), scopeAt(permissions, PARENT[key]));
export const followsRead = (permissions: Permissions, key: "post" | "approve") => followsParent(permissions, key);

/** A scope kept inside another: what a list names that isn't there goes. */
function clip(scope: Scope | null, within: Scope | null): Scope | null {
  if (scope === null || within === null) return null;
  if ("all" in within) return scope;
  if ("all" in scope) return { only: [...within.only] };
  return { only: scope.only.filter((id) => within.only.includes(id)) };
}

/**
 * A new scope for a switch. Reading less takes talking and approving down with it, managing fewer bots deleting them; "the
 * same as read" (or as managed) stays the same.
 */
export function setScope(permissions: Permissions, key: ScopedKey, scope: Scope | null): Permissions {
  const parent = parentOf(key);
  if (parent) return withScope(permissions, key, clip(scope, scopeAt(permissions, parent)));
  let next = withScope(permissions, key, scope);
  for (const child of childrenOf(key)) {
    if (scopeAt(permissions, child) === null) continue;
    next = withScope(next, child, followsParent(permissions, child) ? scope : clip(scopeAt(permissions, child), scope));
  }
  return next;
}

/** A switch turned on starts with nothing picked (the rooms or bots are chosen next), talking and approving where it reads. */
export function setSwitch(permissions: Permissions, key: ScopedKey, on: boolean, mine: Permissions): Permissions {
  if (!on) return setScope(permissions, key, null);
  const reach = scopeAt(mine, key);
  if (reach === null) return permissions;
  const fresh: Scope = { only: [] };
  const parent = parentOf(key);
  if (!parent) return setScope(permissions, key, fresh);
  const above = scopeAt(permissions, parent);
  const base = above ? permissions : setScope(permissions, parent, fresh);
  return withScope(base, key, clip(above ?? fresh, reach) ?? fresh);
}

export function setOrg(permissions: Permissions, key: OrgSwitch, on: boolean): Permissions {
  const org = { ...permissions.org, [key]: on };
  // Setting limits takes seeing the use they limit.
  if (key === "usageLimits" && on) org.usage = true;
  if (key === "usage" && !on) org.usageLimits = false;
  return { ...permissions, org };
}

/** Whether the one editing has it, so may give it. */
export const hasSwitch = (mine: Permissions, key: OrgSwitch) => mine.org[key];

/** What the draft takes from a role to start with, never beyond what the one making it has. */
export function draftFrom(role: RoleView | null, mine: Permissions, name: string): Draft {
  let source = noPermissions();
  if (role?.builtIn === "visitor" || role?.builtIn === "member") {
    // Their rooms are each person's: a role of one's own names them, so they start to be picked.
    const none: Scope = { only: [] };
    source = builtInPermissions(role.builtIn as BuiltInRole);
    source.rooms = { read: none, post: role.builtIn === "member" ? none : null, approve: null };
    source.bots = { private: role.builtIn === "member" ? none : null, manage: null, delete: null };
  } else if (role) source = structuredClone(role.permissions);
  let next = noPermissions();
  for (const { key } of SCOPED) next = withScope(next, key, clip(scopeAt(source, key), scopeAt(mine, key)));
  for (const key of ORG_PERMS) next.org[key] = source.org[key] && mine.org[key];
  next.org.deleteOrg = false;
  for (const { key } of SCOPED) if (COMING_SOON.has(key)) next = withScope(next, key, null);
  for (const key of ORG_SWITCHES) if (COMING_SOON.has(key)) next.org[key] = false;
  return { name, color: role && !role.builtIn ? role.color : ROLE_COLORS[0], permissions: next };
}

export const draftOf = (role: RoleView): Draft => ({
  name: role.name,
  color: role.color,
  permissions: structuredClone(role.permissions),
});

/** A switch on with nothing picked: the gateway would refuse it. */
export const unpicked = (permissions: Permissions): ScopedKey[] =>
  SCOPED.map(({ key }) => key).filter((key) => {
    const scope = scopeAt(permissions, key);
    return scope !== null && "only" in scope && scope.only.length === 0;
  });
export const draftReady = (draft: Draft) => draft.name.trim().length > 0 && unpicked(draft.permissions).length === 0;
export const sameDraft = (a: Draft, b: Draft) =>
  a.name === b.name && a.color === b.color && JSON.stringify(a.permissions) === JSON.stringify(b.permissions);

/** Of one field: what was saved meanwhile, unless I changed it from what I loaded. */
const pick = <T>(was: T, set: T, saved: T) => (JSON.stringify(was) === JSON.stringify(set) ? saved : set);

/**
 * My unsaved changes over what someone else saved since I loaded it (`base`): what I changed stays as I set it, the rest is
 * theirs, so saving doesn't undo their work. Talking and approving stay inside reading.
 */
export function mergeDraft(base: Draft, mine: Draft, theirs: Draft): Draft {
  let permissions = noPermissions();
  for (const { key } of SCOPED) {
    const scope = pick(
      scopeAt(base.permissions, key),
      scopeAt(mine.permissions, key),
      scopeAt(theirs.permissions, key),
    );
    permissions = setScope(permissions, key, scope);
  }
  for (const key of ORG_PERMS)
    permissions.org[key] = pick(base.permissions.org[key], mine.permissions.org[key], theirs.permissions.org[key]);
  if (permissions.org.usageLimits) permissions.org.usage = true;
  return {
    name: pick(base.name, mine.name, theirs.name),
    color: pick(base.color, mine.color, theirs.color),
    permissions,
  };
}

// ---------- words ----------

export const roleLabel = (role: { builtIn?: string | null; id?: string; name: string }) =>
  role.builtIn ? t(`people.role.${role.builtIn}` as "people.role.member") : role.name;

/** "Financeiro e Fechamento", "todas as salas", or how many when the names aren't known here. */
export function scopeNames(scope: Scope, kind: "rooms" | "bots", names: Names): string {
  if ("all" in scope) return t(kind === "rooms" ? "roles.rooms.all" : "roles.bots.all");
  const known = scope.only.map((id) => names[kind][id]).filter((name): name is string => !!name);
  if (known.length < scope.only.length || known.length === 0)
    return t(kind === "rooms" ? "roles.rooms.count" : "roles.bots.count", { count: scope.only.length });
  return fmt.list(known);
}

const picked = (scope: Scope | null): scope is Scope => scope !== null && !("only" in scope && scope.only.length === 0);

/** What a set of permissions lets someone do, one phrase per thing. */
export function phrases(permissions: Permissions, names: Names): string[] {
  const { rooms, bots, org } = permissions;
  const out: string[] = [];
  const room = (scope: Scope) => ({ rooms: scopeNames(scope, "rooms", names) });
  const bot = (scope: Scope) => ({ bots: scopeNames(scope, "bots", names) });
  if (picked(rooms.read) && picked(rooms.post) && sameScope(rooms.read, rooms.post))
    out.push(t("roles.can.readPost", room(rooms.read)));
  else {
    if (picked(rooms.read)) out.push(t("roles.can.read", room(rooms.read)));
    if (picked(rooms.post)) out.push(t("roles.can.post", room(rooms.post)));
  }
  if (picked(rooms.approve)) out.push(t("roles.can.approve", room(rooms.approve)));
  if (picked(bots.private)) out.push(t("roles.can.private", bot(bots.private)));
  if (picked(bots.manage)) out.push(t("roles.can.manage", bot(bots.manage)));
  if (picked(bots.delete)) out.push(t("roles.can.delete", bot(bots.delete)));
  for (const key of ORG_SWITCHES) if (org[key]) out.push(t(`roles.can.${key}` as "roles.can.usage"));
  return out;
}

const upper = (text: string) => (text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text);

/** A role's line in the lists: the built-in ones have their own words. */
export function summaryOf(role: Pick<RoleView, "builtIn" | "permissions">, names: Names): string {
  if (role.builtIn) return t(`roles.summary.${role.builtIn}` as "roles.summary.member");
  const parts = phrases(role.permissions, names);
  return parts.length ? upper(parts.join(" · ")) : t("roles.summary.nothing");
}

/** What `a` allows that `b` doesn't. */
function minus(a: Permissions, b: Permissions): Permissions {
  let next = noPermissions();
  for (const { key } of SCOPED) {
    const has = scopeAt(a, key);
    const had = scopeAt(b, key);
    let left: Scope | null = has;
    if (has === null || (had !== null && "all" in had)) left = null;
    else if ("only" in has && had !== null && "only" in had) {
      const only = has.only.filter((id) => !had.only.includes(id));
      left = only.length ? { only } : null;
    }
    next = withScope(next, key, left);
  }
  for (const key of ORG_PERMS) next.org[key] = a.org[key] && !b.org[key];
  return next;
}

/** What `after` allows that `before` didn't, and what it doesn't any more: each as phrases. */
export function permissionChanges(before: Permissions, after: Permissions, names: Names) {
  return { gained: phrases(minus(after, before), names), lost: phrases(minus(before, after), names) };
}
