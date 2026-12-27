// Every path the gateway names, and who it is for (#306). The gateway answers `/api`, `/t3`, `/mcp`, `/oauth`, `/go` and
// `/welcome` in many modules, as `p === "..."`, `router.get(...)`, a regex or a `new RegExp(`...`)`; route-classes.test.mts
// reads them all from the code and fails when one is missing here, or when a row here no longer is in the code. A new route
// is then classified before it ships, and stage 2 opens to people only what is `org` (deny by default: everything else stays
// the server owner's). `requestClass` answers for a request's path, for stage 2's gatekeeper.
//
// A row's key is the literal as the code writes it: the path of a string, the regex itself, or a template's text. A prefix
// (`"/api/vault/"`) stands for the routes under it that its module matches by the rest of the path.
import { PAUSE_ROUTE, PAUSES_ROUTE } from "./bot-pause-gate.mts";
import { END_ROUTE, ENDS_ROUTE } from "./routine-end.mts";
import { PEOPLE_ROUTES, peopleAction } from "./people-route-classes.mts";
import { PRIVATE_CHAT_ROUTES } from "./private-chat-route-classes.mts";
import { ROLE_ROUTES } from "./role-route-classes.mts";
import { PEOPLE_ACTIONS, type PeopleAction } from "./people-rules.mts";
import type { OrgRole } from "./principal.mts";
import type { Perm } from "../shared/permissions.mts";
import { NAME, PROJECT } from "./routes/mcp.mts";

/**
 * `public`: answered before any sign-in (the health check, signing in, a webhook's or a cluster peer's own token).
 * `bot`: the bots' own tool servers, local callers with a bot's or a session's token only.
 * `self`: a signed-in account's own session (its sign-out, password, two steps, devices): the server's owner and every person,
 *   each for themselves only (the account module answers for the session that asks); nobody signed in gets the module's own
 *   401 or sign-in; a bot never.
 * `owner`: the server's owner only: the machine, its access, updates, other machines, T3 itself, the owner's access keys.
 * `org`: inside one organization; stage 2 checks the organization (and the person's role) before it answers.
 * `not-a-route`: a path the gateway asks another program for (T3, the memory service, Executor), or only checks a prefix of.
 */
export type RouteClass = "public" | "self" | "bot" | "owner" | "org" | "not-a-route";

/** A `new RegExp(`...`)` in the code: its key is the template as written, and it matches what the code builds. */
export type RouteTemplate = { template: string; pattern: RegExp };
const template = (text: string, values: Record<string, string>): RouteTemplate => ({
  template: text,
  pattern: new RegExp(
    text.replace(/\$\{(\w+)\}/g, (_, name: string) => {
      if (!(name in values)) throw new Error(`route template ${text}: no value for ${name}`);
      return values[name]!;
    }),
  ),
});

/** What a person may do in an organization: the gatekeeper (gate.mts) checks the action against the person's role there. */
export type OrgAction =
  | "room.list" // the rooms the person may open (the handler filters the list with the gate's scope)
  | "room.read"
  | "room.post" // talk in a room
  | "room.answer" // answer what a room's bots wait on: a question by who may talk there, an approval by who may approve there
  | "room.manage" // make, change and delete rooms
  | "events.listen"
  | "bot.avatar"
  | "bot.list" // (stage 4) the bots a role manages: the handler keeps the list to them
  | "bot.manage" // a bot's settings, access, export, token; making bots
  | "bot.delete" // (stage 4) deleting a bot: its own permission, inside managing it
  | "chat.manage" // a bot's own chats and conversations
  | "memory.manage"
  | "skills.manage"
  | "approvals.manage"
  | "routines.manage"
  | "vault.manage"
  | "connectors.manage"
  | "executor.manage"
  | "oauth.manage"
  | "audit.read"
  | "dashboard.manage"
  | "personal.use" // the person's own things: push, voice, themes, what's new
  | "organization.look" // (stage 4) an organization's name, colour and logo
  | "app.manage" // the app's own settings
  // (stage 3) Private chats: the person's own (a Member's, and only the chat's own person), an admin answering an approval of one, and
  // the organization's switches for them. See private-chat-route-classes.mts.
  | "dm.use"
  | "dm.approve"
  | "dm.manage"
  // People, roles and invites of the organization (people-rules.mts `PEOPLE_ACTIONS`). Who may change whose role, or remove
  // whom, is finer than a lowest role: the store checks it (an admin moves only visitors and members; only an owner, admins).
  | PeopleAction;

const RANK: Record<OrgRole, number> = { visitor: 0, member: 1, admin: 2, owner: 3 };
/** How far up the roles `role` is: a role may do what the roles below it may. */
export const roleRank = (role: OrgRole) => RANK[role];

/**
 * The lowest role that may do each action, as the proposal's role table says: a Visitor reads the rooms they were given, a
 * Member also talks in them, an Admin and the Owner manage the organization, and only the Owner changes the admins.
 */
