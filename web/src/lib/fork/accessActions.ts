// fork: changing a bot's access level. The gateway saves it (in its own state, not the bot's bot.json) and applies it
// to every thread of the bot, one change at a time, so the level shown and T3's runtime mode can't drift apart.
import type { AccessLevel } from "../../../../shared/access-level.mts";
import { api } from "../api";
import { refreshBots } from "../../store/botsSlice";
import type { Bot } from "../types";

/** Saves the level (null: use the default). Throws when T3 refused part of it; the level is still saved, so retrying is safe. */
export async function setAccessLevel(bot: Bot, level: AccessLevel | null) {
  try {
    await api.setBotAccess(bot.slug, level);
  } finally {
    await refreshBots().catch(() => {});
  }
}
