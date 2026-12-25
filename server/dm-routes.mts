// The routes of private chats (organizations stage 3, front 1). The gate has already decided who may be here (private-chat-route-
// classes.mts): for the person's own routes only the chat's own person, in an organization where they may talk alone; for an approval
// the admins of its organization. This keeps to that again: every handler reads the chat's owner from the chat, and a chat that isn't
// the asker's answers 404 as one that doesn't exist. The server's owner is not a person here: they have no private chats, and read a
// person's only in T3 itself.
//   GET    /api/dm                            -> { organizations }: the bots a new chat may start with, and the person's chats
//   POST   /api/dm?org=<id>                   { slug, title? } -> 201 { chat }
//   GET    /api/dm/:id                        -> { chat: PrivateChatView }
//   PATCH  /api/dm/:id                        { title }
//   DELETE /api/dm/:id                        the person's own delete
//   POST   /api/dm/:id/messages               { text, attachments? } -> 202 { turn, queued }; 409 off; 429 spend-limit
//   POST   /api/dm/:id/stop
//   …/files, …/requests, …/memory/:id/keep|decline
//   POST   /api/dm-requests/:id/:requestId/approve|deny   { threadId }: an admin answering an approval, never reading the chat
//   GET|PUT /api/organizations/:org/private-chats         the admins' switches
//   GET    /api/dm-live                       server-sent events of the person's chats
import type { IncomingMessage, ServerResponse } from "node:http";
import { actorRef, logEvent } from "./action-log.mts";
import { gatePrincipalOf, gateScopeOf, type GateScope } from "./gate.mts";
import type { PrivateChats } from "./private-chats.mts";
import { can } from "./permission-check.mts";
import type { PrivateChatRules } from "./private-chat-rules.mts";
import type { PrivateMemory } from "./private-memory.mts";
import {
  DM_APPROVE,
  DM_CHAT,
  DM_FILES,
  DM_LIST,
  DM_LIVE,
  DM_MEMORY,
  DM_REQUESTS,
  DM_RULES,
} from "./private-chat-route-classes.mts";
import { authorOf, cleanName, readAuthor, type MessageAuthor } from "./room-author.mts";
import { personRoom, type RosterFace } from "./room-person-view.mts";
import { personTurn, type RoomReplies } from "./room-replies.mts";
import { cleanAnswers, type AnswerInput, type RoomRequests, type Viewer } from "./room-requests.mts";
import type { LiveAccess, RoomLive } from "./room-live.mts";
import type { RoomEngine } from "./room-turn.mts";
import { MAX_MESSAGE, RoomsError, validateAttachments, type Room, type RoomAttachment } from "./rooms.mts";
import type { Membership, OrgRole } from "./principal.mts";
import { SPEND_NOT_CHECKED, type SpendDecision, type TurnAttribution } from "../shared/room-people.mts";
import { spendRefusal } from "./spend-refusal.mts";
import type { PrivateChatView, PrivateHome } from "../shared/private-chats.mts";

const NO_STORE = { "cache-control": "no-store" };

const authorFor = (
  principal: Extract<NonNullable<ReturnType<typeof gatePrincipalOf>>, { kind: "person" }>,
  viewer: Viewer,
  orgId: string,
): MessageAuthor | null =>
  authorOf(principal, {
    name: viewer.name,
    roleIn: (person) => person.memberships.find((held) => held.orgId === orgId)?.role ?? null,
    roleNameIn: (person) => person.memberships.find((held) => held.orgId === orgId)?.roleName,
  });

const only = <T,>(table: Record<string, T>, ids: Set<string>) =>
  Object.fromEntries(Object.entries(table).filter(([key]) => ids.has(key)));

const switchesOf = (value: unknown): Record<string, boolean> | null =>
  value === undefined
    ? {}
    : value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.values(value).every((one) => typeof one === "boolean")
      ? (value as Record<string, boolean>)
      : null;