export const ACTION_ROLE: Record<OrgAction, OrgRole> = {
  "room.list": "visitor",
  "room.read": "visitor",
  "room.post": "member",
  "room.answer": "member",
  "room.manage": "admin",
  "events.listen": "visitor",
  "bot.avatar": "visitor",
  "bot.list": "admin",
  "bot.manage": "admin",
  "bot.delete": "admin",
  "chat.manage": "admin",
  "memory.manage": "admin",
  "skills.manage": "admin",
  "approvals.manage": "admin",
  "routines.manage": "admin",
  "vault.manage": "admin",
  "connectors.manage": "admin",
  "executor.manage": "admin",
  "oauth.manage": "admin",
  "audit.read": "admin",
  "dashboard.manage": "admin",
  "personal.use": "visitor",
  "organization.look": "admin",
  "app.manage": "admin",
  "dm.use": "member",
  "dm.approve": "admin",
  "dm.manage": "admin",
  ...PEOPLE_ACTIONS,
};

/**
 * The permission each action takes from a person's role (stage 4, custom roles): any one of those listed, or null for what
 * every role of the organization may. The gate then holds a room's or bot's action to the role's scope. For the four built-in
 * roles this says the same as `ACTION_ROLE` (gate-roles.test.mts compares them).
 */
export const ACTION_PERMISSION: Record<OrgAction, readonly Perm[] | null> = {
  "room.list": null,
  "room.read": ["rooms.read"],
  "room.post": ["rooms.post"],
  "room.answer": ["rooms.post", "rooms.approve"],
  "room.manage": ["org.settings"],
  "events.listen": null,
  "bot.avatar": null,
  "bot.list": ["bots.manage"],
  "bot.manage": ["bots.manage"],
  "bot.delete": ["bots.delete"],
  "chat.manage": ["bots.manage"],
  "memory.manage": ["bots.manage"],
  "skills.manage": ["bots.manage"],
  "approvals.manage": ["bots.manage"],
  "audit.read": ["bots.manage"],
  "routines.manage": ["org.routines"],
  "vault.manage": ["org.vault"],
  "connectors.manage": ["org.connectors"],
  "executor.manage": ["org.connectors"],
  "oauth.manage": ["org.connectors"],
  "dashboard.manage": ["org.settings"],
  "personal.use": null,
  "organization.look": ["org.settings"],
  "app.manage": ["org.settings"],
  "dm.use": ["bots.private"],
  "dm.approve": ["rooms.approve"],
  "dm.manage": ["org.settings"],
  "people.read": ["org.people"],
  "people.change": ["org.people"],
  "people.remove": ["org.people"],
  "people.reset": ["org.people"],
  "invite.read": ["org.people"],
  "invite.create": ["org.people"],
  "invite.cancel": ["org.people"],
  "invite.renew": ["org.people"],
  "invite.reach": ["org.people"],
  "roles.read": ["org.people"],
  "roles.change": ["org.people"],
  "usage.read": ["org.usage"],
  "usage.limits": ["org.usageLimits"],
  "log.read": ["org.log"],
  "organization.leave": null,
};

/**
 * Which organization a request is about, and how the gate finds it. A kind of thing is found from where the request names it:
 * the path (`/api/bots/:slug`, `/api/rooms/:id`, …), a query parameter, or a header. `unscoped`: nothing in the request
 * names an organization that the route's handler keeps to, so no person gets in until it does (only the server's owner).
 * `list`: the answer is a list, which the handler filters with the gate's scope (gate.mts `gateScopeOf`).
 */
export type Subject =
  | { of: "unscoped" }
  | { of: "list" }
  | { of: "bot" | "room" | "project" | "thread" | "vault-item" | "org" | "dm"; from: "path" }
  | { of: "bot" | "thread" | "org"; from: "query"; name: string }
  | { of: "org"; from: "header"; name: string };
export type OrgRule = { action: OrgAction; about: Subject };
/** What the gate knows of a request when it asks a route's rule. */
export type OrgAsk = { write: boolean; pathname: string; method?: string };
/** A route's rule: one for everything, one for reading and one for writing, or one worked out from the request. */
export type OrgRoute = OrgRule | { read: OrgRule; write: OrgRule } | ((ask: OrgAsk) => OrgRule);

/** What a thing's id may look like, where a request names it. Anything else names nothing. */
export const SUBJECT_SHAPES = {
  bot: /^[a-z0-9][a-z0-9-]{0,62}$/,
  room: /^[A-Za-z0-9_-]{1,64}$/,
  project: /^[\w.:-]{1,200}$/,
  "vault-item": /^[\w-]{1,100}$/,
  org: /^org_[a-f0-9]{12}$/,
  thread: /^[\w:%.-]{1,900}$/,
  dm: /^dm_[a-f0-9]{10}$/,
} as const;
/** Where a path names a thing: the segment after the route's own. */
export const SUBJECT_PATHS = {
  bot: /^\/api\/bots\/([^/]+)/,
  room: /^\/api\/rooms\/([^/]+)/,
  project: /^\/api\/projects\/([^/]+)/,
  "vault-item": /^\/api\/vault\/([^/]+)/,
  org: /^\/api\/organizations\/([^/]+)/,
  thread: /^\/api\/access\/threads\/([^/]+)/,
  dm: /^\/api\/dm(?:-requests)?\/([^/]+)/,
} as const;

