// HTTP routes for rooms. The caller has already checked the user is signed in.
//   GET    /api/rooms               summaries for the sidebar
//   POST   /api/rooms               create (2–8 Bots, launches one thread per member)
//   GET    /api/rooms/:id           the room, its members and the turn index
//   PATCH  /api/rooms/:id           change settings or membership
//   DELETE /api/rooms/:id           delete the room and its member threads in T3
//   POST   /api/rooms/:id/messages  start or queue a turn
//   POST   /api/rooms/:id/stop      interrupt the members that are answering
//   POST   /api/rooms/:id/reset     forget the messages and start every Bot a fresh session
//   PUT    /api/rooms/:id/folder    { path }: the project folder its Bots work in together (beta, room-folder.mts); DELETE takes it away
import { plainName } from "./person-words.mts";
import { formatList } from "../shared/i18n/index.mts";
import { ownerLocale, tr } from "./owner-language.mts";
import type { IncomingHttpHeaders } from "node:http";
import { isDeepStrictEqual } from "node:util";
import {
  MAX_MESSAGE,
  RoomsError,
  keyAttachments,
  validateAttachments,
  validateCardRef,
  validateMembers,
  type BotIdentity,
  type Room,
  type RoomAttachment,
  type RoomMember,
  type RoomTurn,
  type RoomsStore,
} from "./rooms.mts";
import {
  launchRoomThread,
  resolveMemberLaunch,
  type LaunchDefaults,
  type RoomBot,
  type RoomRpc,
} from "./rooms-threads.mts";
import type { RoomFolders } from "./room-folder.mts";
import type { RoomFolderView } from "../shared/room-folder.mts";
import type { RoomEngine, RoomMessage } from "./room-turn.mts";
import type { WithThreadAccess } from "./access-levels.mts";
import type { RemoveOps, RoomDiscussions } from "./room-discussions.mts";
import { discussionMembers, type RoomDiscussionFlow } from "./room-routes.mts";
import { lastAttentionAt } from "../shared/room-attention.mts";
import { runningWork } from "../shared/long-work.mts";
import { KeyWait } from "./access-keys.mts";
import { roomThreadIds } from "./room-preamble.mts";
import { seedRouting } from "./room-router.mts";
import { isGuest, readAuthor, spendRoomOf, type MessageAuthor } from "./room-author.mts";
import { SPEND_NOT_CHECKED, type SpendDecision, type TurnAttribution } from "../shared/room-people.mts";
import { spendRefusal } from "./spend-refusal.mts";
import type { LeftThread } from "./left-threads.mts";

/** A Bot as the room routes need it: identity, the avatar profile, and where its threads live. */
export type RoomBotView = BotIdentity & {
  label?: string;
  color?: string;
  shape?: string;
  avatarImage?: string | null;
  /** Used to launch the member's room thread; never sent to the page. */
  projectId?: string | null;
  mainThreadId?: string | null;
  model?: unknown;
};

/**
 * (stage 2.5) How a room is shown to a person who isn't the server's owner (room-person-view.mts): the person's own view of the room and
 * its turns, with the members' replies; the list without the threads; and the files a message names, taken from their own uploads.
 */
export type PersonPresenter = {
  room(room: Room, roster: Map<string, RoomBotView>): Promise<unknown>;
  summary(summary: any): unknown;
  turn(room: Room, turn: RoomTurn): unknown;
  claim(room: Room, requested: unknown): Promise<{ attachments: RoomAttachment[]; release(): Promise<void> }>;
};

/** An access key that writes in a room: whose its messages are, and what each of them waits for. */
export type RoomKey = { name: string; pace: <T>(deliver: () => Promise<T>) => Promise<T> };
export type RoomsRequest = { method?: string; headers: IncomingHttpHeaders; url?: string };
export type MemberView = RoomBotView & {
  threadId: string | null;
  status: RoomMember["status"];
  model: unknown;
  runtimeMode: string;
  lastTurnAt: string | null;
  /** A member that left the room: its thread is kept for history, never addressed. */
  removed?: boolean;
};
export type RoomView = Omit<Room, "members" | "formerMembers" | "spokeBefore" | "folder"> & {
  /** Its project folder (a topic's is its channel's), whether it can be used now and who loads it. Absent: it has none. */
  folder?: RoomFolderView;
  members: MemberView[];
  formerMembers: MemberView[];
};

