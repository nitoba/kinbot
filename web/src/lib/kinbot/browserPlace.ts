// The four places the Browser view lives in, and the one switch between them (#119). It is a preference of this
// device: a phone is always the card in the chat (which opens full screen), a desktop remembers the last place it chose.
import { t } from "../i18n.ts";

export type Place = "chat" | "beside" | "floating" | "window";
export const PLACES: readonly { id: Place; label: string }[] = [
  {
    id: "chat",
    get label() {
      return t("bplaceLib.inChat");
    },
  },
  {
    id: "beside",
    get label() {
      return t("words.besideChat");
    },
  },
  {
    id: "floating",
    get label() {
      return t("words.floating");
    },
  },
  {
    id: "window",
    get label() {
      return t("words.window");
    },
  },
];
export const PLACE_KEY = "kinbot.browser.place";
export const PRIVACY_KEY = "kinbot.browser.privacy";

const places = new Set<string>(PLACES.map((place) => place.id));
const store = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function loadPlace(): Place {
  const saved = store()?.getItem(PLACE_KEY) ?? null;
  return saved && places.has(saved) ? (saved as Place) : "chat";
}
export function savePlace(place: Place) {
  try {
    store()?.setItem(PLACE_KEY, place);
  } catch {
    /* the choice lasts until the page closes */
  }
}
/** A phone has one place. */
export const placeFor = (place: Place, phone: boolean): Place => (phone ? "chat" : place);

export const seenPrivacy = () => store()?.getItem(PRIVACY_KEY) === "1";
export function markPrivacySeen() {
  try {
    store()?.setItem(PRIVACY_KEY, "1");
  } catch {
    /* it asks again next time */
  }
}

/** The address of the separate window: the same app, opened on one Bot's browser. */
export function windowUrl(
  slug: string,
  threadId: string,
  base = typeof location === "undefined" ? "http://localhost/" : location.href,
) {
  const url = new URL(base);
  url.search = "";
  url.hash = `browser/${encodeURIComponent(slug)}/${encodeURIComponent(threadId)}`;
  return url.toString();
}
export function parseWindowHash(hash: string): { slug: string; threadId: string } | null {
  const match = /^#browser\/([^/]+)\/([^/]+)$/.exec(hash);
  if (!match) return null;
  try {
    return { slug: decodeURIComponent(match[1]!), threadId: decodeURIComponent(match[2]!) };
  } catch {
    return null;
  }
}