export type DmRoutesDeps = {
  chats: PrivateChats;
  engine: RoomEngine;
  replies: Pick<RoomReplies, "forRoom">;
  faces: () => Promise<ReadonlyMap<string, RosterFace>>;
  /** (#423) The threads on their reserve model. */
  away?: () => Promise<ReadonlySet<string>>;
  requests: RoomRequests;
  memory: PrivateMemory;
  rules: PrivateChatRules;
  /** What the person's own uploads in a chat turn into when a message names them (room-files.mts `claim`). */
  claim: (
    chatId: string,
    personId: string,
    requested: unknown,
  ) => Promise<{ attachments: RoomAttachment[]; release(): Promise<void> }>;
  /** The files' routes (the rooms' own handler on this store, reached with the rooms' path). */
  files: { handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> };
  /**
   * The team's spend limits (org-spend.mts `gate.check`): a person's message past their limit or the organization's is refused,
   * 429 `spend-limit`. A gate that throws refuses too (`not-checked`): a limit that can't be checked is not a limit that was passed.
   */
  spend: { check: (attribution: TurnAttribution) => Promise<SpendDecision> };
  world: {
    orgExists(orgId: string): boolean;
    botOrg(slug: string): string | null;
    roomOrg(roomId: string): string | null;
  };
  /** The person's role in an organization right now; null when they have none. */
  roleOf: (personId: string, orgId: string) => OrgRole | null;
  /** (stage 4) The person's membership, for what a custom role allows. Without it, the built-in role's rules. */
  rights?: (personId: string, orgId: string) => Membership | null;
  /** What the admins' switches name: the organization's bots and top-level rooms, by name (a switch that is off still lists its bot). */
  named: (orgId: string) => Promise<{ bots: { slug: string; name: string }[]; rooms: { id: string; name: string }[] }>;
  viewerOf: (req: IncomingMessage) => Promise<Viewer | null>;
  /** What names the browser a request is from (the account's device), so a person's tabs share one gate check a look. */
  sessionKey: (req: IncomingMessage) => string;
  deleteChat: (chat: Room) => Promise<void>;
  live: Pick<RoomLive, "open" | "poke">;
  /** Asks the gate again who the person is, for a live channel's every tick. */
  liveAccess: (req: IncomingMessage, url: URL) => Promise<LiveAccess | null>;
  /** A request's change is told to the people looking at the room now (the rooms' live channel, for a room's own rules). */
  roomsChanged: (roomIds: string[]) => void;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  log?: (line: string) => void;
};

