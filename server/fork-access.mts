// fork: validating a bot's access level (delivery 4). `bot.json` keeps it as `accessLevel`; the mapping to T3's
// runtime mode lives in shared/access-level.mts.
import { ACCESS_LEVELS, parseAccessLevel } from "../shared/access-level.mts";

/** Why a metadata object can't be saved with its level, or null. `null` means "use the default" and is allowed. */
export function accessLevelProblem(meta: { accessLevel?: unknown }): string | null {
  if (meta.accessLevel === undefined || meta.accessLevel === null || parseAccessLevel(meta.accessLevel)) return null;
  return `accessLevel must be one of ${ACCESS_LEVELS.join(", ")}`;
}

/**
 * A `bot.json` is read leniently: a level nobody can interpret is dropped, so the bot keeps working with
 * the global default instead of disappearing from the app. Saving is strict (see accessLevelProblem).
 */
export function withoutBadAccessLevel<T extends { accessLevel?: unknown }>(meta: T): T {
  if (!meta || typeof meta !== "object" || !("accessLevel" in meta) || parseAccessLevel(meta.accessLevel)) return meta;
  const { accessLevel: _ignored, ...rest } = meta;
  return rest as T;
}

/** A patch that sets `accessLevel: null` removes the key from bot.json. */
export function withoutClearedAccessLevel<T extends { accessLevel?: unknown }>(meta: T): T {
  if (meta.accessLevel !== null) return meta;
  const { accessLevel: _cleared, ...rest } = meta;
  return rest as T;
}
