// fork: making the bot the "New bot" dialog describes. Two calls, in this order, each retried alone: the bot
// (Threebot's `createBot`), then its access level (`PUT /api/bots/:slug/access`, which needs the bot to exist).
import { createBot, select, updateBot, useApp } from "../../store";
import type { Bot } from "../types";
import { setAccessLevel } from "./accessActions";
import { createInput, type NewBotDraft } from "./newBot";

/** The bot, and what went wrong after it was made, if anything (T3 didn't start its conversation). */
export type MadeBot = { bot: Bot; problem?: string };

/**
 * The bot, made. `requestId` is the form's key, made when it opened and sent with every try: the gateway answers a
 * repeat with the bot it already made, so a create whose answer was lost is retried without making a second one.
 * The first bot of a profile is the main one and is pinned, as Threebot's dialog did.
 */
export async function createNewBot(draft: NewBotDraft, first: boolean, requestId: string): Promise<MadeBot> {
  let bot: Bot;
  try {
    bot = await createBot({ ...createInput(draft, first), requestId });
  } catch (error) {
    // `createBot` throws after the gateway made the bot when T3 never started its conversation, and hands that
    // bot back on the error: keep it (by its slug) with the problem instead of trying again.
    const made = (error as { bot?: Bot } | null)?.bot;
    if (!made) throw error;
    select(made.slug);
    return { bot: useApp.getState().bots[made.slug] ?? made, problem: (error as Error).message };
  }
  if (first) await updateBot(bot.slug, { pinned: true }).catch(() => {});
  return { bot };
}

/** The level the person picked, saved on the bot. Full access is sent with the confirmation they gave. */
export function giveAccess(bot: Bot, draft: Pick<NewBotDraft, "access" | "fullAccessConfirmed">) {
  return setAccessLevel(bot, draft.access, draft.access === "full-access" && draft.fullAccessConfirmed);
}
