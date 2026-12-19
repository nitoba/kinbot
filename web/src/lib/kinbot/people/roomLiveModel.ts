// What a person's live events do to the room in view and to what its bots wait on (organizations stage 2.6; the channel is
// `GET /api/room-live`, roomLive.ts). The pure part: tested without a stream, and with no browser in its imports.
import { create } from "zustand";
import type { RoomLiveEvent, RoomRequestView, TurnReplyView } from "../../../../../shared/room-people.mts";

/** A message of a room, as far as a live event cares (the page's own `RoomTurn` is one). */
type LiveTurn = { id: string; replies?: TurnReplyView[] };
type LiveRoom<T extends LiveTurn> = { id: string; turns: T[] };

/** What the page should do about an event that the room in view can't take by itself. */
export type Applied<R> = { room: R; resync?: undefined } | { room: R; resync: true };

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
export function applyLive<T extends LiveTurn, R extends LiveRoom<T>>(room: R, event: RoomLiveEvent): Applied<R> {
  if (event.type === "turn" && event.roomId === room.id) {
    const turn = event.turn as unknown as T;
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
