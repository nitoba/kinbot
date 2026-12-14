// The dashboard (#307): the cards bots drew in chats, pinned to tabs and kept fresh by their bots' routines. The gateway keeps
// them (`/api/dashboard`, server/dashboard.mts) and says when they change (`dashboard` on /api/events); this file reads them,
// sends what the person does, and words a card's footer. Each answer is the whole view, so nothing is guessed here.
import { create } from "zustand";
import { apiRequest } from "../api";
import { fmt, t } from "../i18n";
import { agoText } from "./routines";
import { checkUiSpec } from "../../../../shared/ui-spec.mts";
import { DASHBOARD_LIMITS, isSource, type DashboardCard, type DashboardView } from "../../../../shared/dashboard.mts";

export type { DashboardCard, DashboardTab, DashboardView } from "../../../../shared/dashboard.mts";

type Store = DashboardView & { loaded: boolean; failed: boolean };
export const useDashboard = create<Store>(() => ({ tabs: [], cards: [], declined: [], loaded: false, failed: false }));

const str = (value: unknown): value is string => typeof value === "string";

/** The view as far as the page trusts it: a card whose spec this page wouldn't draw is left out. */
export function parseView(raw: unknown): DashboardView {
  const v = (raw ?? {}) as Partial<Record<keyof DashboardView, unknown>>;
  const tabs = (Array.isArray(v.tabs) ? v.tabs : [])
    .filter((tab): tab is { id: string; name: string } => !!tab && str(tab.id) && str(tab.name))
    .slice(0, DASHBOARD_LIMITS.tabs)
    .map(({ id, name }) => ({ id, name }));
  const cards = (Array.isArray(v.cards) ? v.cards : [])
    .slice(0, DASHBOARD_LIMITS.cards)
    .flatMap((entry): DashboardCard[] => {
      const card = entry as DashboardCard | null;
      if (!card || ![card.id, card.tabId, card.bot, card.threadId, card.title, card.updatedAt].every(str)) return [];
      const checked = checkUiSpec(card.spec);
      return checked.ok ? [{ ...card, spec: checked.spec, size: card.size === "wide" ? "wide" : "small" }] : [];
    });
  return { tabs, cards, declined: (Array.isArray(v.declined) ? v.declined : []).filter(str) };
}

const take = (raw: unknown) => {
  useDashboard.setState({ ...parseView(raw), loaded: true, failed: false });
};

let loading: Promise<void> | null = null;
let again = false;

/** `GET /api/dashboard`. Asked while it is on its way, it asks once more after. */
export function loadDashboard(): Promise<void> {
  if (loading) {
    again = true;
    return loading;
  }
  loading = apiRequest<unknown>("/api/dashboard", { cache: "no-store" })
    .then(take)
    .catch(() => {
      if (!useDashboard.getState().loaded) useDashboard.setState({ failed: true });
    })
    .finally(() => {
      loading = null;
      if (again) {
        again = false;
        void loadDashboard();
      }
    });
  return loading;
}

/** The gateway says something changed (here, on another device, or a bot's routine redrew a card). */
export const receiveDashboard = () => void loadDashboard();

async function send<T extends { view?: unknown }>(path: string, method: string, body?: unknown): Promise<T> {
  const answer = await apiRequest<T>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (answer.view) take(answer.view);
  return answer;
}

export type PinRequest = {
  bot: string;
  threadId: string;
  itemId: string | null;
  spec: unknown;
  ask: string;
  tabId?: string;
  tabName?: string;
  keep: boolean;
  time?: string;
};

export const pinCard = (input: PinRequest) =>
  send<{ view: unknown; card: DashboardCard; routineError?: string }>("/api/dashboard/cards", "POST", input);

export const changeCard = (
  id: string,
  patch: Partial<{ tabId: string; size: "small" | "wide"; home: boolean; time: string; keep: boolean }>,
) => send(`/api/dashboard/cards/${id}`, "PATCH", patch);

