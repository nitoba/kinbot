// helper bots, made by the gateway. A bot used to make one by writing `<botsRoot>/<slug>/.bot/bot.json`, which needs
// write access to the whole bots' folder. With bots isolated a bot writes only its own folder and `.botapp`, so the Bot tools
// (`/mcp/bot`, beside the Vault's) have `bot_create`: it makes the bot through the same code as the owner's New bot (the colour, the
// face, the instructions' limits, the folder, the first session), and the brief reaches it as its first message "From <creator>: …".
// The Bot is the one its own bearer names (no thread id to pass); the shared legacy bearer is refused, as in the room tools.
import { passesForKinbot } from "../shared/bot-name.mts";
import avatarConfig from "../shared/avatar-config.json" with { type: "json" };
import { HELPER_BOTS_COPY, HELPER_BOTS_PER_DAY, type HelperBotsMode } from "../shared/helper-bots.mts";
import { instructionTextError, sanitizeInstructions } from "./instructions.mts";
import type { Bot } from "./main-bot.mts";
import type { BotRef, ExtraTools, McpAuth } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type ToolArgs = Record<string, unknown>;

const toolJson = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** The limits of the owner's New bot form (`web/src/lib/kinbot/newBot.ts`: name, role) and of an import (a name of at most 100). */
export const HELPER_NAME_MAX = 100;
export const HELPER_LABEL_MAX = 60;
const BRIEF_MAX = 20_000;
export { HELPER_BOTS_PER_DAY };
const DAY_MS = 24 * 60 * 60 * 1000;
/** The shapes the avatar engine draws, and the older names it still reads. */
const SHAPES = new Set([...avatarConfig.shapes, ...Object.keys(avatarConfig.shapeAliases)]);

export const HELPER_BOT_TOOLS = [
  {
    name: "bot_create",
    title: "Create a helper Bot",
    description:
      "Create a new helper Bot, only when a job needs a long-lived owner (for short parallel work use subagents). The gateway makes the Bot: it gets its own folder, memory and conversation, appears in the user's sidebar like any other Bot, gets `instructions` as its standing role and receives `brief` as its first message. You can't make a Bot by writing a folder: you write only to your own folder. Depending on your owner's setting the Bot is made at once (it returns its slug), your owner is asked (it returns at once with asked: true, and you get a message in this conversation when they decide), or it is refused. At most 5 a day, requests waiting on your owner included.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: `Its name (at most ${HELPER_NAME_MAX} characters).` },
        label: { type: "string", description: `A few words on its job (at most ${HELPER_LABEL_MAX} characters).` },
        shape: { type: "string", description: `Its face: one of ${avatarConfig.shapes.join(", ")}. Default ball.` },
        color: { type: "string", description: "A colour name, or #rrggbb. Default teal." },
        instructions: { type: "string", description: "Its standing role and rules; they stay." },
        brief: {
          type: "string",
          description: "Its first task; delivered once as its first message, and not kept as an instruction.",
        },
      },
      required: ["name"],
    },
  },
] as const;

/** What the gateway's own create takes (the owner's `POST /api/bots`), plus who made it and what to tell it first. */
export type HelperBotInput = {
  name: string;
  label?: string;
  shape?: string;
  color?: string;
  section: string | null;
  instructions?: string;
};
export type HelperBotOrigin = { createdBy: string; brief?: string };

/**
 * Who made a helper, as its first message and its profile say it: the creator's name and its slug. The name is the creator's own to
 * change (a bot renames itself in its `.bot/bot.json`, as its instructions say), so it is cleaned and the slug, which is the folder's
 * name and no bot can set, goes with it: a bot named "Bruno" still reads "Bruno (bot mallory)".
 */
export const creatorLabel = (creator: { name: string; slug: string }) =>
  `${
    creator.name
      .replace(/[\p{C}\s]+/gu, " ")
      .trim()
      .slice(0, 60) || creator.slug
  } (bot ${creator.slug})`;

const text = (value: unknown, field: string, max: number): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Error(`${field} is limited to ${max.toLocaleString("en-US")} characters.`);
  return trimmed || undefined;
};

/** The arguments a bot passed, checked the way the owner's form checks its own (the gateway checks the colour, the face and the instructions' length when it makes the bot). */
export function helperBotInput(
  args: ToolArgs,
  creator: Pick<Bot, "section">,
): { input: HelperBotInput; brief?: string } {
  const name = text(args.name, "name", HELPER_NAME_MAX);
  if (!name) throw new Error(`Enter a name of at most ${HELPER_NAME_MAX} characters.`);
  // The person reads it on a card Kinbot seals (#197).
  if (passesForKinbot(name)) throw new Error("That name is Kinbot's own. Pick another one.");
  const shape = text(args.shape, "shape", 40);
  if (shape && !SHAPES.has(shape)) throw new Error(`shape must be one of ${avatarConfig.shapes.join(", ")}.`);
  const label = text(args.label, "label", HELPER_LABEL_MAX);
  if (label && passesForKinbot(label)) throw new Error("That label reads as Kinbot itself. Pick another one.");
  const color = text(args.color, "color", 40);
  // As long as a brief at most, and within what the owner's New bot takes, so a bot isn't told "asked" about one that can't be made.
  const instructions = text(args.instructions, "instructions", BRIEF_MAX);
  const instructionsError = instructions ? instructionTextError(sanitizeInstructions(instructions)) : null;
  if (instructionsError) throw new Error(instructionsError);
  const input: HelperBotInput = {
    name,
    section: typeof creator.section === "string" ? creator.section : null,
    ...(label ? { label } : {}),
    ...(shape ? { shape } : {}),
    ...(color ? { color } : {}),
    ...(instructions ? { instructions } : {}),
  };
  const brief = text(args.brief, "brief", BRIEF_MAX);
  return { input, ...(brief ? { brief } : {}) };
}

