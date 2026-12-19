// The one-use links `kinbot setup-link` and `kinbot password` make: `/#setup=<token>` and `/#password=<token>` (a person's new
// password link, an admin's, is the same; and an organization's invite is `/#invite=<secret>`, which its page spends). The token is read
// once and taken out of the address bar at the same moment (the page of a browser's history, a screenshot or a shared screen must
// not keep it). It is held for this tab only, so a reload in the middle of the form doesn't lose it, and dropped when it is used or
// found to be no good. The hash is a place the gateway never sees: nothing here is sent anywhere except to `/api/account/link`
// and the routes that spend it.
import { create } from "zustand";

export type LinkKind = "setup" | "password" | "invite";
export type HeldLink = { kind: LinkKind; token: string };

const KEY = "kinbot.account.link";
const HASH = /^#(setup|password|invite)=([A-Za-z0-9_-]{16,256})$/;

/** The link in a hash, or null. Any other hash (the browser window's) is not ours. */
export const linkOfHash = (hash: string): HeldLink | null => {
  const match = HASH.exec(hash);
  return match ? { kind: match[1] as LinkKind, token: match[2]! } : null;
};

function readStored(): HeldLink | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (value && typeof value === "object") {
      const { kind, token } = value as Record<string, unknown>;
      if ((kind === "setup" || kind === "password" || kind === "invite") && typeof token === "string" && token)
        return { kind, token };
    }
  } catch {
    /* storage can be off: the link then lives in memory until the page reloads */
  }
  return null;
}

function store(link: HeldLink | null) {
  try {
    if (link) sessionStorage.setItem(KEY, JSON.stringify(link));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* memory only */
  }
}

export const useLink = create<{ link: HeldLink | null }>(() => ({ link: readStored() }));

/** Reads the address bar's link, takes it out of the bar and holds it. Safe to call at any time. */
export function captureLink(): HeldLink | null {
  if (typeof location === "undefined") return null;
  const found = linkOfHash(location.hash);
  if (!found) return useLink.getState().link;
  // `replaceState` leaves the page where it is and drops only the hash; no entry is added, so Back doesn't bring it back.
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  store(found);
  useLink.setState({ link: found });
  return found;
}

/** The link was just used: nothing keeps it past this page. The screen that used it stays up until it is done. */
export const spendLink = () => store(null);

/** The link is spent or no good: it is forgotten. */
export function dropLink() {
  store(null);
  useLink.setState({ link: null });
}

/** A link opened in a tab that is already running changes only the hash, which reloads nothing: listen for it. */
const readHash = () => void captureLink();
export function watchLinks(): () => void {
  window.addEventListener("hashchange", readHash);
  return () => window.removeEventListener("hashchange", readHash);
}
