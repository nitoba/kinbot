// The live channel of a person's rooms (organizations stage 2.6, server half): `GET /api/room-live`, server-sent events. A person
// who never reaches T3 (and so never hears a thread) is told here, as they happen, of a new message, of each member's part of an
// answer (status, progress, the words so far, files), of a request that appeared or was answered, and of a room given or taken.
//
// - One timer for every open channel (a second apart), working only while one is open, reading a room's threads only while the
//   room is busy or just was: a quiet room costs nothing. Changes within a tick are one event each (coalesced), and a channel
//   that has too much to say in a tick is told to read the room again (`resync`).
// - Each tick asks the gate again who the person is (`check`): a removed person, an ended session or a role that can't read ends
//   the channel with `end`; a room taken from them stops (`room` `lost`) and nothing more of it is sent. (The account's own
//   hold on the connection closes it at once when the person's access is removed: account.mts `hold`.)
// - Only rooms the person may open are ever read for them: `scope.mayOpenRoom` is asked of every room, every tick.
// - What it costs is bounded: at most `maxPerPerson` channels a person (a fifth tab is a 429, and the page reads the room instead) and
//   `maxStreams` in all, the server owner's never refused for others'. Within one look the gate is asked once per session, which
//   rooms a person may open and what their bots wait on once per person, and a room's own summary once; a look takes at most
//   `maxStreamsPerTick` channels (the rest at the next), lets other requests through between channels, and the timer never stacks
//   one look on another.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RoomLiveEvent, RoomRequestView, TurnReplyView } from "../shared/room-people.mts";
import { listedRoom, type GateScope } from "./gate.mts";
import { personTurn, type RoomReplies } from "./room-replies.mts";
import type { Viewer } from "./room-requests.mts";
import type { Room } from "./rooms.mts";

/** What `check` says of the request that opened a channel, now. Null: the person's access ended. */
export type LiveAccess = { scope: GateScope | null; viewer: Viewer };

type ReplyState = { sig: string; text: string };
type TurnState = { meta: string; replies: Map<number, ReplyState> | null };
type RoomState = { head: string; turns: Map<string, TurnState>; requests: string | null; requestsAt: number };
type Stream = {
  res: ServerResponse;
  check: () => Promise<LiveAccess | null>;
  /** Whose channel it is (its cap), and the session it was opened with (one gate check per session and look). */
  personId: string;
  serverOwner: boolean;
  session: string;
  rooms: Map<string, RoomState>;
  closed: boolean;
  beat: ReturnType<typeof setInterval>;
};

const metaOfTurn = (room: Room, turn: Room["turns"][number]): string => JSON.stringify(personTurn(room, turn, []));
const sigOf = (reply: TurnReplyView) => JSON.stringify({ ...reply, text: undefined, textLength: reply.text.length });

/** What the page's header says of a room: a change here is "read the room again". Turns have their own events. */
const headOf = (room: Room) =>
  JSON.stringify([
    room.name,
    room.description,
    room.section,
    room.pinned,
    room.parentId ?? null,
    room.settings.mode,
    room.settings.lead,
    room.members.map((member) => [member.slug, member.status]),
    room.formerMembers.map((member) => member.slug),
  ]);

/** A room's summaries, worked out once per look whatever the number of channels that follow it (rooms are new objects each look). */
const summaries = new WeakMap<Room, { head: string; meta: Map<string, string> }>();
function summaryOf(room: Room) {
  let held = summaries.get(room);
  if (!held) summaries.set(room, (held = { head: headOf(room), meta: new Map() }));
  return held;
}
const headOfRoom = (room: Room) => summaryOf(room).head;
function metaOf(room: Room, turn: Room["turns"][number]): string {
  const { meta } = summaryOf(room);
  let held = meta.get(turn.id);
  if (held === undefined) meta.set(turn.id, (held = metaOfTurn(room, turn)));
  return held;
}

