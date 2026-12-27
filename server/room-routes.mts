// The routes of rooms with discussions, and the flow the bot tools share with them.
//   POST  /api/rooms/:id/discussions               open a discussion ("New discussion")
//   PATCH /api/rooms/:id/discussions/:did          { follow } and/or { state: "resolved" | "active", summary? }
// A discussion is a child room, so its messages, stop and reset are the room routes' own.
import type { IncomingHttpHeaders } from "node:http";
import { MAX_MEMBERS, RoomsError, validateMembers, type BotIdentity, type Room, type RoomsStore } from "./rooms.mts";
import type { RoomBotView } from "./rooms-routes.mts";
import { seedRouting } from "./room-router.mts";
import { launchRoomThread, type LaunchDefaults, type RoomBot, type RoomRpc } from "./rooms-threads.mts";
import { namedSpeakers, type RoomEngine, type RoomMessage } from "./room-turn.mts";
import {
  canUndo,
  isResolved,
  summarizeDiscussion,
  type Actor,
  type Discussion,
  type JoinSummary,
  type RoomDiscussions,
} from "./room-discussions.mts";

type Roster = RoomBotView[];

export type StartDiscussionInput = {
  parentRoomId: string;
  title: unknown;
  /** Bot slugs; the opener of a bot-opened discussion is added when missing. */
  members?: unknown;
  opener: Actor;
  anchor?: Discussion["anchor"];
  plan?: string;
  /** The first message of the discussion: the user's own words that started it. */
  text?: string;
  /** The access key that sent it, when a program of the owner's did. */
  fromKey?: string;
  /**
   * (stage 2.4) Who wrote `text`, carried from the turn the discussion was opened in: a person's words stay theirs in the
   * discussion, so the bots that can't be shared with people don't run for them and their requests go to whom they should.
   */
  author?: RoomMessage["author"];
};

/** 1 to 8 distinct Bots, each a Bot that exists and can join a room; names unique so `@Name` is unambiguous. */
export function discussionMembers(slugs: unknown, roster: Roster): BotIdentity[] {
  if (!Array.isArray(slugs)) throw new RoomsError("members must be a list of Bot slugs");
  const unique = [...new Set(slugs.map((slug) => (typeof slug === "string" ? slug.trim() : "")).filter(Boolean))];
  if (unique.length === 0) throw new RoomsError("a discussion needs at least one member");
  if (unique.length > MAX_MEMBERS) throw new RoomsError(`a room holds at most ${MAX_MEMBERS} members`);
  // One Bot cannot be checked against another for a repeated name; validateMembers wants two or more.
  if (unique.length === 1) {
    const bot = roster.find((candidate) => candidate.slug === unique[0]);
    if (!bot) throw new RoomsError(`unknown Bot: ${unique[0]}`);
    return [{ slug: bot.slug, name: bot.name }];
  }
  return validateMembers(unique, roster).map(({ slug, name }) => ({ slug, name }));
}

const identity = (member: { slug: string; name?: string }): BotIdentity => ({
  slug: member.slug,
  name: member.name ?? member.slug,
});

export type DiscussionFlowDeps = {
  rooms: RoomsStore;
  discussions: RoomDiscussions;
  engine: Pick<RoomEngine, "send" | "isBusy" | "leave">;
  rpc: RoomRpc & { dispatch(command: object): Promise<unknown> };
  /** Every Bot that can be in a room (the adopted ones cannot). */
  bots: () => Promise<Roster>;
  launch: () => Promise<LaunchDefaults>;
  log?: (line: string) => void;
};

