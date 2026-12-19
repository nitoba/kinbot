// A person's rooms, live (organizations stage 2.6; the channel is `GET /api/room-live`, docs/internals.md "People in rooms"). The
// gateway tells what changes in the rooms they may open: a new message, each bot's part of an answer (status, what it is doing,
// the words so far), what the bots wait on, a room given, taken or changed. The page reads a room when it opens it and then keeps it
// by these events: nothing asks again while the channel is open (`liveOpen`), and a reconnect, `resync` or a gap reads the room once.
// `applyLive` is the pure part, tested without a stream; `startRoomLive` is the connection.
import { create } from "zustand";
import type { RoomLiveEvent, RoomRequestView, TurnReplyView } from "../../../../../shared/room-people.mts";
import { openEventSource } from "../../pageKey.ts";
import type { RoomTurn, RoomView } from "../../rooms.ts";

/** What the page should do about an event that the room in view can't take by itself. */
export type Applied = { room: RoomView; resync?: undefined } | { room: RoomView; resync: true };

type ReplyEvent = Extract<RoomLiveEvent, { type: "reply" }>["reply"];

/** The words of a reply event: all of them, or the tail to put after what the page has. Null when the page lacks what the tail follows. */
export function replyText(before: string | undefined, reply: ReplyEvent): string | null {
  if (reply.text !== undefined) return reply.text;
  if (reply.textFrom === undefined || reply.textAppend === undefined) return null;
  if (before === undefined || before.length < reply.textFrom) return null;
  return before.slice(0, reply.textFrom) + reply.textAppend;
}

/**
 * The room in view after one live event about it: a message that is new (at its place, by arrival) or changed (its replies stay),
 * one bot's part of an answer at its index. A tail of words that does not follow what the page has asks to read the room again.
 */
export function applyLive(room: RoomView, event: RoomLiveEvent): Applied {
  if (event.type === "turn" && event.roomId === room.id) {
    const turn = event.turn as unknown as RoomTurn;
    const at = room.turns.findIndex((one) => one.id === turn.id);
    const turns =
      at < 0
        ? [...room.turns, turn]
        : room.turns.map((one, index) => (index === at ? { ...turn, replies: one.replies ?? turn.replies } : one));
    return { room: { ...room, turns } };
  }
  if (event.type === "reply" && event.roomId === room.id) {
    const at = room.turns.findIndex((one) => one.id === event.turnId);
    if (at < 0) return { room, resync: true }; // a reply to a message the page doesn't have
    const turn = room.turns[at]!;
    const replies = [...(turn.replies ?? [])];
    const text = replyText(replies[event.index]?.text, event.reply);
    if (text === null || event.index > replies.length) return { room, resync: true };
    const { textFrom: _from, textAppend: _append, ...rest } = event.reply;
    replies[event.index] = { ...rest, text } as TurnReplyView;
    return { room: { ...room, turns: room.turns.map((one, index) => (index === at ? { ...turn, replies } : one)) } };
  }
  return { room };
}

// ---------- what the bots of each room wait on, as this person sees it ----------

type RequestsState = { byRoom: Record<string, RoomRequestView[] | undefined> };
/** The requests of the rooms looked at: read once when a room opens, then replaced by each `requests` event. */
export const useRoomRequests = create<RequestsState>(() => ({ byRoom: {} }));
export const setRoomRequests = (roomId: string, requests: RoomRequestView[]) =>
  useRoomRequests.setState((state) => ({ byRoom: { ...state.byRoom, [roomId]: requests } }));
export function resetRoomRequestsForTest() {
  useRoomRequests.setState({ byRoom: {} });
}

// ---------- the connection ----------

export type RoomLiveHandlers = {
  /** One event of the channel. */
  onEvent: (event: RoomLiveEvent) => void;
  /** The channel opened again after it had been open: whatever came meanwhile is not known, read what is in view. */
  onReconnect: () => void;
  /** The channel closed (the gateway ended it, the connection broke): it is opened again, and the page may ask why. */
  onClosed: () => void;
};

let source: EventSource | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let backoff = 1_000;
let opened = false;
let wanted = 0;
let handlers: RoomLiveHandlers | null = null;
let connected = false;

/** Whether the channel is open now: the page does not read the room again meanwhile. */
export const liveOpen = () => connected;

const TYPES = ["hello", "turn", "reply", "requests", "room", "resync", "end"] as const;

function connect() {
  if (source || !handlers || typeof EventSource === "undefined") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const es = openEventSource("/api/room-live");
  source = es;
  for (const type of TYPES)
    es.addEventListener(type, (frame) => {
      let event: RoomLiveEvent;
      try {
        event = JSON.parse((frame as MessageEvent).data) as RoomLiveEvent;
      } catch {
        return; // a bad frame says nothing
      }
      if (type === "hello") {
        backoff = 1_000;
        connected = true;
        if (opened) handlers?.onReconnect();
        opened = true;
      }
      handlers?.onEvent(event);
    });
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- one handler that reconnects, as store/events.ts does
  es.onerror = () => {
    if (source !== es) return;
    es.close();
    source = null;
    connected = false;
    handlers?.onClosed();
    if (timer) clearTimeout(timer);
    const delay = backoff;
    backoff = Math.min(30_000, backoff * 2);
    timer = setTimeout(() => {
      timer = null;
      if (wanted > 0) connect();
    }, delay);
  };
}

/** Opens the channel while someone looks at a room (several may); the returned function lets go. It closes when nobody does. */
export function startRoomLive(next: RoomLiveHandlers): () => void {
  handlers = next;
  wanted += 1;
  connect();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    wanted -= 1;
    if (wanted > 0) return;
    if (timer) clearTimeout(timer);
    timer = null;
    source?.close();
    source = null;
    connected = false;
    opened = false;
    backoff = 1_000;
    handlers = null;
  };
}

export function resetRoomLiveForTest() {
  wanted = 1;
  source?.close();
  source = null;
  if (timer) clearTimeout(timer);
  timer = null;
  wanted = 0;
  connected = false;
  opened = false;
  backoff = 1_000;
  handlers = null;
  resetRoomRequestsForTest();
}