const unscoped = (action: OrgAction): OrgRule => ({ action, about: { of: "unscoped" } });
type Where = { from: "path" } | { from: "query"; name: string };
const ofBot = (action: OrgAction, where: Where = { from: "path" }): OrgRule => ({
  action,
  about: { of: "bot", ...where },
});
const ofVaultItem = (action: OrgAction): OrgRule => ({ action, about: { of: "vault-item", from: "path" } });
/** The organization of the tab's header, which the handler reads (`requestOrganization`). */
const inTab = (action: OrgAction): OrgRule => ({
  action,
  about: { of: "org", from: "header", name: "x-kinbot-organization" },
});
/** The organization of `?org=`, which the handler reads (`ownerScope`). */
const inQuery = (action: OrgAction): OrgRule => ({ action, about: { of: "org", from: "query", name: "org" } });
/** Reading as `read` says; anything that changes is unscoped until its handler keeps to an organization. */
const reads = (read: OrgRule): OrgRoute => ({ read, write: unscoped(read.action) });
/**
 * (stage 2.8) The person's own: their Home, their push devices, what they dismissed. The handler answers for the person who asks
 * (a device or a mark is theirs alone), so any role in any organization may; the server's owner has their own, as before.
 */
const mine: OrgRule = { action: "personal.use", about: { of: "list" } };
/**
 * (stage 2.9) What a room's bots wait on: reading it is the room's (any role that opened it); answering asks a member's role at least.
 * An approval asks an admin's, which the handler says in words (403) to the member who sees it, so the gate only keeps visitors out.
 */
const roomRequests: OrgRoute = ({ write }) => ({
  action: write ? "room.answer" : "room.read",
  about: { of: "room", from: "path" },
});
/**
 * (stage 2.7) A room's files: reading one is the room's (any role that opened it, a Visitor too); putting one in is talking (a
 * Member's). The handler keeps to the room's own files, whatever key is named.
 */
const roomFiles: OrgRoute = ({ write }) => ({
  action: write ? "room.post" : "room.read",
  about: { of: "room", from: "path" },
});
/** A room by its id: reading it, talking in it (`/messages`), or changing it. */
const roomById: OrgRoute = ({ write, pathname }) => {
  const about: Subject = { of: "room", from: "path" };
  if (!write) return { action: "room.read", about };
  return { action: pathname.endsWith("/messages") ? "room.post" : "room.manage", about };
};

/**
 * Every `org` route, and what a person needs to use it. The server's owner needs nothing (today's behaviour); a person is
 * let in only when the gate can name the organization the request is about and their role there allows the action. The key
 * of a row is its `ROUTE_CLASSES` key: route-classes.test.mts fails for an `org` row without an action.
 */
