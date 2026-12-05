// fork: changing a bot's access level. The level is saved in the bot's bot.json (so every device and the gateway
// agree), then T3 gets the matching runtime mode on each of the bot's threads.
import { globalRuntimeMode, type AccessLevel } from "../../../../shared/access-level.mts";
import { updateBot, useApp } from "../../store";
import { t3 } from "../t3";
import type { Bot } from "../types";
import { accessChanges } from "./access";

/** Saves the level (null: use the default) and applies it to the bot's threads. Safe to run again. */
export async function setAccessLevel(bot: Bot, level: AccessLevel | null) {
  await updateBot(bot.slug, { accessLevel: level });
  const state = useApp.getState();
  const changes = accessChanges(bot, state.threads, level, globalRuntimeMode(state.settings));
  const results = await Promise.allSettled(
    changes.map((change) => t3.dispatch({ type: "thread.runtime-mode.set", ...change })),
  );
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed)
    throw new Error(`Saved, but ${failed} of ${changes.length} chats didn't switch. Choose it again to retry.`);
}
