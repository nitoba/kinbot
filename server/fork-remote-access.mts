// fork: a bot's access level on another machine. The level is enforced through this machine's T3 only (fork-access.mts
// writes the thread's mode there), so a thread that lives on another machine's T3 can't follow a level of its own. Until
// the reconciler goes through the environment pool, three things hold:
//   - every thread this gateway makes for a bot on another machine gets the mode the bot's level stands for
//     (`runtimeModeFor`), never a mode picked from the global switch alone;
//   - a bot whose own level differs from the global default isn't moved to another machine (`assertRemoteAllowed`, 409):
//     it would run at the default while the app still said "Ask first";
//   - sending to a bot there doesn't ask this machine's T3 to set a mode on a thread it doesn't have (`isRemoteBot`).
import {
  ACCESS_LABEL,
  ACCESS_RUNTIME_MODE,
  effectiveRuntimeMode,
  globalRuntimeMode,
  parseAccessLevel,
} from "../shared/access-level.mts";
import { activeEnvironmentOf } from "./bot-placement.mts";

type Settings = { autoReview?: boolean } | null | undefined;
type LevelBot = { name?: string; accessLevel?: unknown };

/** The mode a thread made for `bot` starts in: its own level, else the global default (what a bot with no level gets). */
export const runtimeModeFor = (bot: LevelBot, settings: Settings) =>
  effectiveRuntimeMode(bot.accessLevel, globalRuntimeMode(settings));

/** Whether the bot has a level of its own that the default wouldn't give it. */
export function levelBlocksRemote(bot: LevelBot, settings: Settings): boolean {
  const level = parseAccessLevel(bot.accessLevel);
  return !!level && ACCESS_RUNTIME_MODE[level] !== globalRuntimeMode(settings);
}

/** Refuses (409) a move to another machine for a bot whose level only this machine's T3 can apply. */
export function assertRemoteAllowed(bot: LevelBot, settings: Settings): void {
  if (!levelBlocksRemote(bot, settings)) return;
  const level = ACCESS_LABEL[parseAccessLevel(bot.accessLevel)!];
  throw Object.assign(
    new Error(
      `${bot.name ?? "This bot"} is set to ${level}, and an access level only reaches this machine's T3 for now: on another machine it would run at the default instead. Set it to the default first, or keep it here.`,
    ),
    { status: 409, code: "remote-access-level" },
  );
}

/** Whether the bot's threads live on another machine's T3. `localId` is this machine's own environment id. */
export function isRemoteBot(bot: Partial<Parameters<typeof activeEnvironmentOf>[0]>, localId: string | null): boolean {
  // A bot.json from before placement has no environment at all, and `activeEnvironmentOf` reads that as "here".
  const environment = activeEnvironmentOf(bot as Parameters<typeof activeEnvironmentOf>[0], localId);
  return environment !== "local" && environment !== localId;
}
