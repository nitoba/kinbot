// (#204) `ui_show`: a bot draws a card in the chat (Generative UI). The bot sends a spec composed from the catalog in
// `shared/ui-spec.mts`; the gateway checks it on the spot and, when it is wrong, answers with every problem so the bot can
// fix the spec and call again (the person sees only a quiet line, "Couldn't draw the interface", and a second failure
// makes the bot answer in text). A good spec is recorded as this tool call in the thread's history, which is where the page
// reads the card from, in the chat, after a reload, in a room and in an archived chat. The tool shows and nothing else:
// what the person taps becomes a chat message (`shared/ui-answer.mts`), never an approval, a command or a sign-in.
import { checkUiSpec, describeCatalog, UI_CATALOG, UI_LIMITS } from "../shared/ui-spec.mts";
import type { ExtraTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

// Some agents read only the first 2,048 characters of a tool's description, so it stays under that and shows one card; the
// pieces are in the description of the `spec` parameter, which is sent whole.
const GUIDE = `Draw a card in the chat: choices to compare, a form, a schedule, a chart, a table, the steps of a process. Use it when it helps the person decide or fill something in faster than text; a plain answer stays plain text and a big free-form page stays html_render. If you can't continue without the answer, use the question tool instead.

spec = { "root": key, "elements": { key: { "type", "props", "children": [keys] } } }. The root is a Card: its children are the body, its slots.footer lists its buttons (at most 3, one primary or danger). Each element is used once. Example:
{"root":"c","elements":{"c":{"type":"Card","props":{"title":"Pick a plan"},"children":["plan"],"slots":{"footer":["go"]}},"plan":{"type":"Choice","props":{"name":"plan","layout":"rows"},"children":["a","b"]},"a":{"type":"Option","props":{"value":"a","label":"Plan A","trailing":"$29"}},"b":{"type":"Option","props":{"value":"b","label":"Plan B","trailing":"$42"}},"go":{"type":"Button","props":{"label":"Continue","variant":"primary","answer":"I'll take {plan}"}}}}

A tap sends a chat message from the person (they see its text first); continue from it. It never approves, runs or signs in anything. Never ask for a password, code or key: use request_secret. Never sign a card as Kinbot. Text is plain text.

If it is refused you get every problem: fix them and call again; after two refusals answer in text. The pieces (${Object.keys(UI_CATALOG).join(", ")}) and their props are in the description of spec.`;

const PIECES = `The card: { root, elements }. At most ${UI_LIMITS.nodes} elements, ${UI_LIMITS.depth} deep, ${UI_LIMITS.bytes} bytes. The pieces:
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
          description: PIECES,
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
