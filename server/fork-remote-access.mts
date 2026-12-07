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
  effectiveRuntimeMode,
  globalRuntimeMode,
  levelBlocksRemote,
  parseAccessLevel,
} from "../shared/access-level.mts";
import { activeEnvironmentOf } from "./bot-placement.mts";

type Settings = { autoReview?: boolean } | null | undefined;
type LevelBot = { name?: string; accessLevel?: unknown };

/** The mode a thread made for `bot` starts in: its own level, else the global default (what a bot with no level gets). */
export const runtimeModeFor = (bot: LevelBot, settings: Settings) =>
  effectiveRuntimeMode(bot.accessLevel, globalRuntimeMode(settings));

export { levelBlocksRemote };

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

/**
 * What to tell the person right after the global default changed: a bot on another machine that follows the default (no
 * level of its own) keeps its old mode there, because the reconciler only reaches this machine's T3. null when the default's
 * mode didn't change or no bot on another machine is affected.
 */
export function remoteDefaultWarning(
  bots: readonly (Partial<Parameters<typeof activeEnvironmentOf>[0]> & LevelBot & { hidden?: boolean })[],
  localId: string | null,
  before: Settings,
  after: Settings,
): string | null {
  const names = bots
    .filter(
      (bot) => !bot.hidden && isRemoteBot(bot, localId) && runtimeModeFor(bot, before) !== runtimeModeFor(bot, after),
    )
    .map((bot) => bot.name ?? "A bot");
  if (!names.length) return null;
  const list = names.length <= 2 ? names.join(" and ") : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
  return names.length === 1
    ? `${list} runs on another machine, so the new access default doesn't reach it: it keeps its old access there until it is moved back to this machine.`
    : `${list} run on other machines, so the new access default doesn't reach them: they keep their old access there until they are moved back to this machine.`;
}

/**
 * This machine's own environment id, as T3 says it, kept `ttlMs`. While T3 doesn't answer it gives the last id it knew
 * (this machine's id never changes), and null only when it has never been told: a null would make a local bot look like it
 * lives on another machine.
 */
export function createLocalEnvironmentId({
  read,
  ttlMs = 60_000,
  now = Date.now,
}: {
  read: () => Promise<string | null>;
  ttlMs?: number;
  now?: () => number;
}) {
  let known: { id: string; at: number } | null = null;
  const get = async (): Promise<string | null> => {
    if (known && now() - known.at < ttlMs) return known.id;
    const id = await read().catch(() => null);
    // An unreachable T3 is asked again next time, never remembered as having no id.
    if (id) known = { id, at: now() };
    return id ?? known?.id ?? null;
  };
  /** The last id T3 gave, without asking it again; null before the first answer. */
  return Object.assign(get, { last: (): string | null => known?.id ?? null });
}

/** Whether the bot's threads live on another machine's T3. `localId` is this machine's own environment id. */
export function isRemoteBot(bot: Partial<Parameters<typeof activeEnvironmentOf>[0]>, localId: string | null): boolean {
  // This machine's id is unknown while its T3 doesn't answer, and a local bot can carry that id as its environment. Taking
  // it for remote would skip writing its mode (its level wouldn't hold) and refuse a level change, so unknown means here.
  if (!localId) return false;
  // A bot.json from before placement has no environment at all, and `activeEnvironmentOf` reads that as "here".
  const environment = activeEnvironmentOf(bot as Parameters<typeof activeEnvironmentOf>[0], localId);
  return environment !== "local" && environment !== localId;
}
