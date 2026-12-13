// (#296, #299) The shapes the gateway's `GET /api/routine-checks` answers with and how to read them. No store, no fetch: the
// tests read these without pulling the app into their typecheck (routineChecks.ts has the store and the requests).

export type RoutineCheck = {
  bot: string;
  says: string;
  on: boolean;
  at: string;
  /** The last week of checks: how many ran, how many found nothing new. */
  week: { checked: number; quiet: number };
};
export type KeepAwakeStatus = { on: boolean; supported: boolean; until: string | null; error: string | null };

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function parseCheck(value: unknown): RoutineCheck | null {
  const v = record(value);
  if (typeof v.bot !== "string" || typeof v.says !== "string" || typeof v.on !== "boolean") return null;
  const week = record(v.week);
  return {
    bot: v.bot,
    says: v.says,
    on: v.on,
    at: typeof v.at === "string" ? v.at : "",
    week: {
      checked: typeof week.checked === "number" ? week.checked : 0,
      quiet: typeof week.quiet === "number" ? week.quiet : 0,
    },
  };
}

export function parseAwake(value: unknown): KeepAwakeStatus | null {
  const v = record(value);
  if (typeof v.on !== "boolean") return null;
  return {
    on: v.on,
    supported: v.supported !== false,
    until: typeof v.until === "string" ? v.until : null,
    error: typeof v.error === "string" ? v.error : null,
  };
}
