// fork: per-bot access level (delivery 4), the parts that don't touch the store. The level -> runtime mode table is
// shared/access-level.mts. Setting a thread's mode is the gateway's job (it changes the level, creates and reopens
// chats and sends to threads at the bot's mode), so the app only decides what to show and when to ask.
import {
  ACCESS_RUNTIME_MODE,
  globalRuntimeMode,
  parseAccessLevel,
  type AccessLevel,
} from "../../../../shared/access-level.mts";
import type { Bot } from "../types.ts";

/**
 * Whether the bot has a level of its own that the default wouldn't give it. An access level only reaches this machine's
 * T3 for now (server/fork-remote-access.mts), so such a bot isn't offered a move to another machine: the gateway refuses
 * it with a 409 as well.
 */
export function levelBlocksRemote(
  bot: Pick<Bot, "accessLevel">,
  settings: { autoReview?: boolean } | null | undefined,
) {
  const level = parseAccessLevel(bot.accessLevel);
  return !!level && ACCESS_RUNTIME_MODE[level] !== globalRuntimeMode(settings);
}

export const botsOf = (bots: Record<string, Bot>) => Object.values(bots);

/** The bot whose project a thread is in. */
export function botOfProject(bots: Record<string, Bot>, projectId: string | undefined) {
  return projectId ? Object.values(bots).find((bot) => bot.projectId === projectId) : undefined;
}

/**
 * Whether a choice needs the "Give full access?" confirmation: it ends at Full access and the bot isn't there now.
 * "Use default" (`level` null) counts as what the global default stands for.
 */
export function needsFullAccessConfirm(current: AccessLevel, level: AccessLevel | null, globalLevel: AccessLevel) {
  return (level ?? globalLevel) === "full-access" && current !== "full-access";
}
