// fork: a bot's access level on another machine. The reconciler (fork-access.mts) reaches that machine's T3 through the
// environment pool, so a level, and the global default, travel with the bot. What this file keeps:
//   - every thread this gateway makes for a bot on another machine gets the mode the bot's level stands for
//     (`runtimeModeFor`), never a mode picked from the global switch alone;
//   - which bots are on another machine (`isRemoteBot`), judged against this machine's own environment id.
import { effectiveRuntimeMode, globalRuntimeMode } from "../shared/access-level.mts";
import { activeEnvironmentOf } from "./bot-placement.mts";

type Settings = { autoReview?: boolean } | null | undefined;
type LevelBot = { name?: string; accessLevel?: unknown };

/** The mode a thread made for `bot` starts in: its own level, else the global default (what a bot with no level gets). */
export const runtimeModeFor = (bot: LevelBot, settings: Settings) =>
  effectiveRuntimeMode(bot.accessLevel, globalRuntimeMode(settings));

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
