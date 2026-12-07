// fork: per-bot access level (delivery 4), the parts that don't touch the store. The level -> runtime mode table is
// shared/access-level.mts. Setting a thread's mode is the gateway's job (it changes the level, creates and reopens
// chats and sends to threads at the bot's mode), so the app only decides what to show and when to ask.
import {
  ACCESS_LABEL,
  levelBlocksRemote,
  parseAccessLevel,
  type AccessLevel,
} from "../../../../shared/access-level.mts";
import type { Bot } from "../types.ts";

// One rule for the server and the app: shared/access-level.mts.
export { levelBlocksRemote };

/** The line Details gives where a move to another machine isn't offered because of the bot's level; null when nothing is held back. */
export function remoteMoveNote(
  bot: Pick<Bot, "accessLevel" | "name">,
  settings: { autoReview?: boolean } | null | undefined,
): string | null {
  if (!levelBlocksRemote(bot, settings)) return null;
  const level = ACCESS_LABEL[parseAccessLevel(bot.accessLevel)!];
  return `${bot.name} is set to ${level}, which only works on this machine for now. Set it to the default to move it.`;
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
