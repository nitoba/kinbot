// What the team's usage screens decide, with no React (organizations stage 3, boards "46 · Configurações · Uso da equipe" and
// "46 · Aprovações, uso e ajustes · estados"): the tone of a line, how full its bar is, how a month and the day it turns read, how
// a limit is shown and typed in the unit the person counts in (Settings › Usage and limits), what a limit that stopped a turn
// says, and the suggestion that "Raise" starts from. The server's reading is in shared/org-spend.mts.
import type { SpendRefusalReason } from "../../../../../shared/room-people.mts";
import type { OwnUsageOrg, UsageLine, UsageState } from "../../../../../shared/org-spend.mts";
import { getLocale } from "../../i18n.ts";
import { formatUsd, limitInput, setSpendDisplay } from "../spend.ts";
import type { SpendDisplay } from "../../../../../shared/spend.mts";

/** `warn` and `limit` are the amber and the red of the board; a line with nothing spent has no colour. */
export type UsageTone = "neutral" | "ok" | "warn" | "danger";
export const toneOf = (state: UsageState): UsageTone =>
  state === "limit" ? "danger" : state === "warn" ? "warn" : state === "ok" ? "ok" : "neutral";

/** The meter's tone: only amber and red colour it; the rest is the app's own. */
export const meterTone = (state: UsageState): "warn" | "danger" | undefined =>
  state === "limit" ? "danger" : state === "warn" ? "warn" : undefined;

/**
 * How full a line's bar is, 0 to 100. With a limit it is the share of it (a line at its limit is full). Without one it is the
 * share of the biggest line of its group, so the bars of a list say who spent most; `peak` is that biggest amount.
 */
export function barPercent(line: Pick<UsageLine, "usd" | "ratio">, peak: number): number {
  if (line.ratio !== null) return Math.min(100, Math.round(line.ratio * 100));
  return peak > 0 ? Math.round((line.usd / peak) * 100) : 0;
}

/** A whole percent of a limit, never above 999 so a long overrun still fits its column. */
export const percentOf = (line: Pick<UsageLine, "ratio">): number | null =>
  line.ratio === null ? null : Math.min(999, Math.round(line.ratio * 100));

export const peakOf = (lines: readonly Pick<UsageLine, "usd">[]) => Math.max(0, ...lines.map((line) => line.usd));

/** `dezembro de 2026` / `December 2026`: the month of a `YYYY-MM`, in the app's language. */
export function monthLabel(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  const label = new Intl.DateTimeFormat(getLocale(), { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, number - 1, 1)),
  );
  return label.charAt(0).toLocaleUpperCase(getLocale()) + label.slice(1);
}

/** The day the counts start over (`1 de janeiro` / `January 1`), from the gateway's instant. The zone is the install's, not the page's. */
export function resetDay(resetsAt: string, zone?: string): string {
  const at = new Date(resetsAt);
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long" };
  try {
    return new Intl.DateTimeFormat(getLocale(), { ...options, ...(zone ? { timeZone: zone } : {}) }).format(at);
  } catch {
    return new Intl.DateTimeFormat(getLocale(), options).format(at);
  }
}

/** Makes every amount that follows read in the unit the gateway says the person counts in. Call it when a view arrives. */
export const showMoneyIn = (display: SpendDisplay | null | undefined) => setSpendDisplay(display);

/** An amount spent, as it is written. */
export const moneyText = (usd: number) => formatUsd(usd);

/** A limit as it sits on its chip: `$50.00`, `R$ 275,00` or `40%`, whichever unit the person counts in. */
export function limitText(limitUsd: number): string {
  const input = limitInput();
  return input.kind === "percent" ? `${input.text(limitUsd)}%` : formatUsd(limitUsd);
}

/** What goes in the editor's field for a limit (just the number, in the unit). */
export const limitField = (limitUsd: number | null): string => (limitUsd === null ? "" : limitInput().text(limitUsd));

