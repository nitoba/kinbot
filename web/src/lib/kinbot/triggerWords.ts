// What starts a routine besides the clock, in words. No store, no fetch: the list, the editor and the week say it alike.
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import type { TriggerProblem, TriggerView } from "../../../../shared/routine-triggers.mts";
import { getLocale, t } from "../i18n.ts";

/** "30 min", "1 hour", "1 h 30 min". */
export function lengthText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  if (!hours) return t("routines.length.min", { n: minutes });
  const rest = minutes % 60;
  return rest
    ? `${t("routines.length.hShort", { n: hours })} ${t("routines.length.min", { n: rest })}`
    : t("routines.length.h", { count: hours });
}
/** "when Financeiro goes quiet for 30 min": the routine's second line. */
export function triggerWhen({ trigger, place }: Pick<TriggerView, "trigger" | "place">, bot: string): string {
  if (trigger.kind === "app") {
    const words = trigger.conditions.find(({ field }) => field === "subject" || field === "title")?.words ?? "";
    if (trigger.source === "mail") return words ? t("routines.when.mailWith", { words }) : t("routines.when.mail");
    if (trigger.when === "starting") return t("routines.when.starting", { time: lengthText(trigger.lead ?? 15) });
    return words ? t("routines.when.eventWith", { words }) : t("routines.when.event");
  }
  const time = lengthText(trigger.minutes);
  return trigger.where.type === "chat"
    ? t("routines.when.quietChat", { bot, time })
    : t("routines.when.quietRoom", { room: place, time });
}
/** Why it watches nothing, in the list's few words. */
export const problemText = (problem: TriggerProblem) => t(`routines.trigger.short.${problem.why}` as MessageKey);
/** "14h05" in Portuguese, "2:05 PM" in English, on the zone's clock. */
export function hourText(iso: string, zone: string): string {
  const date = new Date(iso);
  if (getLocale() !== "pt-BR")
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(date);
  const [hour = "", minute = ""] = new Intl.DateTimeFormat("pt-BR", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(date)
    .split(":");
  return `${Number(hour)}h${minute === "00" ? "" : minute}`;
}
/** "today at 10:05 PM", "tomorrow at 3:15 AM": a time within a day from now. */
export function soonText(iso: string, now: number, zone: string): string {
  const day = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  const at = hourText(iso, zone);
  return t(day(Date.parse(iso)) === day(now) ? "routines.trigger.today" : "routines.trigger.tomorrow", { at });
}
