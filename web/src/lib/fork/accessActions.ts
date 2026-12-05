// fork: changing a bot's access level. The gateway saves it (in its own state, not the bot's bot.json) and applies it
// to every thread of the bot, one change at a time, so the level shown and T3's runtime mode can't drift apart.
import type { AccessLevel } from "../../../../shared/access-level.mts";
import { api } from "../api";
import { refreshBots } from "../../store/botsSlice";
import type { Bot } from "../types";

/**
 * Saves the level (null: use the default). Throws when T3 refused part of it; the level is still saved, so retrying is safe.
 * `confirmFullAccess` is sent only after the user confirmed: the gateway answers 409 ({@link needsConfirmation}) to a raise
 * to Full access without it, whatever this page thought the bot's level was.
 */
export async function setAccessLevel(bot: Bot, level: AccessLevel | null, confirmFullAccess = false) {
  try {
    await api.setBotAccess(bot.slug, level, confirmFullAccess);
  } finally {
    await refreshBots().catch(() => {});
  }
}

/** The gateway wants the Full access confirmation (this page was out of date about the bot's level). */
export const needsConfirmation = (error: unknown) => (error as { status?: number } | null)?.status === 409;

/**
 * Asks the gateway to apply the bot's saved level to its threads again. Called after a thread was created or reopened:
 * the mode this page gave it came from what it knew, and the gateway is the one place that enforces the saved level.
 * Failing is not fatal: the next apply, reconnect or startup finishes the job.
 */
export async function applyAccessLevel(slug: string) {
  await api.applyBotAccess(slug).catch(() => {});
}
