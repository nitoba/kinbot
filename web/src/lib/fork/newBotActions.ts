// fork: making the bot the "New bot" dialog describes. Two calls, in this order, each retried alone: the bot
// (Threebot's `createBot`), then its access level (`PUT /api/bots/:slug/access`, which needs the bot to exist).
import { createBot, select, updateBot, useApp } from "../../store";
import type { Bot } from "../types";
import { setAccessLevel } from "./accessActions";
import { createInput, type NewBotDraft } from "./newBot";

/** The bot, and what went wrong after it was made, if anything (T3 didn't start its conversation). */
export type MadeBot = { bot: Bot; problem?: string };

/** The bot, made. The first bot of a profile is the main one and is pinned, as Threebot's dialog did. */
export async function createNewBot(draft: NewBotDraft, first: boolean): Promise<MadeBot> {
  const before = new Set(Object.keys(useApp.getState().bots));
  let bot: Bot;
  try {
    bot = await createBot(createInput(draft, first));
  } catch (error) {
    // `createBot` throws after the gateway made the bot when T3 never started its conversation. The bot is there
    // (the list was refreshed first), so another try would make a second one: hand it back with the problem instead.
    const made = Object.values(useApp.getState().bots).find(
      (candidate) => !before.has(candidate.slug) && candidate.name === draft.name.trim(),
    );
    if (!made) throw error;
    select(made.slug);
    return { bot: made, problem: error instanceof Error ? error.message : "T3 didn't start its conversation" };
  }
  if (first) await updateBot(bot.slug, { pinned: true }).catch(() => {});
  return { bot };
}

/** The level the person picked, saved on the bot. Full access is sent with the confirmation they gave. */
export function giveAccess(bot: Bot, draft: Pick<NewBotDraft, "access" | "fullAccessConfirmed">) {
  return setAccessLevel(bot, draft.access, draft.access === "full-access" && draft.fullAccessConfirmed);
}
