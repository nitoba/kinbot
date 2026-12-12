// A time as a person says it in an alert (#291): "18h40" and "6:40 PM"; "at 18h40", "tomorrow at 5 AM", "on Thursday". The
// gateway (a push, in the owner's language) and the page (the chat and Home) say the same sentence, so both read this file.
import { translate, type Locale } from "./i18n/index.mts";

const parts = (at: number, timeZone: string | undefined, options: Intl.DateTimeFormatOptions) => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: timeZone || undefined, ...options }).formatToParts(at);
  } catch {
    return new Intl.DateTimeFormat("en-US", options).formatToParts(at);
  }
};

/** The hour and minute of `at` in `timeZone`. */
function clockOf(at: number, timeZone?: string) {
  const got = parts(at, timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const value = (type: string) => Number(got.find((part) => part.type === type)?.value ?? 0);
  return { hour: value("hour") % 24, minute: value("minute") };
}

/** "7h", "18h40" in Portuguese; "7 AM", "6:40 PM" in English. */
export function spokenClock(locale: Locale, hour: number, minute: number): string {
  if (locale === "pt-BR") return minute === 0 ? `${hour}h` : `${hour}h${String(minute).padStart(2, "0")}`;
  const half = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0 ? `${twelve} ${half}` : `${twelve}:${String(minute).padStart(2, "0")} ${half}`;
}

/** "22:00" as `spokenClock` says it. */
export function spokenHHMM(locale: Locale, clock: string): string {
  const [hour, minute] = clock.split(":").map(Number);
  return spokenClock(locale, hour ?? 0, minute ?? 0);
}

/** The time of `at` alone ("18h40"), in `timeZone`. */
export function spokenTime(locale: Locale, at: number, timeZone?: string): string {
  const { hour, minute } = clockOf(at, timeZone);
  return spokenClock(locale, hour, minute);
}

/** A day number that two moments share when they fall on the same calendar day in `timeZone`. */
function dayNumber(at: number, timeZone?: string): number {
  const got = parts(at, timeZone, { year: "numeric", month: "2-digit", day: "2-digit" });
  const value = (type: string) => Number(got.find((part) => part.type === type)?.value ?? 0);
  return Math.round(Date.UTC(value("year"), value("month") - 1, value("day")) / 86_400_000);
}

/** When something comes back, as the end of a sentence: "at 18h40", "tomorrow at 5h", "on Thursday", "in a few minutes". */
export function spokenWhen(locale: Locale, at: number, now: number, timeZone?: string): string {
  if (at - now < 5 * 60_000) return translate(locale, "when.soon");
  const days = dayNumber(at, timeZone) - dayNumber(now, timeZone);
  const time = spokenTime(locale, at, timeZone);
  if (days <= 0) return translate(locale, "when.today", { time });
  if (days === 1) return translate(locale, "when.tomorrow", { time });
  let day: string;
  try {
    day = new Intl.DateTimeFormat(locale, { timeZone: timeZone || undefined, weekday: "long" }).format(at);
  } catch {
    day = new Intl.DateTimeFormat(locale, { weekday: "long" }).format(at);
  }
  if (days >= 7)
    day = new Intl.DateTimeFormat(locale, { timeZone: timeZone || undefined, day: "numeric", month: "short" }).format(
      at,
    );
  // "quinta-feira" is said "quinta".
  return translate(locale, "when.day", { day: locale === "pt-BR" ? day.replace(/-feira$/u, "") : day });
}