export const ORG_ROUTES: ReadonlyArray<readonly [string | RegExp | RouteTemplate, OrgRoute]> = [
  ["/api/approval-decisions", unscoped("approvals.manage")],
  ["/api/approval-notice", unscoped("approvals.manage")],
  ["/api/approval-notice/keep", unscoped("approvals.manage")],
  ["/api/approval-rules", unscoped("approvals.manage")],
  ["/api/audit", unscoped("audit.read")],
  ["/api/bot-identities", unscoped("bot.manage")],
  ["/api/bot-map", unscoped("bot.manage")],
  ["/api/bot-talk", unscoped("bot.manage")],
  ["/api/bots", unscoped("bot.manage")],
  ["/api/bots/changes", unscoped("bot.manage")],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/vault$/u, ofBot("vault.manage")], // which vault items a bot may use (#306 stage 0.3)
  ["/api/bots/changes/undo", unscoped("bot.manage")],
  [PAUSES_ROUTE, reads(mine)], // a person hears only that a bot they talk to is paused
  [PAUSE_ROUTE, ofBot("bot.manage")],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/tool-access$/u, ofBot("bot.manage")], // ("Acesso fino") what a bot may do in each app
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/tool-access\/always\/([0-9a-f-]{36})$/u, ofBot("bot.manage")],
  // A call waiting for a person: the handler shows and takes only what the one asking may approve.
  ["/api/call-approvals", mine],
  // What the bots did in apps without asking: the handler shows a person only what was done in a room they read.
  ["/api/receipts", mine],
  // What a bot remembers, its conversations, its skills, its commands and its ZIP hold what the server's owner said and did: theirs
  // alone, whoever manages the bot. A person's own chats are `/api/dm`.
  ["/api/chat-links", unscoped("chat.manage")],
  ["/api/chat-titles", unscoped("chat.manage")],
  ["/api/connectors/bots", unscoped("connectors.manage")],
  ["/api/connectors/executor-bots", unscoped("connectors.manage")],
  ["/api/dashboard", unscoped("dashboard.manage")],
  ["/api/events", reads({ action: "events.listen", about: { of: "list" } })],
  ["/api/executor", inTab("executor.manage")],
  ["/api/executor/programs", inTab("executor.manage")], // ("Acesso fino") the bots a new app would limit
  ["/api/executor/catalog", inTab("executor.manage")],
  ["/api/executor/copies", unscoped("executor.manage")],
  ["/api/executor/copies/revoked", unscoped("executor.manage")],
  ["/api/executor/install", inTab("executor.manage")],
  ["/api/executor/resolve-link", inTab("executor.manage")],
  ["/api/executor/settings", unscoped("executor.manage")],
  ["/api/executor/settings/detect", unscoped("executor.manage")],
  ["/api/helper-requests", unscoped("bot.manage")],
  ["/api/home", mine],
  ["/api/home/seen", mine],
  ["/api/instructions", unscoped("app.manage")],
  ["/api/link-preview", unscoped("personal.use")],
  ["/api/link-preview/image", unscoped("personal.use")],
  ["/api/main-bot", unscoped("app.manage")],
  ["/api/memory", unscoped("memory.manage")],
  ["/api/memory/status", unscoped("memory.manage")],
  ["/api/memory/tidy", unscoped("memory.manage")],
  ["/api/needs/dismissed", mine],
  ["/api/oauth/", unscoped("oauth.manage")],
  ["/api/oauth/needs", unscoped("oauth.manage")],
  ["/api/oauth/return-address", unscoped("oauth.manage")],
  ["/api/oauth/start", unscoped("oauth.manage")],
  ["/api/onboarding", unscoped("personal.use")],
  ["/api/phone", unscoped("app.manage")],
  ["/api/phone/test", unscoped("app.manage")],
  ["/api/projects", unscoped("app.manage")],
  ["/api/projects/", unscoped("app.manage")],
  ["/api/projects/delete", unscoped("app.manage")],
  ["/api/projects/events", unscoped("app.manage")],
  ["/api/projects/items", unscoped("app.manage")],
  ["/api/push", mine],
  ["/api/push/badge.png", mine],
  ["/api/push/key", mine],
  ["/api/push/presence", mine],
  ["/api/push/received", mine], // a person's worker says it showed a push; only the owner's counts for the phone step
  ["/api/push/subscribe", mine],
  ["/api/push/test", mine],
  ["/api/push/unsubscribe", mine],
  ["/api/room-live", reads({ action: "room.read", about: { of: "list" } })], // (stage 2.6) the rooms a person may open, as they change
  ["/api/rooms", { read: { action: "room.list", about: { of: "list" } }, write: unscoped("room.manage") }],
  ["/api/router", unscoped("app.manage")],
  ["/api/router/", unscoped("app.manage")],
  ["/api/router/resume", unscoped("app.manage")],
  ["/api/router/test", unscoped("app.manage")],
  ["/api/routine-alerts", unscoped("routines.manage")],
  ["/api/routine-alerts/", unscoped("routines.manage")],
  ["/api/routine-authors", unscoped("routines.manage")],
  ["/api/routine-authors/", unscoped("routines.manage")],
  ["/api/routine-checks", unscoped("routines.manage")],
  ["/api/routine-checks/", unscoped("routines.manage")],
  [ENDS_ROUTE, unscoped("routines.manage")],
  [END_ROUTE, unscoped("routines.manage")],
  ["/api/routine-triggers", unscoped("routines.manage")],
  ["/api/routine-triggers/", unscoped("routines.manage")],
  ["/api/routine-history", unscoped("routines.manage")],
  ["/api/routine-history/health", unscoped("routines.manage")],
  ["/api/routine-history/week", unscoped("routines.manage")],
  ["/api/routine-history/month", unscoped("routines.manage")],
  ["/api/routine-history/latest", unscoped("routines.manage")],
  ["/api/secrets/reveal", unscoped("app.manage")],
  ["/api/site-icon", unscoped("personal.use")],
  ["/api/thread-meta", unscoped("chat.manage")],
  ["/api/thread-meta/reactions", unscoped("chat.manage")],
  ["/api/thread-meta/voice-calls", unscoped("chat.manage")],
  ["/api/thread-previews", unscoped("chat.manage")],
  ["/api/to-read", unscoped("personal.use")],
  ["/api/usage/bots", unscoped("app.manage")],
  ["/api/vault", inQuery("vault.manage")],
  ["/api/vault-asks", inQuery("vault.manage")],
  ["/api/vault-asks/reset", unscoped("vault.manage")],
  ["/api/vault/", unscoped("vault.manage")],
  ["/api/vault/export.csv", inQuery("vault.manage")],
  ["/api/vault/import", inQuery("vault.manage")],
  ["/api/voice/cloud", unscoped("personal.use")],
  ["/api/voice/cloud/live", unscoped("personal.use")],
  ["/api/voice/cloud/transcribe", unscoped("personal.use")],
  ["/api/voice/service", unscoped("personal.use")],
  ["/api/voice/service/", unscoped("personal.use")],
  ["/api/voice/service/test", unscoped("personal.use")],
  ["/api/voice/service/transcribe", unscoped("personal.use")],
  ["/api/watchdog", unscoped("app.manage")],
  ["/api/whats-new", unscoped("personal.use")],
  [/^\/api\/access\/threads\/([^/]+)\/ensure$/, unscoped("chat.manage")],
  // A bot by its slug: deleting it asks its own permission (stage 4), the rest managing it.
  [/^\/api\/bots\/([^/]+)$/, ({ method }) => ofBot(method === "DELETE" ? "bot.delete" : "bot.manage")],
  [/^\/api\/bots\/([^/]+)\/access$/, ofBot("bot.manage")],
  [/^\/api\/bots\/([^/]+)\/approval-rules(?:\/([^/]+))?$/, ofBot("approvals.manage")],
  [/^\/api\/bots\/([^/]+)\/chats(?:\/([^/]+)\/(reopen|ensure))?$/, unscoped("chat.manage")],
  [
    /^\/api\/bots\/([^/]+)\/memory\/(review|settings|turn|entries)(?:\/([^/]+?)(?:\/(keep|decline|forget|restore))?)?$/u,
    unscoped("memory.manage"),
  ],
  [/^\/api\/bots\/([^/]+)\/memory\/notes(?:\/([^/]+))?$/u, unscoped("memory.manage")],
  [/^\/api\/bots\/([^/]+)\/memory\/page$/u, unscoped("memory.manage")],
  [/^\/api\/bots\/([^/]+)\/memory\/search$/u, unscoped("memory.manage")],
  [/^\/api\/bots\/([^/]+)\/skills(?:\/(updates)|\/([^/]+)(?:\/(diff))?)?$/, unscoped("skills.manage")],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/access$/u, ofBot("bot.manage")],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/avatar\.png$/, reads(ofBot("bot.avatar"))],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/avatar\/([a-f0-9]{64})\.png$/, reads(ofBot("bot.avatar"))],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/badge\.png$/, reads(ofBot("bot.avatar"))],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/evidence\/files$/, unscoped("bot.manage")],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/export$/, unscoped("bot.manage")],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/mcp-token\/revoke$/, ofBot("bot.manage")],
  [/^\/api\/bots\/[a-z0-9][a-z0-9-]{0,62}\/avatar\/([a-f0-9]{64})\.png$/, reads(ofBot("bot.avatar"))],
  [/^\/api\/dashboard\/cards\/(card_[a-z0-9]{8,16})(\/restore|\/refresh)?$/, unscoped("dashboard.manage")],
  [/^\/api\/dashboard\/tabs\/(tab_[a-z0-9]{8,16})$/, unscoped("dashboard.manage")],
  [/^\/api\/executor\/apps\/([^/]+)(?:\/(accounts|connections))?$/, inTab("executor.manage")],
  [/^\/api\/executor\/connections\/([^/]+)$/, inTab("executor.manage")],
  [/^\/api\/call-approvals\/([0-9a-f-]{36})$/u, mine],
  [/^\/api\/receipts\/(rcp_[0-9a-f]{24})\/(undo|asked)$/u, mine], // the handler takes only who may approve that there
  [/^\/api\/helper-requests\/([\w-]{1,100})\/(approve|decline)$/u, unscoped("bot.manage")],
  ["/api/tool-access/reset", unscoped("app.manage")],
  [/^\/api\/oauth\/flows\/([A-Za-z0-9_-]{1,64})$/, unscoped("oauth.manage")],
  [/^\/api\/rooms\/([A-Za-z0-9_-]{1,64})(\/messages)?$/, roomById],
  [/^\/api\/rooms\/([A-Za-z0-9_-]{1,64})\/files(?:\/([0-9a-f]{32}))?$/, roomFiles],
  // A room's project folder is the server owner's computer: the handler takes nobody else either.
  [/^\/api\/rooms\/([A-Za-z0-9_-]{1,64})\/folder\/(files|file)$/, unscoped("room.manage")],
  [/^\/api\/rooms\/([A-Za-z0-9_-]{1,64})\/requests(?:\/([\w.:-]{1,200})\/(approve|deny|answer))?$/, roomRequests],
  [/^\/api\/routine-models(?:\/([^/]+))?$/, unscoped("routines.manage")],
  [/^\/api\/skills\/(search|detail|repo|where|install|jobs\/[^/]+(?:\/cancel)?)$/, unscoped("skills.manage")],
  [/^\/api\/spend(?:\/(config)|\/caps\/([^/]+)(?:\/(continue|seen))?)?$/, unscoped("app.manage")],
  [/^\/api\/themes(?:\/([^/]+))?$/, unscoped("personal.use")],
  [/^\/api\/vault(?:\/|$)/, ofVaultItem("vault.manage")],
  [/^\/api\/vault\/([\w-]+)\/earlier$/, unscoped("vault.manage")], // what somebody wrote over: the server owner's to bring back
  [/^\/api\/vault\/([\w-]+)$/, ofVaultItem("vault.manage")],
  [/^\/api\/vault\/([\w-]{1,64})\/ask$/u, ofVaultItem("vault.manage")], // ("Acesso fino") a login that asks before each use
  // Private chats (private-chat-route-classes.mts).
  ...PRIVATE_CHAT_ROUTES,
  // The pages a custom role opens (role-route-classes.mts).
  ...ROLE_ROUTES,
  // People, roles and invites (people-route-classes.mts): the organization the path names, the action its method asks.
  ...PEOPLE_ROUTES.filter((route) => route.class === "org").map(
    (route) =>
      [
        route.pattern,
        ({ method = "", pathname }: OrgAsk): OrgRule => {
          const action = peopleAction(method, pathname);
          // A method the route doesn't answer asks for nothing a person has: only the server's owner.
          return action ? { action, about: { of: "org", from: "path" } } : unscoped("app.manage");
        },
      ] as const,
  ),
];

