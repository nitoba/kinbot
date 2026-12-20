// A person's rooms, live (organizations stage 2.6; the channel is `GET /api/room-live`, docs/internals.md "People in rooms"). The
// gateway tells what changes in the rooms they may open: a new message, each bot's part of an answer (status, what it is doing,
// the words so far), what the bots wait on, a room given, taken or changed. The page reads a room when it opens it and then keeps it
// by these events (`applyLive`, roomLiveModel.ts): nothing asks again while the channel is open (`liveOpen`), and a reconnect,
// `resync` or a gap reads the room once. This file is the connection.
import type { RoomLiveEvent } from "../../../../../shared/room-people.mts";
import { openEventSource } from "../../pageKey.ts";
import { resetRoomRequestsForTest } from "./roomLiveModel.ts";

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
/** Which channel: the rooms' (`/api/room-live`) or a person's private chats' (`/api/dm-live`). Only one is open at a time. */
let channel = "/api/room-live";

/** Whether the channel is open now: the page does not read the room again meanwhile. */
export const liveOpen = () => connected;

const TYPES = ["hello", "turn", "reply", "requests", "room", "resync", "end"] as const;

function connect() {
  if (source || !handlers || typeof EventSource === "undefined") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const es = openEventSource(channel);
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
export function startRoomLive(next: RoomLiveHandlers, path = "/api/room-live"): () => void {
  if (path !== channel && source) {
    // A page of another kind took over: the old channel is let go of before the new one opens.
    source.close();
    source = null;
    connected = false;
    opened = false;
  }
  channel = path;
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
  channel = "/api/room-live";
  resetRoomRequestsForTest();
}
