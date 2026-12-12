// What is left of each provider's quota, for Home and the model picker (issue #55). T3 reports the limits; this turns
// them into rings (5-hour and weekly) and keeps the one thing the old panel got wrong: a provider that stops reporting
// is "No data", with the last number it gave, never a row that quietly disappears.
import { resetsIn, type ProviderUsage, type UsageWindow } from "../usageApi.ts";
import { t } from "../i18n.ts";
import { windowLength } from "../../../../shared/plan-forecast.mts";

export type QuotaRing = {
  id: string;
  label: string;
  percent: number;
  resetsAt: string | null;
  resets: string | null;
  /** How long the window runs, from T3's own words for it (null when they say nothing): what "will it last" is judged by. */
  lengthMs?: number | null;
};

/** What a provider last reported, kept by the browser so a stop in reporting can say what it knew before. */
export type SeenQuota = { percent: number; at: string };

export type QuotaRow = {
  id: string;
  name: string;
  kind: string;
  rings: QuotaRing[];
  /** True when T3 gave no window for this provider now. `lastKnown` is what it said before, if the browser saw it. */
  noData: boolean;
  lastKnown: SeenQuota | null;
  /** A line under the row that the person should read (Claude through T3 counts more on the 5-hour meter). */
  note: string | null;
  externalUrl: string | null;
};

/** Source: pingdotgg/t3code#24649, linked from kinbot#55: the Agent SDK weighs 1.6 to 1.7 times on Claude's 5-hour meter. */
export const claudeViaT3Note = () => t("quota.claudeNote");

const ringLabel = (window: UsageWindow) => {
  const text = `${window.label} ${window.id}`.toLowerCase();
  if (/session|5h|5-hour|hour/.test(text)) return t("quota.fiveHour");
  if (text.includes("week")) return t("quota.weekly");
  return window.label;
};

/** 5-hour first, weekly second, anything else after. */
const ringOrder = (ring: QuotaRing) =>
  ring.label === t("quota.fiveHour") ? 0 : ring.label === t("quota.weekly") ? 1 : 2;

export function quotaRows(
  providers: readonly ProviderUsage[],
  seen: Readonly<Record<string, SeenQuota>>,
  now: number,
): { rows: QuotaRow[]; seen: Record<string, SeenQuota> } {
  const nextSeen: Record<string, SeenQuota> = { ...seen };
  const rows = providers.map((provider): QuotaRow => {
    const rings = provider.windows
      .map((window) => ({
        id: window.id,
        label: ringLabel(window),
        percent: Math.round(window.percent),
        resetsAt: window.resetsAt,
        resets: window.resetsAt ? resetsIn(window.resetsAt, now) : null,
        lengthMs: windowLength(window),
      }))
      .toSorted((a, b) => ringOrder(a) - ringOrder(b));
    const noData = rings.length === 0;
    if (!noData)
      nextSeen[provider.id] = {
        percent: Math.max(...rings.map((ring) => ring.percent)),
        at: new Date(now).toISOString(),
      };
    return {
      id: provider.id,
      name: provider.name,
      kind: provider.kind,
      rings,
      noData,
      lastKnown: noData ? (seen[provider.id] ?? null) : null,
      note: provider.kind === "claudeAgent" ? claudeViaT3Note() : null,
      externalUrl: provider.externalUrl,
    };
  });
  return { rows, seen: nextSeen };
}

/** Rings at or above this are drawn in warning colour, the same line the Usage page uses. */
export const QUOTA_WARN_PERCENT = 80;