export const ROUTE_CLASSES: ReadonlyArray<readonly [string | RegExp | RouteTemplate, RouteClass]> = [
  // ---------- public ----------
  ["/", "public"], // the web app's files, which need no sign-in (they hold no data)
  ["/oauth/callback", "public"], // a sign-in's return page; its one-use state is the credential
  ["/welcome", "public"],
  ["/welcome/", "public"],
  [/^\/go\/([A-Za-z0-9_-]{16,64})$/u, "public"], // a chat app's one-time link; it leads to a page that asks for the sign-in
  [/^\/welcome(\/|\\|%2f|%5c)/i, "public"],
  [/^\/welcome\/(img|fonts)\/[A-Za-z0-9][A-Za-z0-9._-]*$/, "public"],
  [/^\/welcome\/?$/, "public"],
  ["/api/account/code", "public"],
  ["/api/account/link", "public"],
  ["/api/account/password/reset", "public"],
  ["/api/account/sign-in", "public"],
  // ---------- self: a signed-in account's own session ----------
  ["/api/account", "self"], // who is signed in (and, before anyone is, the sign-in it shows)
  ["/api/account/me", "self"],
  ["/api/account/usage", "self"], // a person's own use in the organizations they are in, with their limits (stage 3)
  ["/api/account/password", "self"],
  ["/api/account/sign-out", "self"],
  ["/api/account/sign-out-others", "self"],
  ["/api/account/two-steps", "self"],
  ["/api/account/two-steps/codes", "self"],
  ["/api/account/two-steps/confirm", "self"],
  [/^\/api\/account\/devices\/([0-9a-f-]{36})$/, "self"],
  ["/api/cluster/file", "public"],
  ["/api/cluster/manifest", "public"],
  ["/api/cluster/redeem", "public"],
  ["/api/health", "public"],
  ["/api/health/ready", "public"],
  ["/api/login", "public"],
  ["/api/logout", "public"],
  ["/api/session", "public"],
  [/^\/api\/(login|account|account\/(sign-in|code|password\/reset))$/, "public"],
  [/^\/api\/(login|logout|session)$/, "public"],
  [/^\/api\/webhooks\/([\w:%.-]{1,600})$/, "public"],
  // An invite's page, before there is an account: the invite's secret, in the request, is the credential.
  ...PEOPLE_ROUTES.filter((route) => route.class === "public").map((route) => [route.pattern, "public"] as const),
  // ---------- bot ----------
  ["/mcp/bot", "bot"],
  ["/mcp/executor", "bot"],
  ["/mcp/t3", "bot"],
  ["/mcp/t3/", "bot"],
  ["/mcp/t3/session", "bot"],
  ["/mcp/t3/whose", "bot"],
  [/^\/mcp\/t3\/up\/([\w.-]{1,64})$/, "bot"],
  // ---------- owner ----------
  ["/api/access", "owner"],
  ["/api/access/password", "owner"],
  ["/api/access/tailscale", "owner"],
  ["/api/access/tailscale/service", "owner"],
  ["/api/access/tunnel", "owner"],
  ["/api/account/", "owner"],
  ["/api/account/keys", "owner"],
  ["/api/adoptable-projects", "owner"],
  ["/api/bot-homes/remake", "owner"],
  ["/api/bots/adopt", "owner"],
  ["/api/bots/import", "owner"], // a bot from a file runs what the file says on this machine
  ["/api/bots/import/preview", "owner"],
  ["/api/channels", "owner"],
  ["/api/channels/", "owner"],
  ["/api/channels/telegram", "owner"],
  ["/api/channels/telegram/pair", "owner"],
  ["/api/channels/telegram/test", "owner"],
  ["/api/channels/whatsapp", "owner"],
  ["/api/channels/whatsapp/test", "owner"],
  ["/api/cluster/join", "owner"],
  ["/api/cluster/join-code", "owner"],
  ["/api/cluster/peers", "owner"],
  ["/api/cluster/status", "owner"],
  ["/api/cluster/sync", "owner"],
  ["/api/config", "owner"],
  ["/api/dev-servers", "owner"],
  ["/api/handoff/adopt", "owner"],
  ["/api/handoff/cancel", "owner"],
  ["/api/handoff/options", "owner"],
  ["/api/handoff/start", "owner"],
  ["/api/isolation", "owner"],
  ["/api/isolation/criteria", "owner"],
  ["/api/isolation/rotation", "owner"],
  ["/api/isolation/sessions", "owner"],
  ["/api/isolation/sessions/restart", "owner"],
  ["/api/keep-awake", "owner"],
  ["/api/machines", "owner"],
  ["/api/machines/auto-pair", "owner"],
  ["/api/mcp", "owner"],
  ["/api/mcp/", "owner"],
  ["/api/mcp/gateway", "owner"],
  ["/api/mcp/import", "owner"],
  ["/api/mcp/import/sources", "owner"],
  ["/api/mcp/probe", "owner"],
  ["/api/mcp/sync", "owner"],
  ["/api/mcp/verify", "owner"],
  ["/api/preview-stream/control/ws", "owner"],
  ["/api/preview-stream/download", "owner"],
  ["/api/preview-stream/upload", "owner"],
  ["/api/preview-stream/ws", "owner"],
  ["/api/preview/clear-profile", "owner"],
  ["/api/profile-connections", "owner"],
  ["/api/profiles", "owner"],
  ["/api/settings", "owner"],
  // The owner's own skills of Claude Code and Codex, on this computer: nobody else's to see or copy.
  ["/api/computer-skills", "owner"],
  ["/api/computer-skills/review", "owner"],
  ["/api/computer-skills/copy", "owner"],
  ["/api/computer-skills/compare", "owner"],
  ["/api/computer-skills/changes", "owner"],
  ["/api/computer-skills/change", "owner"],
  ["/api/computer-skills/keep", "owner"],
  ["/api/skill-offers", "owner"], // what a bot offers to learn is the server owner's alone, whoever manages the bot
  ["/api/skill-offers/settings", "owner"],
  [/^\/api\/skill-offers\/([0-9a-f-]{36})(?:\/(accept|decline|reopen|undo))?$/u, "owner"],
  ["/api/system", "owner"],
  ["/api/system/auto-update", "owner"],
  ["/api/system/update", "owner"],
  ["/api/system/update-notice", "owner"],
  ["/api/telemetry", "owner"],
  ["/api/telemetry/preview", "owner"],
  ["/api/telemetry/reset-id", "owner"],
  ["/api/thread-link", "owner"],
  ["/api/usage/accounts", "owner"],
  ["/api/voice/disk", "owner"],
  ["/t3/", "owner"],
  ["/t3/environments/", "owner"],
  [/^\/api\/access\/(tailscale|tunnel)$/, "owner"],
  [/^\/api\/account\/keys\/([0-9a-f]{12})$/, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/containers$/u, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/failover$/, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/home$/u, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/release$/, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/snapshot$/, "owner"],
  [/^\/api\/health\/(?:(report)|checks\/([^/]+)|actions\/([^/]+))$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/auto-pair$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/pair$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/threads\/([\w:%.-]{1,900})(\/messages)?$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/threads\/([\w:%.-]{1,900})\/stream$/, "owner"],
  [/^\/api\/mcp\/gateway\/(start|complete|sign-out)$/, "owner"],
  [/^\/api\/mcp\/machines\/([a-zA-Z0-9_-]{1,128})$/, "owner"],
  [/^\/api\/mcp\/sign-in\/(start|complete|check)$/, "owner"],
  [template("^/api/mcp/projects/${PROJECT}/effective$", { PROJECT }), "owner"],
  [template("^/api/mcp/projects/${PROJECT}/servers/${NAME}$", { PROJECT, NAME }), "owner"],
  [template("^/api/mcp/servers/${NAME}$", { NAME }), "owner"],
  // The part of a bot's memory only the owner's own conversations hear: a person's request is answered as any path there isn't.
  [/^\/api\/own-memory-hints\/([^/]+)$/u, "owner"],
  [/^\/api\/own-memory\/([^/]+)\/(sides|split|start)$/u, "owner"],
  [/^\/api\/plan-usage$/, "owner"],
  [/^\/api\/reserve(?:\/threads\/([^/]+)\/(ready|back|cancel|resume)|\/routines\/([^/]+)\/ready)?$/, "owner"],
  [/^\/api\/cut-answers\/([^/]{1,300})(?:\/(go-on|leave|take-back))?$/, "owner"],
  [/^\/api\/rooms\/([^/]{1,80})\/(?:work\/([\w-]{1,80})(\/stop)?|turns\/([\w-]{1,80})\/resume)$/u, "owner"], // what a command writes may be anything of the computer's
  [/^\/api\/profiles(?:\/([a-z][a-z0-9-]{0,31})(?:\/(restart|open))?)?$/, "owner"],
  [/^\/api\/providers(?:\/(events)|\/([^/]+)(?:\/(install|sign-in|sign-in\/code|sign-out|turn-on))?)?$/, "owner"],
  [/^\/t3\/(environments\/[^/]+\/)?api\/assets\/[^/.]+\.[^/.]+\/./, "owner"],
  [/^\/t3\/environments\/([a-zA-Z0-9_-]{1,128})(\/.*)$/, "owner"],
  ["/api/organizations", "owner"],
  ["/api/organizations/", "owner"],
  ["/api/organizations/current", "owner"],
  [/^\/api\/organizations\/(org_[a-f0-9]{12})$/, "owner"],
  [/^\/api\/organizations\/(org_[a-f0-9]{12})\/logo$/, "owner"],
  [/^\/api\/organizations\/(org_[a-f0-9]{12})\/connections$/, "owner"], // its AI account, Executor and MCP servers
  [/^\/api\/profile-moves$/u, "owner"], // a profile (beta) moved into a new organization
  [/^\/api\/profile-moves\/([a-z][a-z0-9-]{0,31})$/u, "owner"],
  [/^\/api\/profile-moves\/([a-z][a-z0-9-]{0,31})\/(resume|undo)$/u, "owner"],
  // ---------- org: the rows of ORG_ROUTES ----------
  ...ORG_ROUTES.map(([pattern]) => [pattern, "org"] as const),
  // ---------- not a route ----------
  ["/api/", "not-a-route"],
  ["/api/auth/websocket-ticket/rpc", "not-a-route"],
  ["/api/context", "not-a-route"],
  ["/api/orchestration/", "not-a-route"],
  ["/api/v1/search", "not-a-route"],
  ["/mcp", "not-a-route"],
  ["/oauth/mcp/approval", "not-a-route"], // T3's own sign-in, asked by t3-mcp.mts
  ["/oauth/mcp/decision", "not-a-route"],
  ["/oauth/mcp/register", "not-a-route"],
  ["/oauth/mcp/token", "not-a-route"],
  ["/oauth/token", "not-a-route"], // another machine's T3, asked when pairing
  ["/ws", "not-a-route"], // T3's own socket, behind /t3/
];

