// When a plan comes back, as the end of a sentence (#423): "at 15:00", "tomorrow at 9:00", "on Thursday". Used by the chat
// apps' message (the gateway) and by the cards (the app), so both say the same time.
import { translate, type Locale } from "./i18n/index.mts";

const WORDS = {
  at: ["when.today", "when.tomorrow", "when.weekday", "when.date"],
  /** After "until": "until 15:00". */
  until: ["when.until.today", "when.until.tomorrow", "when.until.day", "when.until.day"],
} as const;

export function reserveWhen(
  locale: Locale,
  at: number,
  now: number,
  timeZone?: string,
  after: keyof typeof WORDS = "at",
): string {
  const [today, tomorrow, weekday, date] = WORDS[after];
  const zone = timeZone || undefined;
  const day = (moment: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(moment);
  const time = new Intl.DateTimeFormat(locale, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at);
  if (day(at) <= day(now)) return translate(locale, today, { time });
  if (day(at) === day(now + 86_400_000)) return translate(locale, tomorrow, { time });
  const near = at - now < 6 * 86_400_000;
  const name = new Intl.DateTimeFormat(
    locale,
    near ? { timeZone: zone, weekday: "long" } : { timeZone: zone, day: "numeric", month: "long" },
  ).format(at);
  return translate(locale, near ? weekday : date, { day: name });
}
