// (#307) The dashboard ("Painel"): the cards bots draw in chats (#204), pinned to tabs and kept fresh by a routine. The
// gateway keeps it (server/dashboard.mts); this file is what both ends agree a card, a tab and their limits are.
import type { UiSpec } from "./ui-spec.mts";

export const DASHBOARD_LIMITS = Object.freeze({
  tabs: 12,
  tabName: 24,
  cards: 60,
  title: 80,
  ask: 600,
  why: 160,
  home: 3,
});

export type CardSize = "small" | "wide";
/** Why a card didn't update: the routine's run was missed (the computer was off or asleep), it failed, an app it needs is
 * disconnected, or the bot said why in its own words. */
export type StaleReason = "off" | "failed" | "app" | "other";

export type DashboardTab = { id: string; name: string };

export type DashboardCard = {
  id: string;
  tabId: string;
  bot: string;
  /** The chat the card came from: "Open chat" goes there. */
  threadId: string;
  /** The tool call that drew it in that chat, when it was pinned from there (the chat's "Pinned" state). */
  itemId: string | null;
  title: string;
  spec: UiSpec;
  /** What the routine asks again on each refresh. */
  ask: string;
  size: CardSize;
  home: boolean;
  pinnedAt: string;
  updatedAt: string;
  /** The routine that keeps it up to date; null: pinned as it is. */
  routine: { taskId: string; time: string } | null;
  /** A refresh is on its way since then. */
  refreshing: string | null;
  stale: { reason: StaleReason; at: string; why?: string; app?: string } | null;
};

export type DashboardView = {
  tabs: DashboardTab[];
  cards: DashboardCard[];
  /** Suggestions the person said no to: `${bot}:${key}`. */
  declined: string[];
};

export const TAB_ID = /^tab_[a-z0-9]{8,16}$/;
export const CARD_ID = /^card_[a-z0-9]{8,16}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DEFAULT_TIME = "08:00";

/** One plain line, at most `max` characters. */
export const oneLine = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value
        .replace(/\p{Cc}+/gu, " ")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, max)
    : "";

/** A tab's name as typed: one line, short. "" is no name. */
export const tabName = (value: unknown) => oneLine(value, DASHBOARD_LIMITS.tabName);

/** What a suggestion is about, so a "No" is remembered for that one: the card's title, folded. */
export const suggestionKey = (title: string) =>
  title
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 80);

/** The card's title: the spec's root Card title, or what was given. */
export function cardTitle(spec: UiSpec, given?: unknown): string {
  return (
    oneLine(given, DASHBOARD_LIMITS.title) || oneLine(spec.elements[spec.root]?.props.title, DASHBOARD_LIMITS.title)
  );
}

/** Is this dashboard card the chat card (thread, the call that drew it, its title)? One card per chat and title: the bot's pin tool
 * doesn't know the call's id, so a card pinned by the bot, by the person or by accepting a suggestion all answer to the same
 * title. The chat shows "On your dashboard" for it, and a second pin of it is refused (the first is returned). */
export const isSource = (
  card: Pick<DashboardCard, "threadId" | "itemId" | "title">,
  threadId: string,
  itemId: string | null,
  title: string,
) => {
  if (card.threadId !== threadId) return false;
  if (itemId && card.itemId === itemId) return true;
  const key = suggestionKey(title);
  return !!key && suggestionKey(card.title) === key;
};

const STALE: readonly StaleReason[] = ["off", "failed", "app", "other"];
export const isStaleReason = (value: unknown): value is StaleReason => STALE.includes(value as StaleReason);