/**
 * Requests a code row is too wide for: the skills route matches installing with searching, and installing runs code on the
 * machine (so does following and cancelling an install's job). Each one is checked to fall under a code row.
 */
export const REQUEST_REFINEMENTS: ReadonlyArray<readonly [RegExp, RouteClass]> = [
  [/^\/api\/skills\/install$/, "owner"],
  [/^\/api\/skills\/jobs\/[^/]+(?:\/cancel)?$/, "owner"],
];

const patternOf = (pattern: string | RegExp | RouteTemplate) =>
  typeof pattern === "string" || pattern instanceof RegExp ? pattern : pattern.pattern;
/** Where the gateway's own routes are; a path outside them is one of the web app's files. */
const GATEWAY_PATH = /^\/(api|t3|oauth|go)(\/|$)|^\/mcp(\/|$)|^\/welcome(\/|\\|%2f|%5c|$)/i;
/** Most open to most closed: when two patterns that disagree match a request, the closed one wins. */
const STRICTNESS: ReadonlyArray<RouteClass> = ["public", "self", "org", "bot", "owner"];

/** The key a row has: a string's path, the regex as the code writes it, or a template's text between backticks. */
export const routeKey = (pattern: string | RegExp | RouteTemplate) =>
  typeof pattern === "string" ? pattern : pattern instanceof RegExp ? String(pattern) : `\`${pattern.template}\``;

