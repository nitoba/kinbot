// Settings › Notifications (#289): when a push may ring. One quiet window ("Silence at night", which lets through a request that
// expires before it ends) and one choice per kind of notice. Requests always ring outside the window. The gateway's push sender
// and the page's own notices both ask `verdict`, so a phone and an open tab agree. Nothing here hides anything: a request that
// is not pushed still waits in Needs you, because that list is read from the conversations, never from what was pushed.

/** Ring with sound, show without sound, or don't push at all. */
export type NotifyMode = "sound" | "quiet" | "off";
export const NOTIFY_MODES: readonly NotifyMode[] = ["sound", "quiet", "off"];

/** The kinds the owner picks a mode for. Requests are not among them: they always ring. */
export const NOTIFY_KINDS = ["finished", "routine", "problem", "botTalk"] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];
/** What a notice is about. `request`: a bot waits for the person (an approval, a question). */
export type NotifyTopic = "request" | NotifyKind;

export type QuietDays = "every" | "weekdays" | "weekends";
export const QUIET_DAYS: readonly QuietDays[] = ["every", "weekdays", "weekends"];

export type NotifyRules = {
  quiet: {
    on: boolean;
    /** "HH:MM", the owner's time zone. `to` before `from` crosses midnight. */
    from: string;
    to: string;
    /** Which nights: the day a window starts on counts (Friday 22:00 to Saturday 07:00 is a weekday night). */
    days: QuietDays;
    /** A request that expires before the window ends still rings. */
    letExpiring: boolean;
  };
  kinds: Record<NotifyKind, NotifyMode>;
};

export const DEFAULT_NOTIFY_RULES: NotifyRules = {
  quiet: { on: false, from: "22:00", to: "07:00", days: "every", letExpiring: true },
  kinds: { finished: "quiet", routine: "sound", problem: "sound", botTalk: "off" },
};

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/u;
const minutesOf = (clock: string) => {
  const match = CLOCK.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};
const isMode = (value: unknown): value is NotifyMode => NOTIFY_MODES.includes(value as NotifyMode);
const isDays = (value: unknown): value is QuietDays => QUIET_DAYS.includes(value as QuietDays);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** What settings.json holds, read leniently: a missing or broken field is its default, never an error that silences the app. */
export function readNotifyRules(value: unknown): NotifyRules {
  const saved = record(value);
  const quiet = record(saved.quiet);
  const kinds = record(saved.kinds);
  const base = DEFAULT_NOTIFY_RULES;
  const from = typeof quiet.from === "string" && minutesOf(quiet.from) !== null ? quiet.from : base.quiet.from;
  const to = typeof quiet.to === "string" && minutesOf(quiet.to) !== null ? quiet.to : base.quiet.to;
  return {
    quiet: {
      on: typeof quiet.on === "boolean" ? quiet.on : base.quiet.on,
      from,
      to: to === from ? base.quiet.to : to,
      days: isDays(quiet.days) ? quiet.days : base.quiet.days,
      letExpiring: typeof quiet.letExpiring === "boolean" ? quiet.letExpiring : base.quiet.letExpiring,
    },
    kinds: Object.fromEntries(
      NOTIFY_KINDS.map((kind) => [kind, isMode(kinds[kind]) ? kinds[kind] : base.kinds[kind]]),
    ) as NotifyRules["kinds"],
  };
}

