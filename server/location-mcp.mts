// (#303) `location_ask`: a bot asks once where the person is, only when the request needs it ("is there a pharmacy open near me?").
// The call is recorded in the thread's history, which is where the page reads the card from, like `ui_show`; the card is Kinbot's
// ("Atlas wants to know where you are"), with Precise, Approximate and No. The browser asks for the position only after a tap,
// and the answer is the person's next message (shared/location-answer.mts): the coordinates go with that message and nowhere else.
// Nothing here keeps them: the gateway never sees the answer, the page keeps no copy, and the bot is told not to save it.
import type { ExtraTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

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

/** A second ask from the same bot this soon is a loop, not a new need: the first card is still in the chat. */
export const LOCATION_ASK_GAP_MS = 90_000;

export function createLocationTools({
  log = (_line: string) => {},
  now = Date.now,
}: { log?: (line: string) => void; now?: () => number } = {}): ExtraTools {
  const lastAsk = new Map<string, number>();
  return {
    tools: LOCATION_TOOLS,
    instructions:
      "Also location_ask: asks where the person is, once, only when a request needs it; never store the answer.",
    async call(name, _args, context): Promise<ToolResult> {
      if (name !== "location_ask")
        return { content: [{ type: "text", text: `Unknown tool ${name}` }], isError: true };
      const bot = context.auth.botSlug ?? "bot";
      const last = lastAsk.get(bot);
      if (last !== undefined && now() - last < LOCATION_ASK_GAP_MS) {
        log(`${bot}: location_ask refused (asked ${Math.round((now() - last) / 1000)} s ago)`);
        return {
          content: [
            {
              type: "text",
              text: "You just asked. The card is still in the chat: wait for their answer, which arrives as their next message.",
            },
          ],
          isError: true,
        };
      }
      lastAsk.set(bot, now());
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
