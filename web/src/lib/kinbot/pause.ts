// A bot's pause in words (section 54): the line under its name, what the card in a chat says, and until when each choice is. Pure.
import type { BotPauseView, KeptMessage } from "../../../../shared/bot-pause.mts";
import { clockWords, formatWhen } from "../../../../shared/when-words.mts";
import { getLocale, t } from "../i18n.ts";

/** "today, 16:00", "tomorrow, 8:00", in the reader's own zone. */
export const whenText = (at: string | number, now = Date.now()) =>
  formatWhen(typeof at === "number" ? at : Date.parse(at), getLocale(), undefined, now);
export const clockText = (at: string | number) => clockWords(typeof at === "number" ? at : Date.parse(at), getLocale());

export type PauseChoice = "hour" | "tomorrow" | "date" | "open";

/** Until when a choice is, in this device's time; null for no date, undefined while a date isn't whole or has passed. */
export function untilOf(choice: PauseChoice, now: number, date = "", time = ""): number | null | undefined {
  if (choice === "open") return null;
  if (choice === "hour") return now + 3_600_000;
  if (choice === "tomorrow") {
    const day = new Date(now);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 8).getTime();
  }
  const at = date && time ? new Date(`${date}T${time}`).getTime() : NaN;
  return at > now ? at : undefined;
}

/** What the bot's line says in place of "Asleep" or "Ready when you are"; null when it isn't paused. */
export function pauseLine(pause: Pick<BotPauseView, "phase" | "until" | "finishing"> | null | undefined, now?: number) {
  if (pause?.phase !== "paused") return null;
  const text = pause.finishing.length
    ? t("pause.lineFinishing")
    : pause.until
      ? t("pause.line", { when: whenText(pause.until, now) })
      : t("pause.lineOpen");
  return { text, tone: "waiting" as const };
}

/** The owner's messages of one conversation that wait, oldest first. */
export const keptIn = (pause: BotPauseView | null | undefined, threadId: string | null | undefined): KeptMessage[] =>
  threadId ? (pause?.kept.filter((one) => one.kind === "own" && one.threadId === threadId) ?? []) : [];

export const clipText = (text: string, most = 90) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};

/** Why a bot isn't fully paused, in one line. */
export function troubleText(trouble: NonNullable<BotPauseView["trouble"]>, now?: number): string {
  if (trouble.unread) return t("pause.partialUnread");
  const [only, ...more] = trouble.routines;
  if (only && more.length) return t("pause.partialRoutines", { count: more.length + 1 });
  if (only)
    return only.next
      ? t("pause.partialRoutine", { title: only.title, when: whenText(only.next, now) })
      : t("pause.partialRoutineSoon", { title: only.title });
  return t("pause.partialWork");
}
