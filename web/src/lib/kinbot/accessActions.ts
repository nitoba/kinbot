// Changing a bot's access level. The gateway saves it (in its own state, not the bot's bot.json) and applies it
// to every thread of the bot, one change at a time, so the level shown and T3's runtime mode can't drift apart.
// A chat created or reopened from the app goes through the gateway too (lib/kinbot/chatActions.ts), which puts it at the
// bot's level before it is live.
import type { AccessLevel } from "../../../../shared/access-level.mts";
import { api } from "../api";
import { refreshBots, saveSettings } from "../../store/botsSlice";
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

/**
 * Saves the default level. `confirmed`: the bots the Full access question named, once the person answered it. The gateway wants
 * them for a raise, and answers {@link needsConfirmation} when it reaches one more; the bots are read again by then, so asking
 * again names them all.
 */
export async function setDefaultAccess(level: "auto-review" | "full-access", confirmed?: string[]) {
  try {
    await saveSettings({
      autoReview: level !== "full-access",
      ...(confirmed ? { confirmFullAccess: true, confirmedBots: confirmed } : {}),
    });
  } catch (error) {
    if (needsConfirmation(error)) await refreshBots().catch(() => {});
    throw error;
  }
}

/**
 * The gateway wants the Full access confirmation (this page was out of date about the bot's level). Only the access
 * route's own code counts: any other 409 (a profile pointing at another T3, say) is an ordinary failure.
 */
export const needsConfirmation = (error: unknown) => {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  return status === 409 && code === "confirm-full-access";
};
