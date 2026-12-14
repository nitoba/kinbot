// (#307) The dashboard's tools on the Bots' own tool server ("bot"):
//   dashboard_pin: the person asked in the chat ("pin this to my dashboard"); the chat shows it as one line with Undo.
//   dashboard_suggest: the bot noticed the person keeps asking the same thing; the chat shows "Want me to pin this and keep it
//     up to date?" with Pin and No. It is refused for a card the person already said no to, and a bot never pins on its own.
//   dashboard_card_read / dashboard_card_update: what the card's routine uses to draw it again with new numbers.
import { DASHBOARD_LIMITS, DEFAULT_TIME, TIME } from "../shared/dashboard.mts";
import { checkUiSpec, describeCatalog } from "../shared/ui-spec.mts";
import type { Dashboard } from "./dashboard.mts";
import type { ExtraTools, McpAuth } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Args = Record<string, unknown>;

const threadId = {
  type: "string",
  description: "Your main conversation's T3 thread id (in AGENTS.md, or mainThreadId in .bot/bot.json).",
};
const spec = {
  type: ["object", "string"],
  description: `The card, as for ui_show: { root, elements }. A card to look at (figures, a table, a chart, a list); fields and buttons don't work on the dashboard. The pieces:\n${describeCatalog()}`,
  properties: { root: { type: "string" }, elements: { type: "object" } },
  required: ["root", "elements"],
};
const ask = {
  type: "string",
  description: `The question the card answers, as the person would ask it ("How much did I spend this month?"), at most ${DASHBOARD_LIMITS.ask} characters: the routine asks it again on each refresh.`,
};
const cardId = { type: "string", description: "The card's id (card_…), from the routine's prompt." };

