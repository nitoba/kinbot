// When routines end (server/routine-end.mts): the calls, the store with what the gateway says, and the words.
import { create } from "zustand";
import {
  lastRun,
  taken,
  type EndingTask,
  type RoutineEndRule,
  type RoutineEndView,
} from "../../../../shared/routine-end.mts";
import { clockWords } from "../../../../shared/when-words.mts";
import { apiRequest } from "../api";
import { getLocale, t } from "../i18n.ts";
import { inPersonMode } from "./people/mode.ts";

export const useRoutineEnds = create<{ ends: Record<string, RoutineEndView> }>(() => ({ ends: {} }));

let asked = 0;
export async function loadRoutineEnds(): Promise<void> {
  if (inPersonMode()) return; // the owner's
  const mine = ++asked;
  const answer = await apiRequest<{ ends?: Record<string, RoutineEndView> }>("/api/routine-ends").catch(() => null);
  if (answer?.ends && mine === asked) useRoutineEnds.setState({ ends: answer.ends });
}
let soon: ReturnType<typeof setTimeout> | undefined;
export function receiveRoutineEnds() {
  clearTimeout(soon);
  soon = setTimeout(() => void loadRoutineEnds(), 300);
}

async function change(id: string, path: string, method: string, body: object) {
  const { end } = await apiRequest<{ end: RoutineEndView | null }>(
    `/api/routine-ends/${encodeURIComponent(id)}${path}`,
    {
      method,
      body: JSON.stringify(body),
    },
  );
  asked += 1;
  useRoutineEnds.setState(({ ends }) => {
    const { [id]: _old, ...rest } = ends;
    return { ends: end ? { ...rest, [id]: end } : rest };
  });
}
export const saveEnd = (id: string, rule: RoutineEndRule | null, notify = true) =>
  change(id, "", "PUT", { rule, notify });
export const runLastAgain = (id: string) => change(id, "/again", "POST", {});
export const endAsIs = (id: string) => change(id, "/finish", "POST", {});

/** "sábado, 19 de dezembro": a day, whose instant is noon in UTC, or of an instant in a zone. */
export function dayText(at: number | string, zone?: string): string {
  const date = typeof at === "string" ? new Date(`${at}T12:00:00Z`) : new Date(at);
  return date.toLocaleDateString(getLocale(), {
    timeZone: typeof at === "string" ? "UTC" : zone,
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}
/** "31 de dezembro". */
export const shortDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(getLocale(), { timeZone: "UTC", day: "numeric", month: "long" });
/** "no sábado, 19 de dezembro, 8:00", read in the zone T3 runs the routine in. */
export function lastText(at: number, zone: string): string {
  const day = dayText(at, zone);
  const on = getLocale().startsWith("pt") ? (/^(s[áa]b|dom)/.test(day) ? "no " : "na ") : "";
  return `${on}${day}, ${clockWords(at, getLocale(), zone)}`;
}

/** What a routine's row says of its end: the rule, and when the last one is. */
export function endLines(end: RoutineEndView, task: EndingTask, zone: string): { title: string; detail: string } {
  const { rule } = end;
  const title =
    rule.type === "day" ? t("end.rowDay", { day: shortDay(rule.day) }) : t("end.rowTimes", { count: rule.times });
  const last = task.enabled ? lastRun(rule, taken(end), task, zone) : null;
  const done = rule.type === "times" ? t("end.rowDone", { done: end.done, count: rule.times }) : "";
  return {
    title,
    detail: last
      ? t("end.rowLeft", { when: lastText(last.at, zone), left: last.left })
      : done || (rule.type === "day" ? t("end.lastEventDay", { day: shortDay(rule.day) }) : ""),
  };
}
