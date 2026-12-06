// fork: the date and time arithmetic under DatePicker, TimeField and DateTimeField (components/fork/DateField.tsx). The
// values keep the formats the browser's own fields used, so what is saved does not change: a date is "YYYY-MM-DD", a
// time "HH:mm" (24 hours), and a date with a time "YYYY-MM-DDTHH:mm", all in the clock of the person using the page.

export type Ymd = { y: number; m: number; d: number };

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** A real calendar date from "YYYY-MM-DD", or null (a month of 31 days in February is not one). */
export function parseDate(text: string): Ymd | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(y, m - 1, d);
  return probe.getFullYear() === y && probe.getMonth() === m - 1 && probe.getDate() === d ? { y, m, d } : null;
}

export const formatDate = ({ y, m, d }: Ymd) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

export const todayYmd = (now = new Date()): Ymd => ({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });

/** `days` after (or before, when negative) a date, month and year rolling over. */
export function shiftDays(date: Ymd, days: number): Ymd {
  const next = new Date(date.y, date.m - 1, date.d + days);
  return { y: next.getFullYear(), m: next.getMonth() + 1, d: next.getDate() };
}

/** `months` after a date; the day is kept, or pulled back to the last day of a shorter month. */
export function shiftMonths(date: Ymd, months: number): Ymd {
  const first = new Date(date.y, date.m - 1 + months, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return { y: first.getFullYear(), m: first.getMonth() + 1, d: Math.min(date.d, last) };
}

/** 0 to 6 for Sunday to Saturday. */
export const weekdayOf = ({ y, m, d }: Ymd) => new Date(y, m - 1, d).getDay();

/** The weeks of a month, six rows of seven days, starting on `firstDay` (0 Sunday, 1 Monday). */
export function monthGrid(year: number, month: number, firstDay: number): Array<Array<Ymd & { inMonth: boolean }>> {
  const lead = (weekdayOf({ y: year, m: month, d: 1 }) - firstDay + 7) % 7;
  const weeks: Array<Array<Ymd & { inMonth: boolean }>> = [];
  for (let week = 0; week < 6; week++) {
    weeks.push(
      Array.from({ length: 7 }, (_, day) => {
        const date = shiftDays({ y: year, m: month, d: 1 }, week * 7 + day - lead);
        return { ...date, inMonth: date.m === month };
      }),
    );
  }
  return weeks;
}

/** The first day of the week for the page's language: 1 (Monday) or 0 (Sunday). Safari has no week info and gets Sunday. */
export function firstWeekday(language = typeof navigator === "undefined" ? "en-US" : navigator.language): number {
  try {
    const locale = new Intl.Locale(language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    return first === undefined ? 0 : first % 7;
  } catch {
    return 0;
  }
}

/** "HH:mm" from what a person types: "7:30", "07:30", "0730", "730" and "7.30" all work; anything else is null. */
export function parseTime(text: string): string | null {
  const match = /^\s*(\d{1,2})\s*[:.]?\s*(\d{2})\s*$/.exec(text);
  if (!match) return null;
  const [h, m] = [Number(match[1]), Number(match[2])];
  return h <= 23 && m <= 59 ? `${pad(h)}:${pad(m)}` : null;
}

/** The hour and the minute of an "HH:mm" value, or null. */
export function timeParts(value: string): { h: number; m: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return match && Number(match[1]) <= 23 && Number(match[2]) <= 59
    ? { h: Number(match[1]), m: Number(match[2]) }
    : null;
}

/** A time moved by `minutes`, wrapping around midnight; an empty or broken time starts from `fallback`. */
export function shiftTime(value: string, minutes: number, fallback = "09:00"): string {
  const parts = timeParts(value) ?? timeParts(fallback)!;
  const total = (((parts.h * 60 + parts.m + minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** The two halves of a "YYYY-MM-DDTHH:mm" value; a half that is not there is "". */
export function splitDateTime(value: string): { date: string; time: string } {
  const [date = "", time = ""] = value.split("T");
  return { date: parseDate(date) ? date : "", time: timeParts(time.slice(0, 5)) ? time.slice(0, 5) : "" };
}

/** "YYYY-MM-DDTHH:mm", or "" until both halves are set, as the browser's datetime-local field is. */
export const joinDateTime = (date: string, time: string) =>
  parseDate(date) && timeParts(time) ? `${date}T${time}` : "";
