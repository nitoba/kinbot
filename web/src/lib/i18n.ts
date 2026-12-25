// the page's side of the translations (shared/i18n/index.mts is the model). `t("key", { name })` speaks the current
// locale; the locale is the owner's choice in Settings, else what the browser speaks, and it is kept in localStorage so the first
// paint is already right. A change of locale remounts the app (LocaleBoundary), so no component needs to subscribe to it.
import { useSyncExternalStore } from "react";
import {
  formatDate,
  formatList,
  formatMoney,
  formatNumber,
  isLocale,
  pickLocale,
  translate,
  type DateStyle,
  type Locale,
  type MessageKey,
  type Params,
} from "../../../shared/i18n/index.mts";

const STORED = "kinbot.language";

const browserTags = (): readonly string[] => {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
};

/** What the browser speaks, as one of Kinbot's locales. */
export const browserLocale = (): Locale => pickLocale(browserTags());

function remembered(): Locale | null {
  try {
    const value = localStorage.getItem(STORED);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

/** The page's own `lang`, for screen readers and spell checkers (a test page may have no document element). */
function markLanguage(locale: Locale) {
  if (typeof document !== "undefined" && document.documentElement) document.documentElement.lang = locale;
}

let current: Locale = remembered() ?? browserLocale();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export const getLocale = () => current;

export function setLocale(next: Locale) {
  if (next === current) return;
  current = next;
  try {
    localStorage.setItem(STORED, next);
  } catch {
    // the choice still holds for this visit
  }
  markLanguage(next);
  for (const listener of listeners) listener();
}

/** The locale for a saved language: the owner's own, or the browser's when it is "auto" or not there yet. */
export const localeOfLanguage = (language: unknown): Locale => (isLocale(language) ? language : browserLocale());

export const t = (key: MessageKey, params?: Params): string => translate(current, key, params);

/** Short things on one line, with a dot between them. The dot stays with the word before it, so no line starts with one. */
export const dots = (parts: readonly (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join("\u00a0· ");

export const useLocale = (): Locale => useSyncExternalStore(subscribe, getLocale, getLocale);

/** Money, dates and numbers in the current locale. */
export const fmt = {
  number: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(current, value, options),
  money: (amount: number, currency: string, options?: Intl.NumberFormatOptions) =>
    formatMoney(current, amount, currency, options),
  list: (items: readonly string[]) => formatList(current, items),
  date: (value: Date | number, style?: DateStyle, timeZone?: string) => formatDate(current, value, style, timeZone),
};

markLanguage(current);
