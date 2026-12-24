// How much a bot may do before it asks (delivery 4). One table maps a bot's level to the runtime mode
// T3 enforces on its threads; server and web both import it, so no place picks a mode on its own.

export const ACCESS_LEVELS = ["ask-first", "auto-review", "full-access"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** T3's runtime modes for each level. */
export const ACCESS_RUNTIME_MODE = {
  "ask-first": "approval-required",
  "auto-review": "auto",
  "full-access": "full-access",
} as const satisfies Record<AccessLevel, string>;

export const ACCESS_LABEL: Record<AccessLevel, string> = {
  "ask-first": "Ask first",
  "auto-review": "Auto-review",
  "full-access": "Full access",
};

export const ACCESS_DESCRIPTION: Record<AccessLevel, string> = {
  "ask-first": "Asks before commands, file changes and sending anything.",
  "auto-review": "A reviewer model lets safe actions through and asks about risky ones.",
  "full-access":
    "Never asks, except where a Never rule blocks an action (Kinbot enforces those). Your Always Ask list is only an instruction.",
};

/** Least to most trusting. */
const RANK: Record<AccessLevel, number> = { "ask-first": 0, "auto-review": 1, "full-access": 2 };

/** A stored value is only a level when it is exactly one of the three; anything else is no level at all. */
export function parseAccessLevel(value: unknown): AccessLevel | undefined {
  return typeof value === "string" && (ACCESS_LEVELS as readonly string[]).includes(value)
    ? (value as AccessLevel)
    : undefined;
}

/** The mode the global setting (Settings → Permissions) gives a bot that has no level of its own. */
export function globalRuntimeMode(settings: { autoReview?: boolean } | null | undefined): string {
  return settings?.autoReview === false ? "full-access" : "auto";
}

/**
 * Whether saving `next` over `current` makes Full access the default. It then reaches every bot with no level of its own,
 * so it takes the Full access confirmation; lowering it, or saving what it already is, never asks.
 */
export const raisesDefaultToFull = (
  current: { autoReview?: boolean } | null | undefined,
  next: { autoReview?: boolean } | null | undefined,
) => globalRuntimeMode(next) === "full-access" && globalRuntimeMode(current) !== "full-access";

/** The bots a change of the default reaches: the ones with no level of their own. */
export const botsOnDefault = <T extends object>(bots: T[]): T[] =>
  bots.filter((bot) => !parseAccessLevel((bot as { accessLevel?: unknown }).accessLevel));

/** The bot's level wins; with none (or a bad value) the global default applies, as before levels existed. */
export function effectiveRuntimeMode(level: unknown, globalDefault: string): string {
  const parsed = parseAccessLevel(level);
  return parsed ? ACCESS_RUNTIME_MODE[parsed] : globalDefault;
}

/** The level a runtime mode stands for. `auto-accept-edits` has no level. */
export function levelOfRuntimeMode(mode: string): AccessLevel | undefined {
  return ACCESS_LEVELS.find((level) => ACCESS_RUNTIME_MODE[level] === mode);
}

/** What a bot can do now: its own level, or the one the global setting stands for. */
export function effectiveAccessLevel(level: unknown, globalDefault: string): AccessLevel {
  return levelOfRuntimeMode(effectiveRuntimeMode(level, globalDefault)) ?? "auto-review";
}

/** Whether a bot at `level` asks more than one at `than`. */
export const asksMore = (level: AccessLevel, than: AccessLevel): boolean => RANK[level] < RANK[than];

/** The levels above the current one: what "Always for <bot>" can raise it to. */
export function levelsAbove(level: AccessLevel): AccessLevel[] {
  return ACCESS_LEVELS.filter((candidate) => RANK[candidate] > RANK[level]);
}