/** A save from the page: every field it names must be valid, and what it leaves out stays as it was. */
export function patchNotifyRules(current: unknown, patch: unknown): { value: NotifyRules } | { error: string } {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { error: "notify must be an object" };
  const next = readNotifyRules(current);
  const { quiet, kinds } = patch as { quiet?: unknown; kinds?: unknown };
  if (quiet !== undefined) {
    if (!quiet || typeof quiet !== "object" || Array.isArray(quiet)) return { error: "notify.quiet must be an object" };
    const q = quiet as Record<string, unknown>;
    for (const key of ["on", "letExpiring"] as const)
      if (key in q) {
        if (typeof q[key] !== "boolean") return { error: `notify.quiet.${key} must be true or false` };
        next.quiet[key] = q[key];
      }
    for (const key of ["from", "to"] as const)
      if (key in q) {
        if (typeof q[key] !== "string" || minutesOf(q[key]) === null)
          return { error: `notify.quiet.${key} must be a time like 22:00` };
        next.quiet[key] = q[key];
      }
    if ("days" in q) {
      if (!isDays(q.days)) return { error: `notify.quiet.days must be one of ${QUIET_DAYS.join(", ")}` };
      next.quiet.days = q.days;
    }
    if (next.quiet.from === next.quiet.to) return { error: "notify.quiet.from and notify.quiet.to must differ" };
  }
  if (kinds !== undefined) {
    if (!kinds || typeof kinds !== "object" || Array.isArray(kinds)) return { error: "notify.kinds must be an object" };
    for (const [kind, mode] of Object.entries(kinds)) {
      if (!NOTIFY_KINDS.includes(kind as NotifyKind)) return { error: `notify.kinds.${kind} is not a kind` };
      if (!isMode(mode)) return { error: `notify.kinds.${kind} must be one of ${NOTIFY_MODES.join(", ")}` };
      next.kinds[kind as NotifyKind] = mode;
    }
  }
  return { value: next };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The wall clock in a time zone: minutes since midnight, seconds, and the day of the week (0 = Sunday). */
function wallClock(now: number, timeZone: string | undefined): { minutes: number; seconds: number; day: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || undefined,
      hourCycle: "h23",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(now);
  } catch {
    // A time zone the runtime doesn't know is the machine's own.
    return wallClock(now, undefined);
  }
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "0";
  return {
    minutes: (Number(part("hour")) % 24) * 60 + Number(part("minute")),
    seconds: Number(part("second")),
    day: Math.max(0, WEEKDAYS.indexOf(part("weekday"))),
  };
}

/** When the quiet window that holds `now` ends (epoch ms), or null outside it (or with it off). */
export function quietUntil(rules: NotifyRules, now: number, timeZone?: string): number | null {
  if (!rules.quiet.on) return null;
  const from = minutesOf(rules.quiet.from);
  const to = minutesOf(rules.quiet.to);
  if (from === null || to === null || from === to) return null;
  const clock = wallClock(now, timeZone);
  const overnight = from > to;
  const inside = overnight ? clock.minutes >= from || clock.minutes < to : clock.minutes >= from && clock.minutes < to;
  if (!inside) return null;
  // The night belongs to the day it started: after midnight, that is yesterday.
  const startDay = overnight && clock.minutes < to ? (clock.day + 6) % 7 : clock.day;
  const weekend = startDay === 0 || startDay === 6;
  if (rules.quiet.days === "weekdays" && weekend) return null;
  if (rules.quiet.days === "weekends" && !weekend) return null;
  const left = (to - clock.minutes + 1440) % 1440;
  return now + left * 60_000 - clock.seconds * 1000;
}

export type NotifyVerdict = "sound" | "quiet" | "drop";

/**
 * Whether a notice about `topic` goes out now, and how. In the quiet window nothing goes out except a request that expires
 * before the window ends (when the owner lets those through). Outside it a request always rings; any other kind follows its
 * choice.
 */
export function notifyVerdict(
  notice: { topic: NotifyTopic; expiresAt?: number | null },
  rules: NotifyRules,
  now: number,
  timeZone?: string,
): NotifyVerdict {
  const until = quietUntil(rules, now, timeZone);
  if (notice.topic === "request") {
    if (until === null) return "sound";
    const expires = notice.expiresAt;
    return rules.quiet.letExpiring && typeof expires === "number" && expires > now && expires <= until
      ? "sound"
      : "drop";
  }
  const mode = rules.kinds[notice.topic];
  if (mode === "off" || until !== null) return "drop";
  return mode;
}