export function createRoomDiscussionFlow({
  rooms,
  discussions,
  engine,
  rpc,
  bots,
  launch,
  log = () => {},
}: DiscussionFlowDeps) {
  /** Each participant gets its own thread, titled like the room; a failure leaves it pending for the first send. */
  async function launchMembers(room: Room, roster: Roster, only?: readonly string[]): Promise<Room> {
    const defaults = await launch();
    const results = await Promise.all(
      room.members
        .filter((member) => !only || only.includes(member.slug))
        .map(async (member) => {
          const bot = roster.find((candidate) => candidate.slug === member.slug);
          if (!bot) return null;
          try {
            const launched = await launchRoomThread({
              rpc,
              room,
              slug: member.slug,
              bot: bot as RoomBot,
              settings: room.settings,
              defaults,
            });
            return {
              slug: member.slug,
              patch: {
                threadId: launched.threadId,
                status: "ready" as const,
                model: launched.modelSelection,
                runtimeMode: launched.runtimeMode,
              },
            };
          } catch (err) {
            log(`[rooms] could not launch ${member.slug} in ${room.name}: ${(err as Error).message}`);
            return null;
          }
        }),
    );
    let latest = room;
    for (const result of results) if (result) latest = await rooms.setMember(room.id, result.slug, result.patch);
    return latest;
  }

  return {
    /**
     * Delivers a user message. A Bot the message @mentions that is not in the room joins it first (its
     * thread launched, a Join recorded for the "You added X · Undo" line), so the turn finds it a member.
     * Everything is checked before anything is added; a Bot that cannot join (adopted, unknown, too many
     * members, a repeated name) refuses the whole message. A reply to a resolved discussion reopens it.
     */
    async send<T extends { turn: { id: string } }>(
      roomId: string,
      message: RoomMessage,
      deliver: (message: RoomMessage) => Promise<T>,
    ): Promise<T> {
      const room = await rooms.get(roomId);
      if (!room) return deliver(message);
      if (room.parentId && isResolved(await discussions.discussionOf(roomId))) await discussions.reopen(roomId);
      const here = new Set(room.members.map((member) => member.slug));
      const outsiders = [
        ...new Set((message.mentions ?? []).filter((slug) => slug !== "all" && slug !== "everyone" && !here.has(slug))),
      ];
      if (outsiders.length === 0) return deliver(message);
      const roster = await bots();
      const members = validateMembers([...here, ...outsiders], roster);
      const before = room.members.map(identity);
      const updated = await seedRouting(rooms, await rooms.update(roomId, { members }), roster); // (#125) a bot brought in by an @mention gets its "good at" line too
      try {
        await launchMembers(updated, roster, outsiders);
        const delivered = await deliver(message);
        for (const slug of outsiders) await discussions.addJoin(roomId, slug, delivered.turn.id);
        return delivered;
      } catch (err) {
        // A message that was never sent adds nobody.
        await rooms.update(roomId, { members: before }).catch(() => {});
        throw err;
      }
    },

    /** Takes back "You added X": stops the Bot's run in the room and makes it a former member; its reply stays as history. */
    async undo(roomId: string, joinId: string): Promise<JoinSummary> {
      const join = await discussions.join(joinId);
      const room = await rooms.get(roomId);
      if (!join || join.roomId !== roomId || !room) throw new RoomsError("no such join", 404);
      if (join.undoneAt) return { ...join, canUndo: false };
      if (!canUndo(join, room)) throw new RoomsError("You can't undo this any more: the room has moved on.", 409);
      const member = room.members.find((candidate) => candidate.slug === join.slug)!;
      // A message to it still on its way reaches T3 after the stop below: the turn stops that one when it lands.
      engine.leave(roomId, join.slug);
      if (member.threadId) {
        await rpc
          .dispatch({ type: "thread.stop", threadId: member.threadId, stopDelegatedTasks: true })
          .catch((err) => log(`[rooms] could not stop ${member.slug} in ${room.name}: ${(err as Error).message}`));
      }
      await rooms.update(roomId, {
        members: room.members.filter((candidate) => candidate.slug !== join.slug).map(identity),
      });
      await discussions.markUndone(joinId);
      return { ...join, undoneAt: new Date().toISOString(), canUndo: false };
    },

    /** Opens a discussion: its room and record, a thread per participant, and its first message. */
    async start(input: StartDiscussionInput): Promise<{ room: Room; discussion: Discussion }> {
      const roster = await bots();
      const parent = await rooms.get(input.parentRoomId);
      if (!parent) throw new RoomsError("no such room", 404);
      const wanted = Array.isArray(input.members)
        ? input.members
        : input.members === undefined
          ? parent.members.map((member) => member.slug)
          : input.members;
      const slugs = Array.isArray(wanted) && input.opener.kind === "bot" ? [input.opener.slug, ...wanted] : wanted;
      const members = discussionMembers(slugs, roster);
      const text = input.text?.trim();
      const nameOf = (slug: string) => members.find((member) => member.slug === slug)?.name ?? slug;
      // Launched and started inside the open, so a reset or a delete of the channel waits for the threads.
      return discussions.open(
        {
          parentRoomId: parent.id,
          title: input.title,
          members,
          opener: input.opener,
          anchor: input.anchor,
          plan: input.plan,
        },
        async (room) => {
          const launched = await launchMembers(await seedRouting(rooms, room, roster), roster);
          // The person's own message, carried into the discussion by the bot that opened it: they still wait for its answer.
          if (text)
            await engine.send(launched.id, {
              text,
              // It opens the topic, so it is for somebody even in a room where only a bot that is @mentioned answers.
              ...(launched.settings.defaultResponder === "mentions" && !namedSpeakers(launched, { text }, nameOf)
                ? { mentions: [launched.settings.lead] }
                : {}),
              ...(input.fromKey ? { fromKey: input.fromKey } : {}),
              ...(input.author ? { author: input.author } : {}),
            });
          return launched;
        },
      );
    },
  };
}