export const DASHBOARD_TOOLS = [
  {
    name: "dashboard_pin",
    title: "Pin a card to the person's dashboard",
    description:
      'Only when the person asks you to ("pin this to my dashboard"): pins a card to their dashboard and, unless they said otherwise, keeps it up to date with a daily routine of yours that asks the same question again. Never on your own initiative: to offer it, use dashboard_suggest. The chat shows it as one line with Undo; don\'t describe it again.',
    inputSchema: {
      type: "object",
      properties: {
        threadId,
        spec,
        ask,
        tab: {
          type: "string",
          description: `The tab's name ("Money"), at most ${DASHBOARD_LIMITS.tabName} characters; the first tab when left out.`,
        },
        keepUpToDate: { type: "boolean", description: "Refresh it every day (default true)." },
        time: {
          type: "string",
          description: `When to refresh it, HH:MM in the person's time (default ${DEFAULT_TIME}).`,
        },
      },
      required: ["threadId", "spec", "ask"],
    },
  },
  {
    name: "dashboard_suggest",
    title: "Offer to pin a card to the dashboard",
    description:
      "When the person keeps asking you the same thing (the third time in a week, say), offer once to pin the card to their dashboard and keep it up to date. The chat shows the offer with Pin and No; the person decides there, so don't ask again in words. After a No it is refused for that card: don't offer it again.",
    inputSchema: {
      type: "object",
      properties: { threadId, spec, ask },
      required: ["threadId", "spec", "ask"],
    },
  },
  {
    name: "dashboard_card_read",
    title: "Read a dashboard card",
    description: "The card as it is on the dashboard now (its spec, the question it answers), to draw it again.",
    inputSchema: { type: "object", properties: { cardId, threadId }, required: ["cardId"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "dashboard_card_update",
    title: "Update a dashboard card",
    description:
      'Replace a dashboard card of yours with the same card and new numbers (spec), or say nothing changed (unchanged: true), or say why you couldn\'t (failed: "app" with app, or "other", and why). Used by the card\'s routine.',
    inputSchema: {
      type: "object",
      properties: {
        cardId,
        threadId,
        spec,
        unchanged: { type: "boolean" },
        failed: { type: "string", enum: ["app", "other"] },
        app: { type: "string", description: 'The app that is disconnected, by its name ("Gmail").' },
        why: {
          type: "string",
          description: `One short line in the person's language, at most ${DASHBOARD_LIMITS.why} characters.`,
        },
      },
      required: ["cardId"],
    },
  },
] as const;

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** The spec as a model sends it: an object, or the same as JSON text. */
const specOf = (value: unknown) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

/** The calling bot: its own key says who it is; the shared key needs its main thread id. */
async function whoCalls(args: Args, context: { botFor: (id: unknown) => Promise<{ slug: string }>; auth: McpAuth }) {
  if (context.auth.botSlug && args.threadId === undefined) return context.auth.botSlug;
  return (await context.botFor(args.threadId)).slug;
}

export function createDashboardTools({
  dashboard,
  log = () => {},
}: {
  dashboard: Dashboard;
  log?: (line: string) => void;
}): ExtraTools {
  return {
    tools: DASHBOARD_TOOLS,
    instructions:
      "Also dashboard_pin (only when the person asks to pin a card to their dashboard), dashboard_suggest (offer it when they keep asking the same thing; never pin on your own) and dashboard_card_read / dashboard_card_update (what a card's routine uses to keep it fresh).",
    async call(name, args: Args, context): Promise<ToolResult> {
      try {
        const bot = await whoCalls(args, context);
        switch (name) {
          case "dashboard_pin":
          case "dashboard_suggest": {
            const checked = checkUiSpec(specOf(args.spec));
            if (!checked.ok)
              return fail(
                `The card wasn't pinned. Fix these and call again:\n${checked.errors.map((line) => `- ${line}`).join("\n")}`,
              );
            const title = String(checked.spec.elements[checked.spec.root]?.props.title ?? "");
            const view = await dashboard.view();
            const pinned = view.cards.find((card) => card.bot === bot && card.title === title);
            if (name === "dashboard_suggest") {
              if (pinned) return fail("Not suggested: that card is already on the dashboard.");
              if (await dashboard.declined(bot, title))
                return fail("Not suggested: the person said no to pinning this card. Don't offer it again.");
              log(`${bot}: dashboard_suggest`);
              return json({
                shown: true,
                note: "The offer is in the chat with Pin and No. Don't ask again in words; carry on.",
              });
            }
            const time = typeof args.time === "string" && TIME.test(args.time) ? args.time : DEFAULT_TIME;
            const result = await dashboard.pin({
              bot,
              threadId: String(args.threadId ?? ""),
              spec: checked.spec,
              ask: args.ask,
              tabName: args.tab,
              keep: args.keepUpToDate !== false,
              time,
            });
            log(`${bot}: dashboard_pin ${result.card.id}`);
            if ("already" in result)
              return json({
                pinned: true,
                already: true,
                cardId: result.card.id,
                note: "That card is already on the dashboard; nothing changed. Say so in a few words at most.",
              });
            return json({
              pinned: true,
              cardId: result.card.id,
              keptUpToDate: !!result.card.routine,
              ...(result.routineError ? { routineError: result.routineError } : {}),
              note: result.card.routine
                ? `Pinned, refreshed every day at ${result.card.routine.time}. The chat shows it with Undo; say it in a few words at most.`
                : "Pinned as it is. The chat shows it with Undo; say it in a few words at most.",
            });
          }
          case "dashboard_card_read": {
            const card = await dashboard.card(String(args.cardId ?? ""));
            if (!card || card.bot !== bot) return fail("No card of yours with that id is on the dashboard.");
            return json({
              cardId: card.id,
              title: card.title,
              ask: card.ask,
              spec: card.spec,
              updatedAt: card.updatedAt,
              // For routine_check_set: a run with nothing new then costs nothing (#296).
              routineId: card.routine?.taskId ?? null,
            });
          }
          case "dashboard_card_update": {
            const failed = args.failed === "app" || args.failed === "other" ? args.failed : null;
            if (!failed && args.unchanged !== true && args.spec === undefined)
              return fail('Send spec (the card again), unchanged: true, or failed: "app" | "other" with why.');
            const card = await dashboard.botUpdate(String(args.cardId ?? ""), bot, {
              ...(failed ? { failed: { reason: failed, why: args.why, app: args.app } } : {}),
              ...(args.unchanged === true ? { unchanged: true } : {}),
              ...(args.spec !== undefined ? { spec: specOf(args.spec) } : {}),
            });
            log(`${bot}: dashboard_card_update ${card.id}${failed ? ` (${failed})` : ""}`);
            return json({ updated: !failed, note: "Done. Nothing else to write here." });
          }
          default:
            return fail(`Unknown tool ${name}`);
        }
      } catch (error) {
        return fail(String((error as { message?: unknown } | null)?.message ?? error));
      }
    },
  };
}