/** The class of a literal from the code, or null when nobody classified it. */
export function routeClass(literal: string): RouteClass | null {
  return ROUTE_CLASSES.find(([pattern]) => routeKey(pattern) === literal)?.[1] ?? null;
}

type Pattern = string | RegExp | RouteTemplate;
type RequestKind = Exclude<RouteClass, "not-a-route">;
/** What a request's path matched: its class, the rows that say so (none for a refinement or a default) and whether any row did. */
export type RequestMatch = { kind: RequestKind; rows: readonly Pattern[]; matched: boolean };

/**
 * Who a request's path is for, for the gatekeeper (`routeClass` compares the code's literals). The most specific row
 * answers: the path itself, then a refinement, then the patterns that match it (the most closed when they disagree), then
 * the longest prefix. Outside the gateway's routes it is one of the web app's files (public); anything else nobody
 * classified is the server owner's. A `not-a-route` row never answers a request: it names a path the gateway asks for.
 */
export function matchRequest(pathname: string): RequestMatch {
  const rows = ROUTE_CLASSES.filter((row): row is readonly [Pattern, RequestKind] => row[1] !== "not-a-route");
  const exact = rows.find(([pattern]) => pattern === pathname);
  if (exact) return { kind: exact[1], rows: [exact[0]], matched: true };
  const refined = REQUEST_REFINEMENTS.find(([pattern]) => pattern.test(pathname));
  if (refined) return { kind: refined[1] as RequestKind, rows: [], matched: true };
  const matched = rows.flatMap(([pattern, kind]) => {
    const tested = patternOf(pattern);
    return tested instanceof RegExp && tested.test(pathname) ? [{ pattern, kind }] : [];
  });
  if (matched.length) {
    const kind = matched.map((row) => row.kind).toSorted((a, b) => STRICTNESS.indexOf(b) - STRICTNESS.indexOf(a))[0]!;
    return { kind, rows: matched.filter((row) => row.kind === kind).map((row) => row.pattern), matched: true };
  }
  const prefix = rows
    .filter(
      ([pattern]) =>
        typeof pattern === "string" && pattern.endsWith("/") && pattern !== "/" && pathname.startsWith(pattern),
    )
    .toSorted(([a], [b]) => String(b).length - String(a).length)[0];
  if (prefix) return { kind: prefix[1], rows: [prefix[0]], matched: true };
  return { kind: GATEWAY_PATH.test(pathname) ? "owner" : "public", rows: [], matched: false };
}

