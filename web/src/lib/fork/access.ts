// fork: per-bot access level (delivery 4), the parts that don't touch the store. The level -> runtime mode table is
// shared/access-level.mts. Changing a level is the gateway's job (it saves it and applies it to every thread of the
// bot), so what is left here is the mode a thread created or reopened from the app starts with.
import { effectiveRuntimeMode, globalRuntimeMode, type AccessLevel } from "../../../../shared/access-level.mts";
import type { Bot } from "../types.ts";

/** The runtime mode a bot's thread runs with now: its own level, else the global default. Never another thread's mode. */
export function botRuntimeMode(
  bot: Pick<Bot, "accessLevel"> | undefined,
  settings: { autoReview?: boolean } | null | undefined,
) {
  return effectiveRuntimeMode(bot?.accessLevel, globalRuntimeMode(settings));
}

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
