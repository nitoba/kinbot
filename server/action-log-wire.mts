// The action log in the running gateway (organizations stage 4): what needs to know where things are (which organization a bot, a
// room or a Vault item is in, whose a conversation is) to write an entry. The gateway only says where each thing is, and calls
// these from the places where the change happens; routes that already know the organization write with `logEvent` themselves.
import type { IncomingMessage } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { actorRef, logEvent, type ActorRef, type LogEvent } from "./action-log.mts";
import { createT3Watch, type T3Watch, type T3WatchHandlers } from "./action-log-t3.mts";
import { isContact, itemName, type VaultNote } from "./routes/vault.mts";
import type { Principal } from "./principal.mts";
import type { LogKind, LogWhat } from "../shared/action-log.mts";

type Bot = { slug: string; name: string; projectId?: string | null };
type Room = {
  id: string;
  name: string;
  parentId?: string | null;
  members: ReadonlyArray<{ slug: string; threadId?: string | null }>;
};

export type ActionLogWireDeps = {
  /** Who the gatekeeper said a request is. */
  principal: (req: IncomingMessage) => Principal | null;
  botOrg: (slug: string) => string | null;
  roomOrg: (roomId: string) => string | null;
  vaultItemOrg: (itemId: string) => string | null;
  /** The organization an owner's request is about when it names none. */
  currentOrg: () => string | null;
  bots: () => Promise<readonly Bot[]>;
  rooms: () => Promise<readonly Room[]>;
  /**
   * The bot and organization of a person's private chat, when a conversation is one (an empty slug: one that can't be told); null
   * for any other. Of those the log keeps that they were opened and, never whose chat it is, that an approval in one was answered.
   */
  privateChatOf: (threadId: string) => Promise<{ slug: string; orgId: string } | null>;
  /** The bot a conversation is one of, when it isn't a room's. */
  threadBot: (threadId: string) => Promise<string | null>;
  /** The kind of request a conversation waits on now (T3's `pendingRuntimeRequest`), or null. */
  waitingKind: (environmentId: string | null, threadId: string, requestId: string) => Promise<string | null>;
  /** (custom roles) Whose a routine is after the owner's page changed it. */
  ownerRoutine?: T3WatchHandlers["ownerRoutine"];
  /** A routine of this machine's T3, by its id. */
  routine: (taskId: string) => { projectId: string } | undefined;
};

const OWNER: ActorRef = { personId: null, serverOwner: true };
const MAX_CONNECTING = 100;

/** A routine made, changed or deleted: whose it is, never what it says. */
function routineEntry(
  actor: ActorRef,
  bot: Bot,
  orgId: string,
  change: "created" | "changed" | "deleted" | "taken-over",
  enabled: boolean | null,
) {
  logEvent({
    orgId,
    actor,
    kind: `routine.${change}` satisfies LogKind,
    details: { bot: bot.name, ...(enabled === null || change !== "changed" ? {} : { on: enabled }) },
  });
}