export function createDmRoutes(deps: DmRoutesDeps) {
  const { chats, engine, send } = deps;
  const log = deps.log ?? (() => {});
  const none = (res: ServerResponse) => send(res, 404, { error: "not found" }, NO_STORE);
  const running = (id: string) => engine.isBusy(id);
  /** What the person holds in the organization now. */
  const held = (personId: string, orgId: string) => {
    if (deps.rights) return deps.rights(personId, orgId);
    const role = deps.roleOf(personId, orgId);
    return role ? { orgId, role, rooms: [] } : null;
  };
  /**
   * Whether they may still talk alone in the organization; for a chat with `slug`, a custom role must still name that bot (its
   * old chats with a bot it lost are not theirs to open). A built-in role keeps its chats as before.
   */
  const talksAlone = (personId: string, orgId: string, slug?: string) => {
    const mine = held(personId, orgId);
    return mine?.custom && slug !== undefined ? can(mine, "bots.private", slug) : can(mine, "bots.private");
  };

  /** The chat a request is about, when it is the asker's own and they may still talk alone in its organization. Otherwise null. */
  async function ownChat(req: IncomingMessage, id: string) {
    const principal = gatePrincipalOf(req);
    if (principal?.kind !== "person") return null; // the server's owner has no private chats here
    const chat = await chats.get(id);
    const mark = chat?.privateChat;
    if (!chat || !mark || mark.personId !== principal.personId) return null;
    if (!talksAlone(principal.personId, mark.orgId, mark.slug)) return null;
    const viewer = await deps.viewerOf(req);
    return viewer && viewer.personId === principal.personId ? { chat, mark, viewer, principal } : null;
  }

  /** What a person is shown of their chat. */
  async function viewOf(chat: Room): Promise<PrivateChatView> {
    const mark = chat.privateChat!;
    const shown = personRoom(chat, await deps.faces(), await deps.replies.forRoom(chat), {
      away: await deps.away?.(),
    });
    const title = chats.titleOf(chat);
    return {
      id: chat.id,
      name: title,
      description: "",
      createdAt: chat.createdAt,
      members: shown.members,
      formerMembers: shown.formerMembers,
      turns: shown.turns,
      orgId: mark.orgId,
      slug: mark.slug,
      closed: await chats.closedReason(chat),
      memory: await deps.memory.list(chat.id),
    };
  }

  async function home(req: IncomingMessage, res: ServerResponse) {
    const scope = gateScopeOf(req);
    const principal = gatePrincipalOf(req);
    const body: PrivateHome = { organizations: [] };
    if (principal?.kind === "person" && scope)
      for (const orgId of scope.orgs.keys()) {
        const one = await chats.home(principal.personId, orgId, running);
        if (one) body.organizations.push({ orgId, ...one });
      }
    return (send(res, 200, body, NO_STORE), true);
  }

  async function create(req: IncomingMessage, res: ServerResponse, url: URL) {
    const principal = gatePrincipalOf(req);
    const orgId = url.searchParams.get("org") ?? "";
    const viewer = await deps.viewerOf(req);
    if (principal?.kind !== "person" || !viewer || viewer.personId !== principal.personId) return (none(res), true);
    const body = (await deps.readBody(req, 8 << 10)) ?? {};
    const slug = typeof body.slug === "string" ? body.slug : "";
    const title = typeof body.title === "string" ? body.title : "";
    try {
      const chat = await chats.create({ personId: principal.personId, name: viewer.name }, orgId, slug, title);
      // (stage 4) The fact alone: with whom, never the chat's title or what is said in it.
      logEvent({
        orgId,
        actor: actorRef(principal),
        kind: "privacy.chat-opened",
        subject: { id: slug, name: (await deps.faces()).get(slug)?.name ?? slug },
      });
      return (send(res, 201, { chat: await chats.summary(chat, running) }, NO_STORE), true);
    } catch (error) {
      return answerError(res, error);
    }
  }

  function answerError(res: ServerResponse, error: unknown) {
    const found = error as { status?: number; message?: string; code?: string };
    if (typeof found.status === "number" && found.status < 500)
      return (
        send(
          res,
          found.status,
          { error: found.message ?? "failed", ...(found.code ? { code: found.code } : {}) },
          NO_STORE,
        ),
        true
      );
    log(`[private-chats] ${found.message ?? "failed"}`);
    return (send(res, 500, { error: "private chats failed" }, NO_STORE), true);
  }

  async function post(req: IncomingMessage, res: ServerResponse, id: string) {
    const own = await ownChat(req, id);
    if (!own) return (none(res), true);
    const { chat, mark, viewer, principal } = own;
    const closed = await chats.closedReason(chat);
    if (closed)
      return (send(res, 409, { error: "This chat can't take messages now.", code: "off", closed }, NO_STORE), true);
    const attribution: TurnAttribution = {
      orgId: mark.orgId,
      roomId: null,
      personId: principal.personId,
      privateChat: true,
    };
    const decision = await deps.spend.check(attribution).catch(() => SPEND_NOT_CHECKED);
    if (!decision.ok) return (send(res, 429, spendRefusal(decision), NO_STORE), true);
    const body = ((await deps.readBody(req)) ?? {}) as { text?: unknown; attachments?: unknown; replyTo?: unknown };
    const text = typeof body.text === "string" ? body.text : "";
    const claimed = await deps.claim(chat.id, principal.personId, body.attachments);
    try {
      const attachments = validateAttachments(claimed.attachments);
      if (!text.trim() && attachments.length === 0) {
        await claimed.release();
        return (send(res, 400, { error: "a message needs text or a file" }, NO_STORE), true);
      }
      if (text.length > MAX_MESSAGE) {
        await claimed.release();
        return (send(res, 400, { error: `the message is longer than ${MAX_MESSAGE} characters` }, NO_STORE), true);
      }
      const author = readAuthor(authorFor(principal, viewer, mark.orgId));
      const sent = await engine
        .send(chat.id, {
          text,
          attachments,
          replyTo: typeof body.replyTo === "string" ? body.replyTo.slice(0, 256) : null,
          mentions: [],
          ...(author ? { author } : {}),
        })
        .catch(async (error: unknown) => {
          await claimed.release(); // the message wasn't taken: the files are the person's again
          throw error;
        });
      return (send(res, 202, { turn: personTurn(chat, sent.turn), queued: sent.queued }, NO_STORE), true);
    } catch (error) {
      await claimed.release().catch(() => {});
      return answerError(res, error);
    }
  }

  // ---------- approvals and questions ----------

  async function inputOf(req: IncomingMessage, action: string) {
    const body = await deps.readBody(req, 256 << 10);
    const threadId =
      typeof body?.threadId === "string" && /^[\w.:-]{1,200}$/.test(body.threadId) ? body.threadId : null;
    if (!threadId) return { error: { error: "Say which thread: threadId.", code: "bad-answer" } } as const;
    let input: AnswerInput | null = null;
    if (action === "approve") input = { decision: "accept" };
    else if (action === "deny") input = { decision: "decline" };
    else {
      const answers = cleanAnswers(body?.answers);
      if (body?.dismiss === true) input = { dismiss: true };
      else if (answers) input = { answers };
    }
    if (!input) return { error: { error: "Send answers, or dismiss.", code: "bad-answer" } } as const;
    return { threadId, input } as const;
  }

  async function requestsOf(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    requestId?: string,
    action?: string,
  ) {
    const own = await ownChat(req, id);
    if (!own) return (none(res), true);
    const method = req.method ?? "GET";
    if (!requestId) {
      if (method !== "GET") return (send(res, 405, { error: "method not allowed" }), true);
      return (send(res, 200, { requests: (await deps.requests.list(own.viewer, id)) ?? [] }, NO_STORE), true);
    }
    if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
    const read = await inputOf(req, action ?? "");
    if ("error" in read) return (send(res, 400, read.error, NO_STORE), true);
    const outcome = await deps.requests.answer(own.viewer, id, { threadId: read.threadId, requestId }, read.input);
    deps.live.poke(id);
    return (send(res, outcome.status, outcome.body, NO_STORE), true);
  }

  async function approve(req: IncomingMessage, res: ServerResponse, id: string, requestId: string, action: string) {
    // An admin of the chat's organization answers an approval without opening the chat: the rules of who may are the requests' own.
    const principal = gatePrincipalOf(req);
    const viewer = await deps.viewerOf(req);
    const chat = await chats.get(id);
    if (!principal || !viewer || !chat?.privateChat || principal.kind === "bot") return (none(res), true);
    const read = await inputOf(req, action);
    if ("error" in read) return (send(res, 400, read.error, NO_STORE), true);
    if (!("decision" in read.input))
      return (send(res, 400, { error: "That is not an approval.", code: "bad-answer" }, NO_STORE), true);
    const outcome = await deps.requests.answer(viewer, id, { threadId: read.threadId, requestId }, read.input);
    deps.live.poke(id);
    return (send(res, outcome.status, outcome.body, NO_STORE), true);
  }

  async function memoryDecision(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    memoryId: string,
    action: string,
  ) {
    const own = await ownChat(req, id);
    if (!own) return (none(res), true);
    const done = await deps.memory.decide(own.chat, memoryId, action === "keep", {
      personId: own.principal.personId,
      name: own.viewer.name,
    });
    if (!done)
      return (send(res, 404, { error: "That isn't waiting any more.", code: "unknown-memory" }, NO_STORE), true);
    deps.live.poke(id);
    return (send(res, 200, { ok: true, result: done.result, message: done.message }, NO_STORE), true);
  }

  // ---------- the admins' switches ----------

  async function rulesOf(req: IncomingMessage, res: ServerResponse, orgId: string) {
    const principal = gatePrincipalOf(req);
    const viewer = await deps.viewerOf(req);
    if (!principal || !viewer || (principal.kind !== "server-owner" && principal.kind !== "person"))
      return (none(res), true);
    const rights = () =>
      principal.kind === "server-owner"
        ? { orgId, role: "owner" as const, rooms: [] }
        : held(principal.personId, orgId);
    let mine = rights();
    if (!can(mine, "org.settings") || !deps.world.orgExists(orgId)) return (none(res), true);
    /** The rooms and bots the role reaches: a custom role's switches are those inside its scope. */
    const reached = async () => {
      const all = await deps.named(orgId);
      return {
        rooms: all.rooms.filter((room) => can(mine, "rooms.read", room.id)),
        bots: all.bots.filter((bot) => can(mine, "bots.private", bot.slug) || can(mine, "bots.manage", bot.slug)),
        all: all.rooms.length + all.bots.length,
      };
    };
    const view = async () => {
      const snapshot = deps.rules.snapshot();
      const { all, ...named } = await reached();
      const botIds = new Set(named.bots.map((bot) => bot.slug));
      const roomIds = new Set(named.rooms.map((room) => room.id));
      return {
        ...named,
        // How many rooms and bots the role doesn't reach: never which.
        more: all - named.rooms.length - named.bots.length,
        rules: {
          bots: only(snapshot.bots, botIds),
          rooms: only(snapshot.rooms, roomIds),
          membersApprove: snapshot.membersApprove.filter((room) => roomIds.has(room)),
        },
      };
    };
    if ((req.method ?? "GET") === "GET") return (send(res, 200, await view(), NO_STORE), true);
    if (req.method !== "PUT") return (send(res, 405, { error: "method not allowed" }), true);
    const body = (await deps.readBody(req, 16 << 10)) ?? {};
    const bots = switchesOf(body.bots);
    const rooms = switchesOf(body.rooms);
    const approves = switchesOf(body.membersApprove);
    if (!bots || !rooms || !approves)
      return (send(res, 400, { error: "Send each switch as true or false." }, NO_STORE), true);
    // The body took a moment to arrive, and the right may be gone.
    mine = rights();
    if (!can(mine, "org.settings")) return (none(res), true);
    // Only things this organization has: another's bot or room, or one that isn't there, is not found, and nothing is changed.
    const there = await reached();
    const botIds = new Set(there.bots.map((bot) => bot.slug));
    const roomIds = new Set(there.rooms.map((room) => room.id));
    if (
      Object.keys(bots).some((slug) => !botIds.has(slug)) ||
      [...Object.keys(rooms), ...Object.keys(approves)].some((room) => !roomIds.has(room))
    )
      return (none(res), true);
    const before = deps.rules.snapshot();
    // (stage 4) Letting Members approve in a room is giving them that permission: only who approves there turns it on.
    if (
      Object.entries(approves).some(
        ([room, on]) => on && !before.membersApprove.includes(room) && !can(mine, "rooms.approve", room),
      )
    )
      return (
        send(
          res,
          403,
          { error: "Only who approves in a room lets its Members approve there.", code: "above-role" },
          NO_STORE,
        ),
        true
      );
    const by = { personId: principal.personId, name: cleanName(viewer.name) || "Someone" };
    // (stage 4) Each switch that really changed, in the action log. `on`: private chats allowed, or Members approving.
    const note = (
      kind: "privacy.bot" | "privacy.room" | "privacy.members-approve",
      id: string,
      name: string | undefined,
      on: boolean,
    ) => logEvent({ orgId, actor: actorRef(principal), kind, subject: { id, name: name ?? id }, details: { on } });
    const botName = (slug: string) => there.bots.find((bot) => bot.slug === slug)?.name;
    const roomName = (id: string) => there.rooms.find((room) => room.id === id)?.name;
    for (const [slug, closed] of Object.entries(bots)) {
      await deps.rules.setBot(slug, closed, by);
      if (Boolean(before.bots[slug]) !== closed) note("privacy.bot", slug, botName(slug), !closed);
    }
    for (const [room, closed] of Object.entries(rooms)) {
      await deps.rules.setRoom(room, closed, by);
      if (Boolean(before.rooms[room]) !== closed) note("privacy.room", room, roomName(room), !closed);
    }
    for (const [room, on] of Object.entries(approves)) {
      await deps.rules.setMembersApprove(room, on);
      if (before.membersApprove.includes(room) !== on) note("privacy.members-approve", room, roomName(room), on);
    }
    deps.roomsChanged(Object.keys(approves));
    return (send(res, 200, await view(), NO_STORE), true);
  }

  // ---------- live ----------

  /** Only the person's own chats are ever in the channel: a scope that says so (room-live asks it of every chat, every tick). */
  const ownChatsOnly = (access: LiveAccess): LiveAccess | null => {
    const base: GateScope | null = access.scope;
    if (!base) return null; // the server's owner has no private chats
    return {
      viewer: access.viewer,
      scope: {
        ...base,
        mayOpenRoom: async (room) => {
          const mark = chats.chatOf(room.id)?.privateChat;
          return Boolean(
            mark && mark.personId === base.principal.personId && talksAlone(mark.personId, mark.orgId, mark.slug),
          );
        },
      },
    };
  };

  async function live(req: IncomingMessage, res: ServerResponse, url: URL) {
    const first = await deps.liveAccess(req, url);
    if (!first) return (none(res), true);
    const opening = ownChatsOnly(first);
    if (!opening) return (none(res), true);
    await deps.live.open(
      req,
      res,
      opening,
      async () => {
        const again = await deps.liveAccess(req, url);
        return again ? ownChatsOnly(again) : null;
      },
      { session: `dm:${first.viewer.personId}:${deps.sessionKey(req)}` },
    );
    return true;
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const path = url.pathname;
      const method = req.method ?? "GET";
      try {
        const approving = DM_APPROVE.exec(path);
        const rules = DM_RULES.exec(path);
        const chatRoute = DM_CHAT.exec(path);
        const files = DM_FILES.exec(path);
        const requestsRoute = DM_REQUESTS.exec(path);
        const memory = DM_MEMORY.exec(path);
        if (
          path !== DM_LIST &&
          path !== DM_LIVE &&
          !approving &&
          !rules &&
          !chatRoute &&
          !files &&
          !requestsRoute &&
          !memory
        )
          return false;
        if (method !== "GET" && method !== "HEAD") {
          if (!deps.checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
          // A chat's delete asks whose it is first (a chat not theirs is 404 whatever is sent), then the JSON check, before anything goes.
          const deleting = method === "DELETE" && chatRoute !== null && !chatRoute[2];
          if (!(files && method === "POST") && !deleting) deps.requireJson(req);
        }
        if (path === DM_LIVE)
          return method === "GET" ? await live(req, res, url) : (send(res, 405, { error: "method not allowed" }), true);
        if (path === DM_LIST) {
          if (method === "GET") return await home(req, res);
          if (method === "POST") return await create(req, res, url);
          return (send(res, 405, { error: "method not allowed" }), true);
        }
        if (approving) {
          if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
          return await approve(req, res, approving[1]!, approving[2]!, approving[3]!);
        }
        if (rules) return await rulesOf(req, res, rules[1]!);
        if (files) {
          // The files' routes are the rooms': the same handler on this store, reached by the rooms' path, after this one's own check.
          if (!(await ownChat(req, files[1]!))) return (none(res), true);
          const as = new URL(url);
          as.pathname = `/api/rooms/${files[1]}/files${files[2] ? `/${files[2]}` : ""}`;
          return await deps.files.handle(req, res, as);
        }
        if (requestsRoute) return await requestsOf(req, res, requestsRoute[1]!, requestsRoute[2], requestsRoute[3]);
        if (memory) {
          if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
          return await memoryDecision(req, res, memory[1]!, memory[2]!, memory[3]!);
        }
        const [, id = "", sub] = chatRoute!;
        if (sub === "messages") {
          if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
          return await post(req, res, id);
        }
        if (sub === "stop") {
          if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
          const own = await ownChat(req, id);
          if (!own) return (none(res), true);
          return (send(res, 200, { ok: await engine.stop(id) }, NO_STORE), true);
        }
        const own = await ownChat(req, id);
        if (!own) return (none(res), true);
        if (method === "GET") return (send(res, 200, { chat: await viewOf(own.chat) }, NO_STORE), true);
        if (method === "PATCH") {
          const body = (await deps.readBody(req, 4 << 10)) ?? {};
          const renamed = await chats.rename(id, typeof body.title === "string" ? body.title : "");
          return (send(res, 200, { chat: await viewOf(renamed) }, NO_STORE), true);
        }
        if (method === "DELETE") {
          deps.requireJson(req);
          await engine.stop(id).catch(() => {});
          await chats.remove(id, deps.deleteChat);
          return (send(res, 200, { ok: true }, NO_STORE), true);
        }
        return (send(res, 405, { error: "method not allowed" }), true);
      } catch (error) {
        if (error instanceof RoomsError || typeof (error as { status?: unknown }).status === "number")
          return answerError(res, error);
        log(`[private-chats] ${method} ${path.replace(/dm_[a-f0-9]{10}/, "dm_…")}: ${(error as Error).message}`);
        return (send(res, 500, { error: "private chats failed" }, NO_STORE), true);
      }
    },
  };
}
export type DmRoutes = ReturnType<typeof createDmRoutes>;
