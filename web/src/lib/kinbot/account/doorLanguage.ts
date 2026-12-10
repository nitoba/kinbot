// The language someone picks before they are signed in. There is no owner yet to save it for, so it is kept for this tab, and the
// app saves it as the owner's setting once its settings load (LocaleBoundary). Without this the app's saved language (or the
// browser's) would win right after the sign-in, and the choice would look lost.
import { isLocale, type Locale } from "../../../../../shared/i18n/index.mts";
import { setLocale } from "../../i18n.ts";

const KEY = "kinbot.account.language";

export function chooseDoorLanguage(locale: Locale) {
  try {
    sessionStorage.setItem(KEY, locale);
  } catch {
    /* it still holds until the page reloads */
  }
  setLocale(locale);
}

/** The choice made at the door, once: whoever takes it saves it. */
export function takeDoorLanguage(): Locale | null {
  try {
    const kept = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return isLocale(kept) ? kept : null;
  } catch {
    return null;
  }
}
