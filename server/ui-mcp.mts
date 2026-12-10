// (#204) `ui_show`: a bot draws a card in the chat (Generative UI). The bot sends a spec composed from the catalog in
// `shared/ui-spec.mts`; the gateway checks it on the spot and, when it is wrong, answers with every problem so the bot can
// fix the spec and call again (the person sees only a quiet line, "Couldn't draw the interface", and a second failure
// makes the bot answer in text). A good spec is recorded as this tool call in the thread's history, which is where the page
// reads the card from, in the chat, after a reload, in a room and in an archived chat. The tool shows and nothing else:
// what the person taps becomes a chat message (`shared/ui-answer.mts`), never an approval, a command or a sign-in.
import { checkUiSpec, describeCatalog, UI_LIMITS } from "../shared/ui-spec.mts";
import type { ExtraTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const GUIDE = `Draw a card in the chat: choices to compare, a form, a schedule, a chart, a table, a process. Use it only when it helps the person decide or fill something in faster than text would; a plain answer stays plain text, and a big free-form page stays html_render.

The spec is { "root": "<key>", "elements": { "<key>": { "type": "...", "props": {...}, "children": ["<key>", ...] } } }. The root is a Card; its children are the body and its slots.footer lists its buttons (at most 3, at most one primary or danger: the card ends in one main action). Each element is used once. Up to ${UI_LIMITS.nodes} elements, ${UI_LIMITS.depth} deep, ${UI_LIMITS.bytes} bytes.

A tap on a button becomes a chat message from the person (its answer, with their choices filled in), and the card collapses to a receipt; you continue from that message. It can't approve, run or sign in anything. Ask for a secret with request_secret, never here: there is no password field, no lock or shield icon, and the "Kinbot request" look is drawn only by Kinbot. All text is plain text. Pictures must be https and the person chooses to load them.

If the spec is refused you get every problem back: fix them and call again. If it fails twice, answer in text.

Pieces:
${describeCatalog()}`;

export const UI_TOOLS = [
  {
    name: "ui_show",
    title: "Show a card",
    description: GUIDE,
    inputSchema: {
      type: "object",
      properties: {
        spec: {
          // An object; the gateway takes it as JSON text too, since a model often sends it that way.
          type: ["object", "string"],
          description: "The card: { root, elements }. See the tool's description for the pieces.",
          properties: { root: { type: "string" }, elements: { type: "object" } },
          required: ["root", "elements"],
        },
      },
      required: ["spec"],
    },
  },
] as const;

const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** The `ui_show` tool, listed beside the Vault's on the Bots' tool server. */
export function createUiTools({ log = (_line: string) => {} }: { log?: (line: string) => void } = {}): ExtraTools {
  return {
    tools: UI_TOOLS,
    instructions:
      "Also ui_show: draws a card in the chat (choices, forms, charts, tables, steps). It is validated; fix what it reports and call again.",
    async call(name, args, context): Promise<ToolResult> {
      if (name !== "ui_show") return toolError(`Unknown tool ${name}`);
      const checked = checkUiSpec((args as { spec?: unknown } | undefined)?.spec);
      if (!checked.ok) {
        log(`${context.auth.botSlug ?? "bot"}: ui_show refused (${checked.errors.length} problems)`);
        return toolError(
          `The card wasn't drawn. Fix these and call ui_show again:\n${checked.errors.map((line) => `- ${line}`).join("\n")}`,
        );
      }
      log(`${context.auth.botSlug ?? "bot"}: ui_show ${Object.keys(checked.spec.elements).length} elements`);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              shown: true,
              note: "The card is in the chat. Don't repeat what it shows. The person's answer arrives as their next message; carry on from it.",
            }),
          },
        ],
      };
    },
  };
}
