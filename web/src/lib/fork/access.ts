// fork: per-bot access level (delivery 4), the parts that don't touch the store. The level -> runtime mode table is
// shared/access-level.mts; this decides which of a bot's threads must change when the level does.
import { effectiveRuntimeMode } from "../../../../shared/access-level.mts";
import type { Bot } from "../types.ts";
import { isBotChat, type ChatThread } from "./chats.ts";

export type AccessThread = ChatThread & { runtimeMode?: string };
export type ModeChange = { threadId: string; runtimeMode: string };

/**
 * The `thread.runtime-mode.set` commands a bot's new level needs: its main conversation and every open chat
 * (rooms follow when they launch or start over). A thread already at the mode is left out, so running this
 * again, or after a partial failure, only sends what is still missing. `level` null means "use the default".
 */
export function accessChanges(
  bot: Pick<Bot, "projectId" | "mainThreadId">,
  threads: Record<string, AccessThread>,
  level: unknown,
  globalDefault: string,
): ModeChange[] {
  const runtimeMode = effectiveRuntimeMode(level, globalDefault);
  const mine = Object.values(threads).filter(
    (thread) => !thread.archivedAt && (thread.id === bot.mainThreadId || isBotChat(bot, thread)),
  );
  return mine
    .filter((thread) => thread.runtimeMode !== runtimeMode)
    .map((thread) => ({ threadId: thread.id, runtimeMode }))
    .toSorted((a, b) => a.threadId.localeCompare(b.threadId));
}

/** The bot whose project a thread is in. */
export function botOfProject(bots: Record<string, Bot>, projectId: string | undefined) {
  return projectId ? Object.values(bots).find((bot) => bot.projectId === projectId) : undefined;
}