export const unpinCard = (id: string) => send(`/api/dashboard/cards/${id}`, "DELETE");
export const restoreCard = (id: string) => send(`/api/dashboard/cards/${id}/restore`, "POST", {});
export const refreshCard = (id: string) => send(`/api/dashboard/cards/${id}/refresh`, "POST", {});
export const addTab = (name: string) =>
  send<{ view: unknown; tab: { id: string; name: string } }>("/api/dashboard/tabs", "POST", { name });
export const renameTab = (id: string, name: string) => send(`/api/dashboard/tabs/${id}`, "PATCH", { name });
export const removeTab = (id: string) => send(`/api/dashboard/tabs/${id}`, "DELETE");
export const declineSuggestion = (bot: string, title: string) =>
  send("/api/dashboard/declined", "POST", { bot, title });

/** A new order for one tab's cards: the page shows it at once, and a refusal puts the gateway's back. */
export async function orderCards(tabId: string, ids: string[]) {
  const before = useDashboard.getState().cards;
  const inTab = ids.flatMap((id) => before.find((card) => card.id === id) ?? []);
  let at = 0;
  useDashboard.setState({ cards: before.map((card) => (card.tabId === tabId ? (inTab[at++] ?? card) : card)) });
  try {
    await send("/api/dashboard/order", "PUT", { tabId, ids });
  } catch (error) {
    useDashboard.setState({ cards: before });
    throw error;
  }
}

/** The tabs' new order, the same way. */
export async function orderTabs(ids: string[]) {
  const before = useDashboard.getState().tabs;
  useDashboard.setState({ tabs: ids.flatMap((id) => before.find((tab) => tab.id === id) ?? []) });
  try {
    await send("/api/dashboard/tabs", "PUT", { ids });
  } catch (error) {
    useDashboard.setState({ tabs: before });
    throw error;
  }
}

/** The card on the dashboard for this chat card (whoever pinned it: the person, the bot when asked, or a suggestion). */
export const pinnedFrom = (cards: DashboardCard[], threadId: string, itemId: string, title: string) =>
  cards.find((card) => isSource(card, threadId, itemId, title)) ?? null;

export const tabCards = (cards: DashboardCard[], tabId: string | null) => cards.filter((card) => card.tabId === tabId);

/** Home's strip: the cards marked "Show on Home", at most three, in the dashboard's order. */
export const homeCards = (cards: DashboardCard[]) => cards.filter((card) => card.home).slice(0, DASHBOARD_LIMITS.home);

/** "08:00" in the person's own clock ("8:00 AM" in English). */
export function clockText(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date(2026, 0, 1, hours, minutes);
  return Number.isNaN(date.getTime()) ? time : fmt.date(date, "time");
}

export type CardStatus = { tone: "quiet" | "busy" | "warning"; text: string; icon: "refresh" | "pin" | "alert" };

/** What a card's footer says: updating, why it didn't update, pinned as it is, or how fresh it is. */
export function cardStatus(card: DashboardCard, now: number): CardStatus {
  if (card.refreshing) return { tone: "busy", text: t("dash.updating"), icon: "refresh" };
  if (card.stale) {
    const { reason, why, app } = card.stale;
    const text =
      reason === "off"
        ? t("dash.stale.off")
        : reason === "failed"
          ? t("dash.stale.failed")
          : reason === "app" && app
            ? t("dash.stale.app", { app })
            : why
              ? t("dash.stale.other", { why })
              : t("dash.stale.plain");
    return { tone: "warning", text, icon: "alert" };
  }
  if (!card.routine) return { tone: "quiet", text: t("dash.still"), icon: "pin" };
  const at = Date.parse(card.updatedAt);
  const ms = now - at;
  if (ms < 60_000) return { tone: "quiet", text: t("dash.updatedJust"), icon: "refresh" };
  // A card updated today, an hour ago or more, says when; a fresher one or an older one says how long ago.
  if (ms >= 3_600_000 && new Date(at).toDateString() === new Date(now).toDateString())
    return { tone: "quiet", text: t("dash.updatedAt", { time: fmt.date(new Date(at), "time") }), icon: "refresh" };
  return { tone: "quiet", text: agoText(card.updatedAt, now), icon: "refresh" };
}