export function createActionLogWire(deps: ActionLogWireDeps) {
  /** Who the gatekeeper said asked; null when it said nobody (or wasn't asked): no entry names someone it can't tell. */
  const actorOf = (req: IncomingMessage): ActorRef | null => {
    const who = deps.principal(req);
    return who && who.kind !== "anonymous" ? actorRef(who) : null;
  };

  /** An entry of what a request did. Nothing without an organization, or without someone who did it. */
  function note(req: IncomingMessage, orgId: string | null | undefined, event: Omit<LogEvent, "orgId" | "actor">) {
    const actor = actorOf(req);
    if (orgId && actor) logEvent({ orgId, actor, ...event });
  }

  /** Apps whose connection was started here and waits for its sign-in, by Executor's id: who started it, and where. */
  const connecting = new Map<string, { orgId: string; actor: ActorRef }>();
  /**
   * An app's connection as Executor answers it, when it is started (with `orgId`) and each time the page asks after it. The
   * entry is written once, when the sign-in is done: a sign-in given up writes nothing.
   */
  async function appConnection(
    req: IncomingMessage,
    connection: { id: string; appId: string; status: string },
    appName: (appId: string) => Promise<string>,
    orgId?: string | null,
  ) {
    const actor = orgId ? actorOf(req) : null;
    const started = orgId && actor ? { orgId, actor } : orgId ? undefined : connecting.get(connection.id);
    if (!started) return;
    if (connection.status === "pending") {
      if (connecting.size >= MAX_CONNECTING) connecting.delete(connecting.keys().next().value!);
      connecting.set(connection.id, started);
      return;
    }
    connecting.delete(connection.id);
    if (connection.status !== "completed") return;
    const name = await appName(connection.appId).catch(() => connection.appId);
    logEvent({
      ...started,
      kind: "connection.connected",
      subject: { id: connection.appId, name },
      details: { connection: "app" },
    });
  }

  /** The bot a project is of, with its organization. */
  async function projectBot(projectId: string | null | undefined) {
    const bot = projectId ? (await deps.bots()).find((one) => one.projectId === projectId) : undefined;
    const org = bot ? deps.botOrg(bot.slug) : null;
    return bot && org ? { bot, org } : null;
  }

  /** (the server owner's own page, on T3's socket) Its routines and the approvals it answers. */
  const t3Watch = (environmentId: string | null): T3Watch =>
    createT3Watch({
      ...(deps.ownerRoutine && !environmentId ? { ownerRoutine: deps.ownerRoutine } : {}),
      routine({ action, id, projectId, enabled, existing }) {
        const task = id ? deps.routine(id) : undefined;
        const change =
          action === "delete" ? "deleted" : action === "setEnabled" || existing || task ? "changed" : "created";
        const project = projectId ?? task?.projectId ?? null; // read now: a deleted routine is gone afterwards
        return () =>
          void projectBot(project).then((found) => {
            if (found) routineEntry(OWNER, found.bot, found.org, change, action === "setEnabled" ? enabled : null);
          });
      },
      async approval({ threadId, requestId, decision }) {
        // What is waiting, asked before T3 takes the answer.
        const what = await deps.waitingKind(environmentId, threadId, requestId).catch(() => null);
        const accepted = decision.startsWith("accept");
        const chat = await deps.privateChatOf(threadId);
        if (chat) {
          // (owner's decision) The fact alone: its kind and the bot. Never whose chat it is, a room, or anything it asked.
          const { slug, orgId } = chat;
          if (!slug || !orgId) return null;
          const bot = (await deps.bots()).find((one) => one.slug === slug)?.name ?? slug;
          return () =>
            logEvent({
              orgId,
              actor: OWNER,
              kind: "approval.private",
              details: { what: (what ?? "other") as LogWhat, bot, approved: accepted },
            });
        }
        const room = (await deps.rooms()).find((each) => each.members.some((member) => member.threadId === threadId));
        const slug = room
          ? room.members.find((member) => member.threadId === threadId)!.slug
          : await deps.threadBot(threadId);
        if (!slug) return null; // no bot's conversation: nothing of an organization's
        const orgId = room ? deps.roomOrg(room.id) : deps.botOrg(slug);
        if (!orgId) return null;
        const bot = (await deps.bots()).find((one) => one.slug === slug)?.name ?? slug;
        // A discussion is told by its channel's name: its own is a conversation's title.
        const channel = room?.parentId ? (await deps.rooms()).find((each) => each.id === room.parentId) : room;
        return () =>
          logEvent({
            orgId,
            actor: OWNER,
            kind: accepted ? "approval.approved" : "approval.denied",
            details: {
              what: (what ?? "other") as LogWhat,
              bot,
              ...(channel ? { room: channel.name } : {}),
              ...(accepted && decision !== "accept" ? { always: true } : {}),
            },
          });
      },
    });

  /** A routine a bot made, changed or deleted with T3's tools. */
  function botRoutine(slug: string, change: "created" | "changed" | "deleted", enabled: boolean | null) {
    void deps.bots().then((bots) => {
      const bot = bots.find((one) => one.slug === slug);
      const org = deps.botOrg(slug);
      if (bot && org) routineEntry({ personId: null, serverOwner: false, bot: slug }, bot, org, change, enabled);
    });
  }

  /** The server owner took over a routine of this bot's that was somebody's. */
  function tookRoutine(req: IncomingMessage, slug: string) {
    const actor = actorOf(req);
    const org = deps.botOrg(slug);
    if (!actor || !org) return;
    void deps.bots().then((bots) => {
      const bot = bots.find((one) => one.slug === slug);
      if (bot) routineEntry(actor, bot, org, "taken-over", null);
    });
  }

  /** Who is pinning a dashboard card now: a bot's tool call runs inside `asBot`; anything else is the owner's page. */
  const acting = new AsyncLocalStorage<ActorRef>();
  const asBot = <T,>(slug: string, run: () => T): T =>
    acting.run({ personId: null, serverOwner: false, bot: slug }, run);
  /** A dashboard card's refresh routine was made, switched or removed. */
  async function cardRoutine(
    slug: string | null | undefined,
    change: "created" | "changed" | "deleted",
    on: boolean | null,
  ) {
    const actor = acting.getStore() ?? OWNER;
    const bot = slug ? (await deps.bots()).find((one) => one.slug === slug) : undefined;
    const org = bot ? deps.botOrg(bot.slug) : null;
    if (bot && org) routineEntry(actor, bot, org, change, on);
  }

  /** A bot saved a login or a contact in the Vault. A contact is only said to be one: its title is someone's name. */
  function botSaved(
    slug: string,
    item: { id: string; type?: unknown; title?: unknown; domain?: unknown },
    updated: boolean,
  ) {
    const orgId = deps.vaultItemOrg(item.id) ?? deps.botOrg(slug);
    const name = itemName(item);
    if (orgId)
      logEvent({
        orgId,
        actor: { personId: null, serverOwner: false, bot: slug },
        kind: updated ? "vault.changed" : "vault.added",
        subject: { id: item.id, ...(name ? { name } : {}) },
        details: isContact(item) ? { item: "contact" } : {},
      });
  }

  /**
   * The Vault's routes. An item's entry goes to the item's organization. One about no item (an import, an export) goes to the
   * organization the request was scoped to (`ownerScope`: the one asked for, else the one in view); with none (one organization
   * or none, where every item is in scope) to the one there is.
   */
  const vaultNote: VaultNote = (kind, { req, org, itemId, name, contact, count }) =>
    note(req, (itemId ? deps.vaultItemOrg(itemId) : org) ?? deps.currentOrg(), {
      kind,
      subject: itemId ? { id: itemId, ...(name ? { name } : {}) } : null,
      details: { ...(count === undefined ? {} : { count }), ...(contact ? { item: "contact" as const } : {}) },
    });

  return { note, t3Watch, botRoutine, tookRoutine, cardRoutine, asBot, botSaved, vaultNote, appConnection };
}