const baseline = (room: Room): RoomState => ({
  head: headOfRoom(room),
  turns: new Map(room.turns.map((turn) => [turn.id, { meta: metaOf(room, turn), replies: null }])),
  requests: null,
  requestsAt: 0,
});

const WARM_MS = 20_000;
const REQUESTS_EVERY_MS = 10_000;

export function createRoomLive({
  rooms,
  replies,
  isBusy,
  requests,
  tickMs = 1_000,
  heartbeatMs = 25_000,
  maxEvents = 80,
  maxPerPerson = 4,
  maxStreams = 200,
  maxStreamsPerTick = 64,
  now = () => Date.now(),
  log = () => {},
}: {
  rooms: () => Promise<readonly Room[]>;
  replies: Pick<RoomReplies, "forRoom">;
  isBusy: (roomId: string) => boolean;
  /** What a room's bots wait on, for the person who asks (room-requests.mts `list`). */
  requests?: (viewer: Viewer, roomId: string) => Promise<readonly RoomRequestView[] | null>;
  tickMs?: number;
  heartbeatMs?: number;
  maxEvents?: number;
  /** Channels one person may hold open, and all people together (the server owner's are never refused for others'). */
  maxPerPerson?: number;
  maxStreams?: number;
  /** Channels one look takes; the rest are taken at the next, in turn. */
  maxStreamsPerTick?: number;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const streams = new Set<Stream>();
  /** Where the next look starts in `streams`, so a look that can't take every channel takes the others next time. */
  let cursor = 0;
  /** Until when a room is read each tick (it was busy, or something changed in it, lately). */
  const warm = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;
  let again = false;

  const busy = (room: Room) =>
    isBusy(room.id) || room.turns.some((turn) => turn.status === "queued" || turn.status === "running");

  function write(stream: Stream, event: RoomLiveEvent): void {
    if (stream.closed) return;
    try {
      stream.res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    } catch {
      close(stream);
    }
  }
  function close(stream: Stream, end = false): void {
    if (stream.closed) return;
    if (end) write(stream, { type: "end", reason: "access" });
    stream.closed = true;
    clearInterval(stream.beat);
    streams.delete(stream);
    try {
      stream.res.end();
    } catch {
      /* already gone */
    }
    if (!streams.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  /** One room for one channel: what changed since it was last told, as events. */
  async function follow(
    stream: Stream,
    room: Room,
    access: LiveAccess,
    read: () => Promise<Map<string, TurnReplyView[]>> | null,
    askRequests: (viewer: Viewer, roomId: string) => Promise<readonly RoomRequestView[] | null>,
    out: RoomLiveEvent[],
  ): Promise<void> {
    const state = stream.rooms.get(room.id)!;
    const head = headOfRoom(room);
    if (head !== state.head) {
      state.head = head;
      out.push({ type: "room", roomId: room.id, access: "changed" });
    }
    const seen = new Set<string>();
    for (const turn of room.turns) {
      seen.add(turn.id);
      const meta = metaOf(room, turn);
      const known = state.turns.get(turn.id);
      if (!known || known.meta !== meta) {
        out.push({ type: "turn", roomId: room.id, turn: personTurn(room, turn, []) });
        state.turns.set(turn.id, { meta, replies: known?.replies ?? new Map() });
        warm.set(room.id, now() + WARM_MS);
      }
    }
    for (const id of state.turns.keys()) if (!seen.has(id)) state.turns.delete(id); // a start over forgot the messages
    const all = read();
    if (all) {
      const byTurn = await all;
      for (const turn of room.turns) {
        const state1 = state.turns.get(turn.id)!;
        const list = byTurn.get(turn.id) ?? [];
        const active = turn.status === "queued" || turn.status === "running";
        // A turn this channel found already finished is its baseline; one that is still going is told as it stands.
        const first = state1.replies === null;
        const last = state1.replies ?? new Map<number, ReplyState>();
        state1.replies = last;
        for (const [index, reply] of list.entries()) {
          const sig = sigOf(reply);
          const before = last.get(index);
          if (first && !active && !before) {
            last.set(index, { sig, text: reply.text });
            continue;
          }
          if (before && before.sig === sig && before.text === reply.text) continue;
          const { text, ...rest } = reply;
          const appended =
            before && before.text && text.length > before.text.length && text.startsWith(before.text)
              ? { textFrom: before.text.length, textAppend: text.slice(before.text.length) }
              : { text };
          out.push({ type: "reply", roomId: room.id, turnId: turn.id, index, reply: { ...rest, ...appended } });
          last.set(index, { sig, text });
          warm.set(room.id, now() + WARM_MS);
        }
      }
    }
    if (requests && (all || state.requestsAt + REQUESTS_EVERY_MS < now())) {
      state.requestsAt = now();
      const list = await askRequests(access.viewer, room.id);
      if (list) {
        const sig = JSON.stringify(list);
        // The whole list, to replace the page's: a first look that finds nothing says nothing.
        if (state.requests !== sig && !(state.requests === null && list.length === 0))
          out.push({ type: "requests", roomId: room.id, requests: [...list] });
        state.requests = sig;
      }
    }
  }

  /**
   * One look at the channels. Asked while one is going on, it makes one more after it, and the same promise says when that is done;
   * the timer's own ask (`fromTimer`) doesn't: a look slower than the timer is never followed by another at once.
   */
  function tick({ fromTimer = false }: { fromTimer?: boolean } = {}): Promise<void> {
    if (running) {
      if (!fromTimer) again = true;
      return running;
    }
    running = look().finally(() => {
      running = null;
    });
    return running;
  }

  async function look(): Promise<void> {
    do {
      again = false;
      if (!streams.size) return;
      const every = await rooms();
      const reads = new Map<string, Promise<Map<string, TurnReplyView[]>>>();
      const readOf = (room: Room) => {
        let held = reads.get(room.id);
        if (!held) reads.set(room.id, (held = replies.forRoom(room)));
        return held;
      };
      // What is the same for every channel of a session, or of a person, is asked once in a look.
      const checks = new Map<string, Promise<LiveAccess | null>>();
      const visible = new Map<string, Promise<Room[]>>();
      const asked = new Map<string, Promise<readonly RoomRequestView[] | null>>();
      const askRequests = (viewer: Viewer, roomId: string) => {
        const key = `${viewer.personId}\n${roomId}`;
        let held = asked.get(key);
        if (!held) asked.set(key, (held = requests!(viewer, roomId).catch(() => null)));
        return held;
      };
      const all = [...streams];
      const start = cursor % all.length;
      const turn = [...all.slice(start), ...all.slice(0, start)].slice(0, maxStreamsPerTick);
      cursor = start + turn.length;
      for (const [at, stream] of turn.entries()) {
        if (at > 0) await new Promise<void>((resolve) => setImmediate(resolve)); // the server answers others between channels
        if (stream.closed) continue;
        if (stream.res.writableNeedDrain) continue; // a slow reader gets its turn when it has caught up
        let check = checks.get(stream.session);
        if (!check) checks.set(stream.session, (check = stream.check().catch(() => null)));
        const access = await check;
        if (!access || access.viewer.personId !== stream.personId) {
          close(stream, true);
          continue;
        }
        const out: RoomLiveEvent[] = [];
        const whose = access.scope
          ? `${access.viewer.personId}\n${JSON.stringify([...(access.scope.orgs ?? new Map())])}`
          : "\0owner";
        let mineOf = visible.get(whose);
        if (!mineOf)
          visible.set(
            whose,
            (mineOf = (async () => {
              const mine: Room[] = [];
              for (const room of every)
                if (!access.scope || (await access.scope.mayOpenRoom(listedRoom(room)))) mine.push(room);
              return mine;
            })()),
          );
        const mine = await mineOf;
        const ids = new Set(mine.map((room) => room.id));
        for (const id of stream.rooms.keys())
          if (!ids.has(id)) {
            stream.rooms.delete(id);
            out.push({ type: "room", roomId: id, access: "lost" });
          }
        for (const room of mine) {
          if (!stream.rooms.has(room.id)) {
            stream.rooms.set(room.id, baseline(room));
            out.push({ type: "room", roomId: room.id, access: "granted" });
            continue;
          }
          const hot = busy(room) || (warm.get(room.id) ?? 0) > now();
          try {
            await follow(stream, room, access, hot ? () => readOf(room) : () => null, askRequests, out);
          } catch (error) {
            log(`room-live: ${(error as Error).message}`);
          }
        }
        if (out.length > maxEvents) {
          // Too much to tell piece by piece: say which rooms to read again, and start them over from what is now.
          const roomsAffected = new Set(out.map((event) => ("roomId" in event ? event.roomId : "")).filter(Boolean));
          for (const id of roomsAffected) {
            const room = mine.find((candidate) => candidate.id === id);
            if (room) stream.rooms.set(id, baseline(room));
            write(stream, { type: "resync", roomId: id });
          }
        } else for (const event of out) write(stream, event);
      }
    } while (again);
  }

  return {
    /**
     * Opens a channel for the request `req` (already let in by the gate); `check` asks the gate again who it is, and `session` names
     * what it asks with (the same session is asked once a look, whatever its number of channels). Answers 429 and false when the
     * person, or everyone, holds as many channels as they may.
     */
    async open(
      req: IncomingMessage,
      res: ServerResponse,
      first: LiveAccess,
      check: () => Promise<LiveAccess | null>,
      { session }: { session?: string } = {},
    ): Promise<boolean> {
      const personId = first.viewer.personId;
      let theirs = 0;
      let others = 0;
      for (const stream of streams)
        if (stream.personId === personId) theirs += 1;
        else if (!stream.serverOwner) others += 1;
      if (theirs >= maxPerPerson || (!first.viewer.serverOwner && others + theirs >= maxStreams)) {
        res.writeHead(429, { "content-type": "application/json", "cache-control": "no-store", "retry-after": "30" });
        res.end(JSON.stringify({ error: "Too many live channels open.", code: "too-many" }));
        return false;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff",
      });
      res.write("retry: 3000\n\n");
      const stream: Stream = {
        res,
        check,
        personId,
        serverOwner: first.viewer.serverOwner,
        session: session ?? `\0${streams.size}:${Math.random()}`,
        rooms: new Map(),
        closed: false,
        beat: setInterval(() => {
          try {
            res.write(": keep-alive\n\n");
          } catch {
            /* closing */
          }
        }, heartbeatMs),
      };
      stream.beat.unref?.();
      streams.add(stream);
      req.on("close", () => close(stream));
      res.on("error", () => close(stream));
      const visible: Room[] = [];
      for (const room of await rooms())
        if (!first.scope || (await first.scope.mayOpenRoom(listedRoom(room)))) visible.push(room);
      for (const room of visible) stream.rooms.set(room.id, baseline(room));
      write(stream, { type: "hello", rooms: visible.map((room) => room.id) });
      timer ??= setInterval(
        () => void tick({ fromTimer: true }).catch((error) => log(`room-live: ${(error as Error).message}`)),
        tickMs,
      );
      timer.unref?.();
      return true;
    },
    /** Something in the rooms changed (rooms.json was written, a request was answered): look now rather than at the next second. */
    poke(roomId?: string): void {
      if (roomId) warm.set(roomId, now() + WARM_MS); // that room is read this time, busy or not
      if (streams.size) void tick().catch(() => {});
    },
    closeAll(): void {
      for (const stream of streams) close(stream);
    },
    count: () => streams.size,
    /** One look now, and a promise for it (the timer's own tick, for a test or a caller that must wait). */
    tick,
  };
}
export type RoomLive = ReturnType<typeof createRoomLive>;