export type RoomDiscussionFlow = ReturnType<typeof createRoomDiscussionFlow>;

export type DiscussionRequest = { method?: string; headers: IncomingHttpHeaders };

export function createRoomDiscussionRoutes<Req extends DiscussionRequest, Res>({
  rooms,
  discussions,
  flow,
  engine,
  send,
  readBody,
  requireJson,
  checkOrigin,
  log = () => {},
  mask = (value) => value,
}: {
  rooms: RoomsStore;
  discussions: RoomDiscussions;
  flow: RoomDiscussionFlow;
  engine: Pick<RoomEngine, "isBusy">;
  send: (res: Res, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: Req, limit?: number) => Promise<any>;
  requireJson: (req: Req) => void;
  checkOrigin: (req: Req) => boolean;
  log?: (line: string) => void;
  /** (#180) A discussion's title, which a bot may write, as the page reads it. */
  mask?: <T>(value: T) => T;
}) {
  const view = async (roomId: string) => {
    const room = await rooms.get(roomId);
    if (!room) throw new RoomsError("no such room", 404);
    return mask(summarizeDiscussion(room, await discussions.discussionOf(roomId), engine.isBusy(roomId)));
  };

  return {
    async handle(req: Req, res: Res, url: URL): Promise<boolean> {
      const [, api, scope, id, section, did, action] = url.pathname.split("/");
      if (api !== "api" || scope !== "rooms" || !id || (section !== "discussions" && section !== "joins")) return false;
      const method = req.method ?? "GET";
      if (method !== "POST" && method !== "PATCH") return false;
      if (section === "joins" && !(method === "POST" && did && action === "undo")) return false;
      try {
        requireJson(req);
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (section === "joins")
          return (send(res, 200, { join: await flow.undo(id, did) }, { "cache-control": "no-store" }), true);
        const channel = await rooms.get(id);
        if (!channel || channel.parentId) return (send(res, 404, { error: "no such room" }), true);
        const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;

        if (!did && method === "POST") {
          const started = await flow.start({
            parentRoomId: id,
            title: body.title,
            members: body.members,
            opener: { kind: "user" },
            text: typeof body.text === "string" ? body.text : undefined,
          });
          return (send(res, 201, { discussion: await view(started.room.id) }, { "cache-control": "no-store" }), true);
        }

        if (did && method === "PATCH") {
          const child = await rooms.get(did);
          if (!child || child.parentId !== id) return (send(res, 404, { error: "no such discussion" }), true);
          if (body.follow === undefined && body.state === undefined)
            return (send(res, 400, { error: "nothing to change" }), true);
          if (body.state !== undefined && body.state !== "resolved" && body.state !== "active")
            return (send(res, 400, { error: 'state must be "resolved" or "active"' }), true);
          if (body.follow !== undefined) await discussions.setFollow(did, body.follow);
          // Asking for the state the discussion is already in is not an error: a double click or a retry is the same request.
          const current = (await discussions.discussionOf(did)).state.state;
          if (body.state === "resolved" && current === "active") {
            await discussions.resolve(
              did,
              { kind: "user" },
              typeof body.summary === "string" && body.summary.trim() ? body.summary : "Marked as resolved.",
            );
          } else if (body.state === "active" && current === "resolved") {
            await discussions.reopen(did);
          }
          return (send(res, 200, { discussion: await view(did) }, { "cache-control": "no-store" }), true);
        }
        return false;
      } catch (err) {
        const status =
          typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 500;
        if (status >= 500) log(`[rooms] ${method} ${url.pathname}: ${(err as Error).message}`);
        return (send(res, status, { error: (err as Error).message ?? "discussions failed" }), true);
      }
    },
  };
}

export type RoomDiscussionRoutes = ReturnType<typeof createRoomDiscussionRoutes>;
