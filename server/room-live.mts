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
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RoomLiveEvent, RoomRequestView, TurnReplyView } from "../shared/room-people.mts";
import type { GateScope } from "./gate.mts";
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
  rooms: Map<string, RoomState>;
  closed: boolean;
  beat: ReturnType<typeof setInterval>;
};

const metaOf = (room: Room, turn: Room["turns"][number]): string => JSON.stringify(personTurn(room, turn, []));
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

const baseline = (room: Room): RoomState => ({
  head: headOf(room),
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
  now?: () => number;
  log?: (line: string) => void;
}) {
  const streams = new Set<Stream>();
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
    out: RoomLiveEvent[],
  ): Promise<void> {
    const state = stream.rooms.get(room.id)!;
    const head = headOf(room);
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
      const list = await requests(access.viewer, room.id).catch(() => null);
      if (list) {
        const sig = JSON.stringify(list);
        // The whole list, to replace the page's: a first look that finds nothing says nothing.
        if (state.requests !== sig && !(state.requests === null && list.length === 0))
          out.push({ type: "requests", roomId: room.id, requests: [...list] });
        state.requests = sig;
      }
    }
  }

  /** One look at every channel. Asked while one is going on, it makes one more after it, and the same promise says when that is done. */
  function tick(): Promise<void> {
    if (running) {
      again = true;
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
      for (const stream of streams) {
        if (stream.closed) continue;
        if (stream.res.writableNeedDrain) continue; // a slow reader gets its turn when it has caught up
        let access: LiveAccess | null = null;
        try {
          access = await stream.check();
        } catch {
          access = null;
        }
        if (!access) {
          close(stream, true);
          continue;
        }
        const out: RoomLiveEvent[] = [];
        const mine: Room[] = [];
        for (const room of every) if (!access.scope || (await access.scope.mayOpenRoom(room))) mine.push(room);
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
            await follow(stream, room, access, hot ? () => readOf(room) : () => null, out);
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
    /** Opens a channel for the request `req` (already let in by the gate); `check` asks the gate again who it is. */
    async open(
      req: IncomingMessage,
      res: ServerResponse,
      first: LiveAccess,
      check: () => Promise<LiveAccess | null>,
    ): Promise<void> {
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
      for (const room of await rooms()) if (!first.scope || (await first.scope.mayOpenRoom(room))) visible.push(room);
      for (const room of visible) stream.rooms.set(room.id, baseline(room));
      write(stream, { type: "hello", rooms: visible.map((room) => room.id) });
      timer ??= setInterval(() => void tick().catch((error) => log(`room-live: ${(error as Error).message}`)), tickMs);
      timer.unref?.();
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