/** The words of a room its bots read in every turn. */
const ROOM_WORDS = ["name", "description", "guidance"] as const;
export type RoomWord = { what: (typeof ROOM_WORDS)[number]; text: string; was: string };
/** Whether a room says or does something else than before: being pinned or put in a section is how a list looks. */
const changesRoom = (before: Room, after: Room) => {
  const what = ({ name, description, guidance, settings, members, routing }: Room) => ({
    name,
    description,
    guidance,
    settings,
    routing: routing ?? null,
    members: members.map((member) => member.slug),
  });
  return !isDeepStrictEqual(what(before), what(after));
};

export function createRoomRoutes<Req extends RoomsRequest, Res>({
  rooms,
  engine,
  rpc,
  bots,
  launch,
  freshContext = async () => true,
  leftThreads = async () => {},
  send,
  readBody,
  requireJson,
  checkOrigin,
  log = () => {},
  withAccess,
  discussions,
  discussionFlow,
  mask = (value) => value,
  spend,
  removed = () => {},
  moveRoutines = async () => ({ left: [] }),
  leaving = () => () => {},
  told = () => () => {},
  stopWork,
  writes = (_req, _id, _words, save) => save(),
  folders,
}: {
  rooms: RoomsStore;
  /** Moves the routines bound to these conversations out before they are deleted, since T3 deletes them too (room-routines.mts). */
  moveRoutines?: (threads: { threadId: string; slug: string }[]) => Promise<{ left: string[] }>;
  /** The room is being deleted: no routine is bound to it from now until what this gives is called. */
  leaving?: (roomId: string) => () => void;
  /**
   * (custom roles) Somebody makes, changes or deletes a room, for the action log. Asked before, while the room still has its
   * organization; what it gives is called once it is done.
   */
  told?: (req: Req, what: "created" | "changed" | "deleted", room: Room) => () => void;
  /** Ends what the room's bots left running, when its folder changes. Stop does it too. */
  stopWork?: (room: Room) => Promise<void>;
  /** (custom roles) Saves a room whose words, which its bots read, somebody is changing: whose they are is kept with them. */
  writes?: <T>(req: Req, roomId: string, words: readonly RoomWord[], save: () => Promise<T>) => Promise<T>;
  /** (beta) The rooms' project folders, and whether it is the server's owner who asks: nobody else gives, changes or takes one away. */
  folders?: Pick<RoomFolders, "view" | "set" | "usable" | "notNow"> & {
    mine: (req: Req) => boolean;
    changed: () => void;
    /** The names of the access keys made for one of these rooms. */
    keys?: (roomIds: readonly string[]) => string[];
  };
  /** A room is gone: what named it (a custom role's scope) stops doing so. */
  removed?: (roomId: string) => void;
  engine: RoomEngine;
  /** The same T3 client the engine uses. `dispatch` deletes a room's threads. */
  rpc: RoomRpc & { dispatch(command: object): Promise<unknown> };
  /** Every Bot the user has, so a member slug has a name and a face. */
  bots: () => Promise<RoomBotView[]>;
  /** Resolves the launch defaults (`inherit`) from the app settings. */
  launch: () => Promise<LaunchDefaults>;
  /**
   * Whether T3 starts a fresh provider session on request (`freshContext`). An older T3 ignores the
   * flag, so Start over launches new threads there instead.
   */
  freshContext?: () => Promise<boolean>;
  /** Writes down the threads T3 refused to delete, before the room that says whose they were is gone (left-threads.mts). */
  leftThreads?: (left: LeftThread[]) => Promise<void>;
  send: (res: Res, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: Req, limit?: number) => Promise<any>;
  requireJson: (req: Req) => void;
  checkOrigin: (req: Req) => boolean;
  log?: (line: string) => void;
  /** a reset writes a member thread's settings in one turn of its bot's queue, right after the bot's saved mode is acknowledged. */
  withAccess?: WithThreadAccess;
  /** Discussions are child rooms; the channel list nests them, and a delete or a reset of the channel removes them. */
  discussions?: RoomDiscussions;
  /** a message that @mentions a Bot from outside the room adds it first. */
  discussionFlow?: RoomDiscussionFlow;
  /**
   * (#180) What a bot wrote that the page shows (a member's failure, a discussion's title) comes out masked. The room's own name,
   * description, guidance and the person's messages are theirs, and are edited from what the page holds: never masked.
   */
  mask?: <T>(value: T) => T;
  /**
   * (stage 3) The team's spend limits: a person's message in a room that is at a limit (theirs, the room's or the organization's)
   * is not taken, and the answer is 429 `spend-limit`. The server owner's and an access key's messages are never asked.
   */
  spend?: { check: (attribution: TurnAttribution) => Promise<SpendDecision>; orgOf: (roomId: string) => string | null };
}) {
  const bySlug = async (): Promise<Map<string, RoomBotView>> => new Map((await bots()).map((bot) => [bot.slug, bot]));

  /** A member as the page sees it; the roster is resolved once per request, not once per room. */
  function memberView(member: RoomMember, roster: Map<string, RoomBotView>, removed = false): MemberView {
    const bot = roster.get(member.slug);
    return {
      slug: member.slug,
      name: bot?.name ?? member.name ?? member.slug,
      label: bot?.label ?? "",
      color: bot?.color ?? "gray",
      shape: bot?.shape ?? "sphere",
      avatarImage: bot?.avatarImage ?? null,
      threadId: member.threadId,
      status: roster.has(member.slug) ? member.status : "unavailable",
      model: member.model,
      runtimeMode: member.runtimeMode,
      lastTurnAt: member.lastTurnAt,
      ...(removed ? { removed: true } : {}),
    };
  }

  async function view(room: Room, roster?: Map<string, RoomBotView>): Promise<RoomView> {
    const known = roster ?? (await bySlug());
    const { spokeBefore: _kept, folder: _folder, ...shown } = room;
    return {
      ...shown,
      turns: room.turns.map((turn) => ({ ...turn, runs: mask(turn.runs) })),
      members: room.members.map((member) => memberView(member, known)),
      formerMembers: room.formerMembers.map((member) => memberView(member, known, true)),
    };
  }

  async function summary(room: Room, roster?: Map<string, RoomBotView>) {
    const full = await view(room, roster);
    const activity =
      [room.turns.at(-1)?.at ?? null, ...room.members.map((member) => member.lastTurnAt)]
        .filter((at): at is string => !!at)
        .sort()
        .at(-1) ?? null;
    return {
      id: room.id,
      name: room.name,
      description: room.description,
      section: room.section,
      pinned: room.pinned,
      mode: room.settings.mode,
      members: full.members.map(({ slug, name, label, color, shape, avatarImage, threadId }) => ({
        slug,
        name,
        label,
        color,
        shape,
        avatarImage,
        threadId,
      })), // Needs you watches the members' threads
      lastTurnAt: room.turns.at(-1)?.at ?? null,
      lastActivityAt: activity,
      lastAttentionAt: lastAttentionAt(room.turns), // What bots said to each other is not news
      lastText: room.turns.findLast((turn) => !turn.woke)?.text.slice(0, 80) ?? room.description,
      queued: room.turns.filter((turn) => turn.status === "queued").length,
      running: room.turns.some((turn) => turn.status === "running") || engine.isBusy(room.id),
      work: runningWork(room.turns),
    };
  }

  /** A new member gets a thread as soon as it is added; a failure leaves it `pending`. */
  async function launchMembers(room: Room, slugs: string[], roster?: Map<string, RoomBotView>): Promise<Room> {
    const known = roster ?? (await bySlug());
    const defaults = await launch();
    // Launches are independent; the store serializes the member writes, so a room with eight
    // members opens in one launch time instead of eight.
    const results = await Promise.all(
      slugs.map(async (slug) => {
        const bot = known.get(slug);
        if (!bot) return null;
        try {
          const launched = await launchRoomThread({
            rpc,
            room,
            slug,
            bot: bot as RoomBot,
            settings: room.settings,
            defaults,
          });
          return {
            slug,
            patch: {
              threadId: launched.threadId,
              status: "ready" as const,
              model: launched.modelSelection,
              runtimeMode: launched.runtimeMode,
            },
          };
        } catch (err) {
          log(`[rooms] could not launch ${slug}: ${(err as Error).message}`);
          return { slug, patch: { status: "pending" as const } };
        }
      }),
    );
    let latest = room;
    for (const result of results) {
      if (result) latest = await rooms.setMember(room.id, result.slug, result.patch);
    }
    return latest;
  }

  /** Every conversation of a room, with whose it is. */
  const threadsOf = (room: Room) => [
    ...new Map(
      [...room.members, ...room.formerMembers].flatMap(({ threadId, slug }) =>
        threadId ? [[threadId, { threadId, slug }] as const] : [],
      ),
    ).values(),
  ];

  /**
   * Deletes each member thread; a Stop has already run, so no run should be holding them. Throws, with nothing deleted, when a
   * routine bound to one couldn't be moved out.
   */
  async function deleteThreads(
    room: Room,
  ): Promise<{ deleted: number; failed: { threadId: string; error: string }[] }> {
    const threadIds = [
      ...new Set(
        [...room.members, ...room.formerMembers].flatMap((member) => (member.threadId ? [member.threadId] : [])),
      ),
    ];
    await moveRoutines(threadsOf(room));
    const failed: { threadId: string; error: string }[] = [];
    let deleted = 0;
    await Promise.all(
      threadIds.map(async (threadId) => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            await rpc.dispatch({ type: "thread.delete", threadId });
            deleted += 1;
            return;
          } catch (err) {
            if (attempt === 1) failed.push({ threadId, error: (err as Error).message });
            else await new Promise((resolve) => setTimeout(resolve, 300));
          }
        }
      }),
    );
    const refused = new Set(failed.map(({ threadId }) => threadId));
    await leftThreads(
      [...room.members, ...room.formerMembers].flatMap(({ threadId, slug }) =>
        threadId && refused.has(threadId) ? [{ threadId, slug, name: `#${room.name}` }] : [],
      ),
    );
    return { deleted, failed };
  }

  /** Deletes a room with what belongs to it: its member threads in T3 and its discussions. */
  type Deleted = Awaited<ReturnType<typeof deleteThreads>> & {
    /** Conversations on a machine taken out of Kinbot: they stay there, and routines bound to them too. */
    unlinked?: number;
  };
  async function deleteRoom(room: Room): Promise<Deleted> {
    const id = room.id;
    const release = leaving(id);
    try {
      return await deleteHeld(room);
    } finally {
      release();
    }
  }
  async function deleteHeld(room: Room): Promise<Deleted> {
    const id = room.id;
    // The member threads belong to this room; leaving them behind is the room equivalent of
    // keeping an orphaned transcript alive in T3. Stop first so no run is holding a thread.
    await engine.stop(id).catch(() => {});
    // T3 settles a stop asynchronously; deleting a thread in the same tick can be refused.
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Read again: a member thread may have been launched while the stop settled.
    const current = (await rooms.get(id)) ?? room;
    const discussing = (await rooms.list()).filter((one) => one.parentId === id);
    // All of them before the first is deleted: a routine that can't be moved keeps the room whole.
    const { left } = await moveRoutines([current, ...discussing].flatMap(threadsOf));
    const threads = await deleteThreads(current);
    const children = discussing.map((one) => one.id);
    await rooms.remove(id);
    removed(id);
    if (current.folder) folders?.changed();
    await discussions?.removeAll(id, { stop: (childId) => engine.stop(childId), deleteThreads }); // Its discussions go with it, after the channel, so none can open under it meanwhile
    await discussions?.forget(id);
    for (const child of children) if (!(await rooms.get(child))) removed(child); // what named a discussion stops too
    return left.length ? { ...threads, unlinked: left.length } : threads;
  }

  return {
    /** Deletes the room `id` as the Delete button does (a profile's move taken back). Nothing there: nothing done. */
    async remove(id: string): Promise<void> {
      const room = await rooms.get(id);
      if (room) await deleteRoom(room);
    },
    /** `key`: the access key that asks (its routes are already checked) and what its messages wait for (server/access-keys.mts). */
    async handle(
      req: Req,
      res: Res,
      url: URL,
      {
        key,
        only,
        author: signedAuthor = null,
        person = null,
        mayAdd,
      }: {
        key?: RoomKey;
        /** (#306) A person's list holds only the rooms they may open (gate.mts); the server's owner has no such filter. */
        only?: (room: Room) => Promise<boolean>;
        /**
         * (stage 2.4) Who is writing, as the gateway worked out from the session (room-author.mts `authorOf`). It is the only
         * source of a message's author: the request's own body is never read for one. None for an access key's program.
         */
        author?: MessageAuthor | null;
        /** (stage 2.5) Set when a person asks (not the server's owner): what they are shown is theirs, not the owner's view. */
        person?: PersonPresenter | null;
        /**
         * (stage 4) Whether the one who asks may put this bot in the room (null: a new one). A bot they may not add is answered
         * as one that isn't there, so a room's settings never tell which bots exist. Without it, any bot.
         */
        mayAdd?: ((slug: string, room: Room | null) => boolean) | null;
      } = {},
    ): Promise<boolean> {
      const path = url.pathname;
      if (!path.startsWith("/api/rooms")) return false;
      const rest = path.slice("/api/rooms".length);
      const [, id, action] = rest.split("/");
      const method = req.method ?? "GET";
      const write = method !== "GET" && method !== "HEAD";
      /** A room as the one who asks is shown it. */
      const shown = async (room: Room, roster?: Map<string, RoomBotView>) => {
        if (person) return person.room(room, roster ?? (await bySlug()));
        const folder = key ? null : await folders?.view(room); // where the owner's files are isn't a program's to know
        const folderOff = key || folder ? null : await folders?.notNow(room);
        return { ...(await view(room, roster)), ...(folder ? { folder } : {}), ...(folderOff ? { folderOff } : {}) };
      };
      /** The bots a request may name as a room's members: those in it already, and those the one who asks may add. */
      const choices = (roster: Map<string, RoomBotView>, room: Room | null) =>
        [...roster.values()].filter(
          (bot) => !mayAdd || room?.members.some((member) => member.slug === bot.slug) || mayAdd(bot.slug, room),
        );

      /**
       * A room's model names one of the server owner's AI accounts, as a bot's does: a person keeps the one there is or leaves
       * each bot its own, and only the server's owner picks another.
       */
      const modelRefused = (settings: unknown, room: Room | null): boolean => {
        const model = (settings as { model?: unknown } | null | undefined)?.model;
        if (!person || model === undefined || model === "inherit") return false;
        return !room || !isDeepStrictEqual(model, room.settings.model);
      };
      const refuseName = () =>
        send(res, 400, { error: "A name takes letters, numbers and simple punctuation.", code: "plain-name" });
      const refuseModel = () =>
        send(res, 400, {
          error: "Only the server's owner changes a room's model.",
          code: "room-field-not-yours",
          fields: ["model"],
        });

      try {
        if (write) {
          requireJson(req);
          if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        }

        if (rest === "" || rest === "/") {
          if (method === "GET") {
            // One roster per request: the sidebar used to reconcile every Bot once per room.
            const roster = await bySlug();
            const everyRoom = await rooms.list();
            const list = only
              ? (await Promise.all(everyRoom.map(only))).flatMap((may, at) => (may ? [everyRoom[at]!] : []))
              : everyRoom;
            const nested = discussions ? await discussions.listing(list, engine.isBusy) : null; // Discussion rooms are listed under their channel
            // `threadIds`, every thread holding this room's prompts (its discussions' too), so search and previews read them as such
            const threadIds = (channel: Room) =>
              roomThreadIds(list.filter((room) => room.id === channel.id || room.parentId === channel.id));
            return (
              send(
                res,
                200,
                {
                  rooms: await Promise.all(
                    (nested?.channels ?? list).map(async (candidate) => {
                      const line = {
                        ...(await summary(candidate, roster)),
                        ...mask(nested?.extras(candidate)),
                        threadIds: threadIds(candidate),
                      };
                      return person ? person.summary(line) : line;
                    }),
                  ),
                },
                { "cache-control": "no-store" },
              ),
              true
            );
          }
          if (method === "POST") {
            const body = (await readBody(req)) ?? {};
            if (modelRefused(body.settings, null)) return (refuseModel(), true);
            const roster = await bySlug();
            const members = validateMembers(body.members, choices(roster, null));
            const created = await seedRouting(rooms, await rooms.create({ ...body, members }), [...roster.values()]); // (#125) a room made on the router has its lines from the start
            const launched = await launchMembers(
              created,
              members.map((bot) => bot.slug),
              roster,
            );
            await writes(
              req,
              created.id,
              ROOM_WORDS.map((what) => ({ what, text: created[what] ?? "", was: "" })),
              async () => {},
            );
            told(req, "created", created)();
            return (send(res, 201, { room: await shown(launched, roster) }, { "cache-control": "no-store" }), true);
          }
          return (send(res, 405, { error: "method not allowed" }), true);
        }

        if (!id) return (send(res, 404, { error: "no such room" }), true);
        const room = await rooms.get(id);
        if (!room) return (send(res, 404, { error: "no such room" }), true);
        const roster = await bySlug();

        if (!action) {
          if (method === "GET")
            return (send(res, 200, { room: await shown(room, roster) }, { "cache-control": "no-store" }), true);
          if (method === "PATCH") {
            const body = (await readBody(req)) ?? {};
            if (modelRefused(body.settings, room)) return (refuseModel(), true);
            if (person && body.name !== undefined && !plainName(body.name)) return (refuseName(), true);
            const members = Array.isArray(body.members)
              ? (room.parentId ? discussionMembers : validateMembers)(body.members, choices(roster, room))
              : null; // a discussion may hold one member
            // (#125) a room on the router describes each member in a line of its own, copied from the bot's role the first time and the person's to edit after.
            const updated = await seedRouting(
              rooms,
              await writes(
                req,
                id,
                ROOM_WORDS.flatMap((what) => {
                  const text: unknown = body[what];
                  return typeof text === "string" ? [{ what, text, was: room[what] ?? "" }] : [];
                }),
                () => rooms.update(id, { ...body, ...(members ? { members } : {}) }),
              ),
              [...roster.values()],
            );
            if (changesRoom(room, updated)) told(req, "changed", updated)();
            const pending = updated.members.filter((member) => !member.threadId).map((member) => member.slug);
            const launched = pending.length > 0 ? await launchMembers(updated, pending, roster) : updated;
            return (send(res, 200, { room: await shown(launched, roster) }, { "cache-control": "no-store" }), true);
          }
          if (method === "DELETE") {
            const tell = told(req, "deleted", room);
            const threads = await deleteRoom(room);
            tell();
            return (send(res, 200, { ok: true, threads }), true);
          }
          return (send(res, 405, { error: "method not allowed" }), true);
        }

        if (action === "messages" && method === "POST") {
          const body = ((await readBody(req)) ?? {}) as RoomMessage;
          const text = typeof body.text === "string" ? body.text : "";
          if (key) {
            // What it sends may be anybody's words (a chat bridge), and these bots work on the owner's files.
            if (await folders?.usable(room))
              return (send(res, 409, { error: tr("roomFolder.key"), code: "room-folder" }), true);
            // A program writes to the bots of this room, and no more: T3's other files, the cards bots draw and who is in the room aren't its.
            const here = new Set(["all", "everyone", ...room.members.map((member) => member.slug)]);
            if ((body as { answersCard?: unknown }).answersCard)
              return (send(res, 403, { error: "An access key can't answer a card.", code: "key-scope" }), true);
            if ([body.mentions ?? []].flat().some((slug) => !here.has(slug)))
              return (
                send(res, 403, { error: "An access key can't bring another bot into the room.", code: "key-scope" }),
                true
              );
          }
          // (stage 2.7) A person names only files they uploaded to this room (their keys): T3's own ids are never taken from them.
          const claimed = person ? await person.claim(room, (body as { attachments?: unknown }).attachments) : null;
          const files = validateAttachments(
            claimed ? claimed.attachments : (body as { attachments?: unknown }).attachments,
          );
          const attachments = key ? keyAttachments(files) : files;
          if (!text.trim() && !attachments.length && !body.mentions?.length) {
            await claimed?.release();
            return (send(res, 400, { error: "a message needs text or a file" }), true);
          }
          if (text.length > MAX_MESSAGE) {
            await claimed?.release();
            return (send(res, 400, { error: `the message is longer than ${MAX_MESSAGE} characters` }), true);
          }
          const author = key ? null : readAuthor(signedAuthor);
          const message = {
            text,
            mentions: Array.isArray(body.mentions) ? [...new Set(body.mentions)] : undefined,
            replyTo: typeof body.replyTo === "string" ? body.replyTo.slice(0, 256) : null,
            attachments,
            answersCard: validateCardRef((body as { answersCard?: unknown }).answersCard),
            ...(key ? { fromKey: key.name } : {}),
            ...(author ? { author } : {}),
          };
          // (stage 3) A person's message past a limit doesn't run: the files they named are theirs again, and they are told when it turns.
          if (spend && isGuest(author)) {
            // A discussion's spend is its channel's, and the channel's limit holds it.
            const spendRoom = spendRoomOf(room);
            const orgId = spend.orgOf(spendRoom);
            const decision: SpendDecision = orgId
              ? await spend
                  .check({ orgId, roomId: spendRoom, personId: author.personId, privateChat: false })
                  .catch(() => SPEND_NOT_CHECKED)
              : { ok: true };
            if (!decision.ok) {
              await claimed?.release();
              return (send(res, 429, spendRefusal(decision), { "cache-control": "no-store" }), true);
            }
          }
          // A Bot @mentioned from outside joins the room first: a thing only the server's owner does by writing. A person adds
          // no bot (that is an admin's, in the room's settings), and a bot outside the room is simply not addressed.
          const deliver = () =>
            discussionFlow && !isGuest(author)
              ? discussionFlow.send(id, message, (delivered) => engine.send(id, delivered))
              : engine.send(id, message);
          const result = await (key ? key.pace(deliver) : deliver()).catch(async (error: unknown) => {
            await claimed?.release(); // the message wasn't taken: the files are the person's again
            throw error;
          });
          return (
            send(res, 202, person ? { ...result, turn: person.turn(room, result.turn) } : result, {
              "cache-control": "no-store",
            }),
            true
          );
        }

        if (action === "folder" && folders) {
          if (method !== "PUT" && method !== "DELETE") return (send(res, 405, { error: "method not allowed" }), true);
          if (person || key || !folders.mine(req))
            return (send(res, 403, { error: tr("roomFolder.owner"), code: "server-owner-only" }), true);
          const given = method === "PUT" ? ((await readBody(req)) as { path?: unknown } | null)?.path : null;
          const updated = await folders.set(room, given ?? (method === "PUT" ? "" : null));
          const topics = (await rooms.list()).filter((one) => one.parentId === id);
          if (updated.folder !== room.folder) {
            told(req, "changed", updated)();
            // They would go on writing in the folder that was, and T3 moves no conversation to another while they do.
            if (stopWork) await Promise.all([updated, ...topics].map(stopWork));
            folders.changed();
          }
          const keys = updated.folder ? (folders.keys?.([id, ...topics.map((one) => one.id)]) ?? []) : [];
          const cut = keys.length
            ? {
                keys,
                message: tr("roomFolder.keysCut", { count: keys.length, names: formatList(ownerLocale(), keys) }),
              }
            : {};
          return (
            send(res, 200, { room: await shown(updated, roster), ...cut }, { "cache-control": "no-store" }),
            true
          );
        }

        if (action === "stop" && method === "POST") {
          const stopped = await engine.stop(id);
          return (send(res, 200, { ok: stopped }), true);
        }

        if (action === "reset" && method === "POST") {
          // A turn in flight belongs to the conversation being thrown away.
          await engine.stop(id).catch(() => {});
          // T3 settles a stop asynchronously; the next dispatch must not find a dying run.
          await new Promise((resolve) => setTimeout(resolve, 300));
          const startOver = async (removeAll: ((ops: RemoveOps) => Promise<number>) | null): Promise<true> => {
            // Held on the channel from the cleanup to the cleared turns, so no discussion opens in between
            await removeAll?.({ stop: (childId) => engine.stop(childId), deleteThreads }); // The messages they hang from are being forgotten
            if (!(await freshContext().catch(() => false))) {
              // This T3 cannot start a fresh session in a thread, so the room gets fresh threads. The
              // old ones belong to the conversation being thrown away: delete them like a room delete
              // does, or nothing would ever clean them up. Former members keep theirs.
              const current = (await rooms.get(id)) ?? room;
              await deleteThreads({ ...current, formerMembers: [] });
              let relaunched = current;
              for (const member of current.members)
                relaunched = await rooms.setMember(id, member.slug, { threadId: null, status: "pending" });
              await launchMembers(
                relaunched,
                current.members.map((member) => member.slug),
                roster,
              );
              return (
                send(
                  res,
                  200,
                  { room: await shown(await rooms.clearTurns(id), roster) },
                  { "cache-control": "no-store" },
                ),
                true
              );
            }
            // The threads stay: their ids are the room's, and a fresh session is what forgets the talk.
            let latest = await rooms.clearTurns(id);
            // A thread T3 no longer has cannot be freshened, so that member gets a new one.
            const missing: string[] = [];
            for (const member of latest.members) {
              if (!member.threadId) {
                missing.push(member.slug);
                continue;
              }
              const projection = (await rpc
                .call("orchestration.getThreadProjection", { threadId: member.threadId })
                .catch(() => null)) as { thread?: unknown } | null;
              if (!projection?.thread) missing.push(member.slug);
            }
            for (const slug of missing) latest = await rooms.setMember(id, slug, { threadId: null, status: "pending" });
            if (missing.length > 0) latest = await launchMembers(latest, missing, roster);
            // A started-over room picks up the room's current model and each Bot's current mode, the
            // way relaunching the threads used to. Failures are logged, not fatal: the reset still runs.
            const defaults = await launch();
            for (const member of latest.members) {
              const bot = roster.get(member.slug);
              let patch: Partial<RoomMember> = { fresh: true };
              if (member.threadId && bot) {
                try {
                  const resolved = await resolveMemberLaunch({
                    rpc,
                    bot: bot as RoomBot,
                    settings: latest.settings,
                    defaults,
                  });
                  const setModel = async () => {
                    if (
                      JSON.stringify(resolved.modelSelection ?? null) !== JSON.stringify(member.model ?? null) &&
                      resolved.modelSelection
                    ) {
                      await rpc.dispatch({
                        type: "thread.model-selection.set",
                        threadId: member.threadId,
                        modelSelection: resolved.modelSelection,
                      });
                    }
                  };
                  // The member's bot's saved level, read in its queue, is what the thread gets; the model write follows in the same turn.
                  const runtimeMode = withAccess
                    ? await withAccess(member.slug, member.threadId, async (mode) => (await setModel(), mode))
                    : resolved.runtimeMode;
                  if (!withAccess) {
                    if (resolved.runtimeMode !== member.runtimeMode)
                      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: member.threadId, runtimeMode });
                    await setModel();
                  }
                  patch = { ...patch, runtimeMode, model: resolved.modelSelection };
                } catch (err) {
                  log(`[rooms] could not refresh ${member.slug}: ${(err as Error).message}`);
                }
              }
              latest = await rooms.setMember(id, member.slug, patch);
            }
            return (send(res, 200, { room: await shown(latest, roster) }, { "cache-control": "no-store" }), true);
          };
          return await (discussions ? discussions.withChannel(id, startOver) : startOver(null));
        }

        return (send(res, 404, { error: "no such route" }), true);
      } catch (err) {
        if (err instanceof KeyWait) {
          const { message: error, code, retryAfterMs } = err;
          const headers = { "cache-control": "no-store", "retry-after": String(Math.ceil(retryAfterMs / 1000)) };
          return (send(res, err.status, { error, code, retryAfterMs }, headers), true);
        }
        // RoomsError carries its own status; requireJson and the body reader reject with one too.
        const status =
          typeof (err as { status?: unknown }).status === "number"
            ? (err as { status: number }).status
            : err instanceof RoomsError
              ? err.status
              : 500;
        if (status >= 500) log(`[rooms] ${method} ${path}: ${(err as Error).message}`);
        const code = (err as { code?: unknown }).code;
        return (
          send(res, status, {
            error: (err as Error).message ?? "rooms failed",
            ...(typeof code === "string" ? { code } : {}),
          }),
          true
        );
      }
    },
  };
}

export type RoomRoutes = ReturnType<typeof createRoomRoutes>;
