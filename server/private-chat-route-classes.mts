// The routes of private chats (organizations stage 3, front 1) and what the gatekeeper asks for each. Kept in a file of its own, like
// the people's (people-route-classes.mts), so `route-classes.mts` takes its rows from here and `dm-routes.mts` matches the same
// patterns: a route written in one place can't differ from the row that classifies it.
//
// - `dm.use` (a Member's): the person's own private chats: list, start, read, write, stop, files, what the bots wait on, the memory a
//   bot asks to keep. The gate lets only the chat's own person in (`GateWorld.dmChat`); anybody else, an admin or the organization's
//   owner included, gets a 404, as for a chat that isn't there. A Visitor has no private chats at all.
// - `dm.approve` (an Admin's): answering an approval a private chat's bot raised. The admin sees who asked and what the bot wants to
//   do, never the conversation.
// - `dm.manage` (an Admin's): the organization's switches (private chats off per bot and per room; Members approve in a room).
import type { OrgAction, OrgRoute } from "./route-classes.mts";

export const DM_LIST = "/api/dm";
export const DM_LIVE = "/api/dm-live";
/** A chat, its messages, stopping it: `GET`, `PATCH`, `DELETE` the chat; `POST` messages and stop. */
export const DM_CHAT = /^\/api\/dm\/(dm_[a-f0-9]{10})(?:\/(messages|stop))?$/;
export const DM_FILES = /^\/api\/dm\/(dm_[a-f0-9]{10})\/files(?:\/([0-9a-f]{32}))?$/;
/** What the chat's bot waits on; answering one of the person's own. */
export const DM_REQUESTS = /^\/api\/dm\/(dm_[a-f0-9]{10})\/requests(?:\/([\w.:-]{1,200})\/(approve|deny|answer))?$/;
/** "Guardar isto para a Empresa?": the person's yes or no to a memory the bot asked to keep. */
export const DM_MEMORY = /^\/api\/dm\/(dm_[a-f0-9]{10})\/memory\/([a-f0-9]{12})\/(keep|decline)$/;
/** An admin answering an approval of somebody's private chat. */
export const DM_APPROVE = /^\/api\/dm-requests\/(dm_[a-f0-9]{10})\/([\w.:-]{1,200})\/(approve|deny)$/;
/** The organization's switches. */
export const DM_RULES = /^\/api\/organizations\/(org_[a-f0-9]{12})\/private-chats$/;

const chat = (action: OrgAction): OrgRoute => ({ action, about: { of: "dm", from: "path" } });

/** The rows `ORG_ROUTES` takes: each route's action and where its organization is named. */
export const PRIVATE_CHAT_ROUTES: ReadonlyArray<readonly [string | RegExp, OrgRoute]> = [
  // The list names no organization (the person's own, in every organization their role allows); starting a chat names it in `?org=`,
  // which the handler reads too.
  [
    DM_LIST,
    ({ write }) =>
      write
        ? { action: "dm.use", about: { of: "org", from: "query", name: "org" } }
        : { action: "dm.use", about: { of: "list" } },
  ],
  [DM_LIVE, { action: "dm.use", about: { of: "list" } }],
  [DM_CHAT, chat("dm.use")],
  [DM_FILES, chat("dm.use")],
  [DM_REQUESTS, chat("dm.use")],
  [DM_MEMORY, chat("dm.use")],
  [DM_APPROVE, chat("dm.approve")],
  [DM_RULES, { action: "dm.manage", about: { of: "org", from: "path" } }],
];
