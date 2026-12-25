// "Today, 16:00", "tomorrow, 8:00", "Thu, Jan 8, 8:00": when something is, in few words, read in a zone. The app and the gateway say it
// the same way.
const DAY = 86_400_000;

/** The calendar day of an instant in `zone` (`2026-12-25`). */
export const dayKey = (at: number, zone?: string) => new Date(at).toLocaleDateString("en-CA", { timeZone: zone });

/** `8:00` or `16:20` in Portuguese (never `08:00`), the reader's own way in English. */
export function clockWords(at: number, locale: string, zone?: string): string {
  const text = new Date(at).toLocaleTimeString(locale, { timeZone: zone, hour: "numeric", minute: "2-digit" });
  return locale.startsWith("pt") ? text.replace(/^0(\d:)/, "$1") : text;
}

/** Whole days from the day of `now` to the day of `at`, in `zone`. */
export const daysAway = (at: number, now: number, zone?: string) =>
  Math.round((Date.parse(dayKey(at, zone)) - Date.parse(dayKey(now, zone))) / DAY);

export function dayWords(at: number, locale: string, zone?: string, now = Date.now()): string {
  const days = daysAway(at, now, zone);
  if (Math.abs(days) <= 1) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
  const year = dayKey(at, zone).slice(0, 4) === dayKey(now, zone).slice(0, 4) ? undefined : "numeric";
  return new Date(at)
    .toLocaleDateString(locale, { timeZone: zone, weekday: "short", day: "numeric", month: "short", year })
    .replace(/\./g, "");
}

export const formatWhen = (at: number, locale: string, zone?: string, now = Date.now()) =>
  `${dayWords(at, locale, zone, now)}, ${clockWords(at, locale, zone)}`;