/** `getBot` and `create` are the gateway's (`createBot`, under the lock every creation takes). */
export function createHelperBotTools({
  getBot,
  create,
  mode = async () => "always",
  ask = async () => {
    throw new Error("Asking the owner isn't set up here.");
  },
  used,
  audit = () => {},
  now = Date.now,
  log = (_line: string) => {},
}: {
  getBot: (slug: string) => Promise<Pick<Bot, "slug" | "name" | "section"> | null>;
  create: (input: HelperBotInput, origin: HelperBotOrigin) => Promise<{ slug: string; name: string }>;
  /** The owner's setting, read at every call (Settings › Permissions › "Bots can make helper bots"). */
  mode?: () => Promise<HelperBotsMode>;
  /** With "Ask me first": puts the request in Needs you. Returns at once; the owner's answer reaches the bot as a message. */
  ask?: (creator: Pick<Bot, "slug" | "name">, input: HelperBotInput, brief?: string) => Promise<{ id: string }>;
  /** What counts toward this bot's daily cap since an ISO time: the bots it made (the audit's `bot_create` rows) and the requests waiting on the owner, counted together. */
  used: (botSlug: string, since: string) => Promise<number>;
  /** One row per creation and per refusal (action `bot_create`; status `ok` or `denied`). */
  audit?: (entry: {
    botSlug: string;
    target: string | null;
    status: "ok" | "denied";
    action?: "bot_create";
    details: Record<string, unknown>;
  }) => void;
  now?: () => number;
  log?: (line: string) => void;
}): ExtraTools {
  // One at a time, so two calls together can't both pass the count.
  let queue: Promise<unknown> = Promise.resolve();
  const one = <T,>(job: () => Promise<T>): Promise<T> => {
    const result = queue.then(job, job);
    queue = result.catch(() => {});
    return result;
  };
  return {
    tools: HELPER_BOT_TOOLS,
    instructions:
      "Also bot_create: it makes a helper Bot, or asks your owner to (the gateway does it; you can't write other Bots' folders).",
    async call(
      name: string,
      args: ToolArgs = {},
      context: { botFor?: (threadId: unknown) => Promise<BotRef>; auth: McpAuth },
    ): Promise<ToolResult> {
      try {
        if (name !== "bot_create") return toolError(`Unknown tool ${name}`);
        if (!context.auth.botSlug)
          return toolError("Only a Bot's own tools can create a Bot: this connection doesn't name one.");
        // Who is asking is the bearer's Bot, never a name or a thread id the caller says.
        const creator = await getBot(context.auth.botSlug);
        if (!creator) return toolError("Your own Bot wasn't found.");
        const { input, brief } = helperBotInput(args, creator);
        return await one(async () => {
          const setting = await mode();
          if (setting === "never") {
            audit({
              botSlug: creator.slug,
              target: input.name,
              status: "denied",
              details: { reason: "setting is Never" },
            });
            return toolError(HELPER_BOTS_COPY.tool.never);
          }
          // Made in the last 24 hours (the audit's creations) plus the ones waiting on the owner: asking can't get round the cap.
          const made = await used(creator.slug, new Date(now() - DAY_MS).toISOString());
          if (made >= HELPER_BOTS_PER_DAY) {
            audit({
              botSlug: creator.slug,
              target: input.name,
              status: "denied",
              details: { reason: "daily limit", limit: HELPER_BOTS_PER_DAY },
            });
            return toolError(HELPER_BOTS_COPY.tool.cap(HELPER_BOTS_PER_DAY));
          }
          if (setting === "ask") {
            const request = await ask(creator, input, brief);
            log(`${creator.slug}: bot_create asked ${request.id}`);
            return toolJson({ asked: true, requestId: request.id, note: HELPER_BOTS_COPY.tool.asked });
          }
          const created = await create(input, { createdBy: creatorLabel(creator), ...(brief ? { brief } : {}) });
          audit({
            botSlug: creator.slug,
            target: created.slug,
            status: "ok",
            details: {
              name: created.name,
              brief: Boolean(brief),
              instructions: Boolean(input.instructions),
              section: input.section,
            },
          });
          log(`${creator.slug}: bot_create ${created.slug}`);
          return toolJson({
            slug: created.slug,
            name: created.name,
            note: "It appears in the sidebar in a few seconds; its first conversation starts by itself and it receives the brief there.",
          });
        });
      } catch (error) {
        return toolError(String((error as { message?: unknown } | null | undefined)?.message ?? error));
      }
    },
  };
}