/** Which hint says what the field counts in. */
export const unitHint = (): "teamUsage.editor.usd" | "teamUsage.editor.brl" | "teamUsage.editor.percent" => {
  const kind = limitInput().kind;
  return kind === "brl"
    ? "teamUsage.editor.brl"
    : kind === "percent"
      ? "teamUsage.editor.percent"
      : "teamUsage.editor.usd";
};

/**
 * What "Raise" starts from: half as much again as the limit, and never less than a quarter above what was spent, rounded up to a
 * number a person would write (the next multiple of 5 up to 100 dollars, of 25 up to 1,000, of 100 above).
 */
export function raisedLimit(limitUsd: number, spentUsd: number): number {
  const wanted = Math.max(limitUsd * 1.5, spentUsd * 1.25);
  const step = wanted <= 100 ? 5 : wanted <= 1000 ? 25 : 100;
  return Math.max(limitUsd + 1, Math.ceil(wanted / step) * step);
}

/** Whether a line wants the admin's eye: close to or at its limit. */
export const needsAttention = (line: Pick<UsageLine, "state">) => line.state === "warn" || line.state === "limit";

/** What the page keeps of a 429 `spend-limit`: which limit held the message, and when the month turns. Null for any other error. */
export type LimitHit = { reason: SpendRefusalReason; resetsAt: string; zone?: string };
export function limitHitOf(error: unknown): LimitHit | null {
  if (!error || typeof error !== "object") return null;
  const { code, reason, resetsAt, zone } = error as {
    code?: unknown;
    reason?: unknown;
    resetsAt?: unknown;
    zone?: unknown;
  };
  if (code !== "spend-limit") return null;
  if (reason !== "person-limit" && reason !== "room-limit" && reason !== "org-limit" && reason !== "not-checked")
    return null;
  return {
    reason,
    resetsAt: typeof resetsAt === "string" ? resetsAt : "",
    ...(typeof zone === "string" && zone ? { zone } : {}),
  };
}

/** The words (their keys) of a limit that stopped a message, by whose limit it is. */
export const HIT_WORDS: Record<
  SpendRefusalReason,
  {
    title:
      | "teamUsage.room.person.title"
      | "teamUsage.room.room.title"
      | "teamUsage.room.org.title"
      | "teamUsage.room.unchecked.title";
    text:
      | "teamUsage.room.person.text"
      | "teamUsage.room.room.text"
      | "teamUsage.room.org.text"
      | "teamUsage.room.unchecked.text";
  }
> = {
  "person-limit": { title: "teamUsage.room.person.title", text: "teamUsage.room.person.text" },
  "room-limit": { title: "teamUsage.room.room.title", text: "teamUsage.room.room.text" },
  "org-limit": { title: "teamUsage.room.org.title", text: "teamUsage.room.org.text" },
  "not-checked": { title: "teamUsage.room.unchecked.title", text: "teamUsage.room.unchecked.text" },
};

/** Whether a stored hit still holds: the month it was told about has not turned. */
export const hitHolds = (hit: LimitHit, now = Date.now()): boolean => !hit.resetsAt || Date.parse(hit.resetsAt) > now;

/** A person's own line for an organization: its tone and the key of what it says. */
export type OwnNote = {
  tone: UsageTone;
  key: "teamUsage.own.person" | "teamUsage.own.room" | "teamUsage.own.org" | "teamUsage.own.near" | null;
};
export function ownNote(org: Pick<OwnUsageOrg, "blockedBy" | "state">): OwnNote {
  if (org.blockedBy === "person-limit") return { tone: "danger", key: "teamUsage.own.person" };
  if (org.blockedBy === "room-limit") return { tone: "danger", key: "teamUsage.own.room" };
  if (org.blockedBy === "org-limit") return { tone: "danger", key: "teamUsage.own.org" };
  if (org.state === "warn") return { tone: "warn", key: "teamUsage.own.near" };
  return { tone: toneOf(org.state), key: null };
}

/** The reasons a bot was skipped that are a limit's (`people.skipped` also carries sharing reasons). */
export const isLimitReason = (reason: string): reason is SpendRefusalReason =>
  reason === "person-limit" || reason === "room-limit" || reason === "org-limit";
