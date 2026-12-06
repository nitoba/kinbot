// fork: the calls behind "who works with whom" (delivery 7). Three sources, each read on its own so one that fails never
// hides the others: the gateway's timed Bot-to-Bot messages, the channel list (its bot-opened discussions) and, for each
// roundtable room with recent turns, its turns. What each one means is in `botTalk.ts`.
import { apiRequest } from "../api";
import { fetchRoom, fetchRooms, type RoomSummary } from "../rooms";
import { TALK_RANGES, type BotTalkMessage, type RoundtableRoom } from "./botTalk.ts";

export type TalkSource = "messages" | "rooms";

export type TalkSnapshot = {
  messages: BotTalkMessage[];
  /** Bots whose main conversation the gateway hasn't finished reading, so their counts may still grow. */
  unread: string[];
  rooms: RoomSummary[];
  roundtables: RoundtableRoom[];
  /** Sources that failed this time; the lists above are empty for them. */
  failed: TalkSource[];
};

const LONGEST_MS = Math.max(...TALK_RANGES.map((range) => range.ms));
/** Rooms are read this many at a time. */
const ROOMS_AT_ONCE = 4;

const MESSAGE_FIELDS = ["id", "from", "to", "at", "threadId"] as const;
const isMessage = (value: unknown): value is BotTalkMessage =>
  typeof value === "object" &&
  value !== null &&
  MESSAGE_FIELDS.every((field) => typeof (value as Record<string, unknown>)[field] === "string");

/**
 * The gateway's timed messages. Another shape (an older gateway) is a failed source, never a crash further in. A message
 * missing a field is dropped, like a non-string in `unread`: one bad entry shouldn't hide every other exchange.
 */
export async function fetchBotTalk(signal?: AbortSignal) {
  const body = await apiRequest<{ messages?: unknown; unread?: unknown }>("/api/bot-talk", signal ? { signal } : {});
  if (!Array.isArray(body?.messages)) throw new Error("The gateway answered /api/bot-talk without its messages.");
  const unread = Array.isArray(body.unread)
    ? body.unread.filter((slug): slug is string => typeof slug === "string")
    : [];
  return { messages: body.messages.filter(isMessage), unread };
}

/** A roundtable room worth reading: it had a turn inside the longest range. */
const recentRoundtable = (room: RoomSummary, now: number) => {
  const at = Date.parse(room.lastTurnAt ?? "");
  return room.mode === "roundtable" && Number.isFinite(at) && at >= now - LONGEST_MS;
};

async function roundtablesOf(rooms: RoomSummary[], now: number, signal?: AbortSignal): Promise<RoundtableRoom[]> {
  const wanted = rooms.filter((room) => recentRoundtable(room, now));
  const views: RoundtableRoom[] = [];
  for (let from = 0; from < wanted.length; from += ROOMS_AT_ONCE) {
    const batch = await Promise.all(wanted.slice(from, from + ROOMS_AT_ONCE).map((room) => fetchRoom(room.id, signal)));
    views.push(...batch);
  }
  return views;
}

export async function loadBotTalk(now: number, signal?: AbortSignal): Promise<TalkSnapshot> {
  const [messages, rooms] = await Promise.allSettled([
    fetchBotTalk(signal),
    fetchRooms(signal).then(async (list) => ({ list, views: await roundtablesOf(list, now, signal) })),
  ]);
  const failed: TalkSource[] = [];
  if (messages.status === "rejected") failed.push("messages");
  if (rooms.status === "rejected") failed.push("rooms");
  return {
    messages: messages.status === "fulfilled" ? messages.value.messages : [],
    unread: messages.status === "fulfilled" ? messages.value.unread : [],
    rooms: rooms.status === "fulfilled" ? rooms.value.list : [],
    roundtables: rooms.status === "fulfilled" ? rooms.value.views : [],
    failed,
  };
}
