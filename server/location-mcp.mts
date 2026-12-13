// (#303) `location_ask`: a bot asks once where the person is, only when the request needs it ("is there a pharmacy open near me?").
// The call is recorded in the thread's history, which is where the page reads the card from, like `ui_show`; the card is Kinbot's
// ("Atlas wants to know where you are"), with Precise, Approximate and No. The browser asks for the position only after a tap,
// and the answer is the person's next message (shared/location-answer.mts): the coordinates go with that message and nowhere else.
// Nothing here keeps them: the gateway reads a chat's history only for whether the person said No, the page keeps no copy,
// and the bot is told not to save them.
//
// What the gateway enforces, not the bot (a prompt-injected bot ignores its own guide): the ask is refused in a room (the card
// isn't drawn there), in a turn nobody typed (a routine, another bot: no one is there to tap it), in a chat where the person
// already said No (read from the chat's own history, so it holds after a restart), and a second time in the same chat within
// 90 s. When the gateway can't tell which chat the bot is answering in, it refuses too.
import { readLocationAnswerId } from "../shared/location-answer.mts";
import { fromPerson } from "../shared/turn.mts";
import { latestPreview, type ThreadProjection } from "./thread-meta.mts";
import type { ExtraTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** The chat a bot's ask is for, as the gateway reads it; null when it can't tell (none or several of its chats are running). */
export type LocationTurn = {
  threadId: string;
  /** A room member's thread: its prompts are the room's, and the page draws no location card there. */
  room: boolean;
  /** The running turn answers the person's own message (not a routine's, another bot's or a program's). */
  fromPerson: boolean;
  /** The person already chose No on a location card in this chat. */
  declined: boolean;
};

/** What a chat's history says about asking where the person is: whether this turn is theirs, and whether they said No. */
export function readLocationTurn(projection: ThreadProjection | null | undefined, room: boolean) {
  const rows = projection?.turnItems ?? projection?.visibleTurnItems ?? [];
  const items = rows.map((row) => row?.item ?? row).filter(Boolean) as Record<string, any>[];
  const declined = items.some(
    (item) => item.type === "user_message" && fromPerson(item) && readLocationAnswerId(item.messageId)?.choice === "no",
  );
  return { fromPerson: !room && latestPreview(projection, () => null, room)?.turn?.fromPerson === true, declined };
}
const GUIDE = `Ask where the person is, once, only when their request can't be answered without it (places near them, directions from where they are, the weather or the time where they are). Never up front, never "just in case", never to personalise. If where they are is in the conversation already, use that.

The chat shows a card from Kinbot with three answers: Precise, Approximate (about 1 km) and No. Their choice arrives as their next message; carry on from it. The location is for that request only: never write it to memory, notes or files, and don't ask again in this conversation if they said no (ask for a neighbourhood in words if you still need one).`;

export const LOCATION_TOOLS = [
  {
    name: "location_ask",
    title: "Ask where the person is",
    description: GUIDE,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
] as const;

/** A second ask in the same chat this soon is a loop, not a new need: the first card is still in the chat. */
export const LOCATION_ASK_GAP_MS = 90_000;

/** Every refusal starts so: the page draws no card for an ask the gateway refused (web/src/lib/transcript.ts). */
export const NOT_ASKED = "Not asked:";

const refused = (text: string): ToolResult => ({
  content: [{ type: "text", text: `${NOT_ASKED} ${text}` }],
  isError: true,
});

export function createLocationTools({
  turnFor,
  log = (_line: string) => {},
  now = Date.now,
}: {
  /** The chat the bot is answering in right now, read from T3 (gateway.mts). */
  turnFor: (botSlug: string) => Promise<LocationTurn | null>;
  log?: (line: string) => void;
  now?: () => number;
}): ExtraTools {
  const lastAsk = new Map<string, number>();
  return {
    tools: LOCATION_TOOLS,
    instructions:
      "Also location_ask: asks where the person is, once, only when a request needs it; never store the answer.",
    async call(name, _args, context): Promise<ToolResult> {
      if (name !== "location_ask") return { content: [{ type: "text", text: `Unknown tool ${name}` }], isError: true };
      const bot = context.auth.botSlug;
      if (!bot) return refused("only a bot can ask where the person is.");
      const turn = await turnFor(bot).catch(() => null);
      const no = (why: string, text: string) => {
        log(`${bot}: location_ask refused (${why})`);
        return refused(text);
      };
      if (!turn)
        return no(
          "chat unknown",
          "Kinbot couldn't tell which chat you are answering in. Answer without the location, or ask for a neighbourhood in words.",
        );
      if (turn.room)
        return no(
          "room",
          "this is a room, where the location card isn't shown. Answer without it, or ask for a neighbourhood in words.",
        );
      if (!turn.fromPerson)
        return no(
          "nobody here",
          "nobody is here to answer: this turn wasn't started by the person (a routine or another bot did). Answer without the location.",
        );
      if (turn.declined)
        return no(
          "declined",
          "they already said no in this conversation. Don't ask again; ask for a neighbourhood in words if you still need one.",
        );
      const last = lastAsk.get(turn.threadId);
      if (last !== undefined && now() - last < LOCATION_ASK_GAP_MS)
        return no(
          `asked ${Math.round((now() - last) / 1000)} s ago`,
          "you just asked. The card is still in the chat: wait for their answer, which arrives as their next message.",
        );
      lastAsk.set(turn.threadId, now());
      for (const [chat, at] of lastAsk) if (now() - at >= LOCATION_ASK_GAP_MS) lastAsk.delete(chat);
      log(`${bot}: location_ask`);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              shown: true,
              note: "The card is in the chat. Their answer (precise, approximate, or no) arrives as their next message. Use it for this request only and never save it.",
            }),
          },
        ],
      };
    },
  };
}
