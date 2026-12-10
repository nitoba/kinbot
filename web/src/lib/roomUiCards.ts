// (#204) The cards the members of a room drew with `ui_show`, ready to draw in the room. Each is read from the member's own
// thread (the recorded call), like in a one-to-one chat; what differs is the answer. In a room it is a room message that names
// the card (`answersCard`), the first answer wins, and the card is closed once the person wrote anything else after it.
import { buildEntries, type Entry } from "./transcript";
import type { MemberView, RoomTurn, RoomView } from "./rooms";
import type { Bot, RuntimeRequest, TurnItem } from "./types";

type UiEntry = Extract<Entry, { kind: "ui-card" }>;
export type RoomUiCard = {
  kind: "ui";
  id: string;
  at: string;
  member: MemberView;
  threadId: string;
  entry: UiEntry;
};

type ThreadSlice = { items: Record<string, TurnItem>; requests?: Record<string, RuntimeRequest> };

/** What a member's thread drew, kept until that thread changes: a word streamed in another one rebuilds nothing. */
const drawn = new WeakMap<object, { requests: unknown; bot: Bot; entries: UiEntry[] }>();
function drawnIn(data: ThreadSlice, bot: Bot): UiEntry[] {
  const kept = drawn.get(data.items);
  if (kept && kept.requests === data.requests && kept.bot === bot) return kept.entries;
  const entries = buildEntries(Object.values(data.items), {
    bot,
    botsByThread: new Map<string, Bot>(),
    tasks: [],
    requests: data.requests ?? {},
  }).filter((entry): entry is UiEntry => entry.kind === "ui-card");
  drawn.set(data.items, { requests: data.requests, bot, entries });
  return entries;
}

const sameCard = (turn: RoomTurn, threadId: string, itemId: string) =>
  turn.answersCard?.threadId === threadId && turn.answersCard.itemId === itemId;

/**
 * The room's cards, oldest first. A card from a run the room never recorded (a message sent straight into the member's own
 * thread) is left out when `knownRuns` is given, as for the other cards of a room.
 */
export function roomUiCards(
  room: Pick<RoomView, "members" | "turns"> | null,
  threadData: Record<string, ThreadSlice>,
  bots: Record<string, Bot>,
  knownRuns?: Set<string>,
): RoomUiCard[] {
  if (!room) return [];
  const cards: RoomUiCard[] = [];
  for (const member of room.members) {
    const threadId = member.threadId;
    const data = threadId ? threadData[threadId] : undefined;
    const bot = bots[member.slug];
    if (!threadId || !data || !bot) continue;
    for (const entry of drawnIn(data, bot)) {
      if (knownRuns && (!entry.runId || !knownRuns.has(entry.runId))) continue;
      const answeredBy = room.turns.find((turn) => sameCard(turn, threadId, entry.id));
      const at = Date.parse(entry.at);
      cards.push({
        kind: "ui",
        id: `ui:${threadId}:${entry.id}`,
        at: entry.at,
        member,
        threadId,
        entry: {
          ...entry,
          // The member's thread holds only what the room sent it: the answer and what closes the card come from the room's own turns.
          answer: answeredBy ? { messageId: `room:${answeredBy.id}`, text: answeredBy.text, at: answeredBy.at } : null,
          moved: !answeredBy && room.turns.some((turn) => !turn.answersCard && Date.parse(turn.at) > at),
        },
      });
    }
  }
  return cards.toSorted((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}