export const requestClass = (pathname: string): RequestKind => matchRequest(pathname).kind;

/**
 * What an `org` request needs. When several rows match the path, the one that asks the most wins (a higher role, and a rule
 * that names no organization over one that does): a request is never let in by the most open of two rows.
 */
export function orgRuleFor(match: RequestMatch, ask: OrgAsk): OrgRule {
  const rules = match.rows.flatMap((row) => {
    const route = ORG_RULES.get(row);
    return route ? [ruleOf(route, ask)] : [];
  });
  const demand = (rule: OrgRule) => roleRank(ACTION_ROLE[rule.action]) * 2 + (rule.about.of === "unscoped" ? 1 : 0);
  // A request that no row gave an action to is nobody's: only the server's owner.
  return rules.toSorted((a, b) => demand(b) - demand(a))[0] ?? unscoped("app.manage");
}

const ORG_RULES = new Map<Pattern, OrgRoute>(ORG_ROUTES);

/** The rule of one route for a request: as it reads or as it changes. */
export function ruleOf(route: OrgRoute, ask: OrgAsk): OrgRule {
  if (typeof route === "function") return route(ask);
  if ("read" in route) return ask.write ? route.write : route.read;
  return route;
}

/**
 * Paths the account module answers before anyone is signed in (the page asks `GET /api/account` to show its sign-in, then
 * signs in) and checks the session of itself, route by route. The gate lets someone it doesn't know through to it, which
 * answers 401 as before. A person reaches only the `self` rows (their own session); the rest (the access keys) is the owner's.
 */
export const SELF_AUTHENTICATED = /^\/api\/account(\/|$)/;

/** T3 itself: only the server's owner, whatever the table says (HTTP, WebSocket and the pairing token). */
export const T3_PATH = /^\/t3(\/|$)/i;

/**
 * Whether a WebSocket upgrade goes to T3 (its socket, and a bot's browser tab): only under `/t3/`. The gateway opens one
 * other socket, live dictation at `/api/voice/cloud/live`, and refuses the rest, so every socket is classified by
 * `requestClass` like any request.
 */
export const t3Socket = (pathname: string) => pathname.startsWith("/t3/");
