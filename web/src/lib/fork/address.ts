// fork: "Kinbot has a new address" (issue #88). When Kinbot has a name of its own (https://kinbot.localhost) and this page was
// opened at the old address (http://127.0.0.1:3780), the app says so once. An installed app and its push subscriptions belong to
// the address they were made on, so the person has to open the new one and set them up again: the old address keeps working, and
// nothing here moves anything by itself. The gateway says whether the name works right now (`GET /api/address`), so the app never
// points anyone at an address that is down. "Not now" is remembered per address in this browser.
import { useSyncExternalStore } from "react";
import { apiRequest } from "../api";

export const DISMISS_KEY = "kinbot.address.dismissed";

export type AddressState = {
  /** The new address, when it works right now and isn't the one this page is on. */
  url: string | null;
  /** The person said "not now" to this address. */
  dismissed: boolean;
};

/** What the watcher needs from the page: where it is, how to ask the gateway, and the browser's storage (null when it can't be used). */
export type AddressEnv = {
  origin: string;
  ask: () => Promise<{ url: string | null } | null>;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
};

/** The address to offer: valid, not the page's own, and a different origin than this page. */
export function offerable(url: unknown, origin: string): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) && parsed.origin !== origin ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function createAddressWatcher(env: AddressEnv) {
  let state: AddressState = { url: null, dismissed: false };
  const listeners = new Set<() => void>();
  const set = (next: AddressState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  const remembered = (url: string) => {
    try {
      return env.storage?.getItem(DISMISS_KEY) === url;
    } catch {
      return false;
    }
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Asks the gateway once; an old gateway, a proxy's page or an error leaves the app as it was. */
    async load() {
      try {
        const url = offerable((await env.ask())?.url, env.origin);
        set({ url, dismissed: url ? remembered(url) : false });
      } catch {
        set({ url: null, dismissed: false });
      }
    },
    dismiss() {
      if (!state.url) return;
      try {
        env.storage?.setItem(DISMISS_KEY, state.url);
      } catch {
        /* private window: it comes back next time, which is harmless */
      }
      set({ ...state, dismissed: true });
    },
  };
}

const storageOf = () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

export const addressWatcher = createAddressWatcher({
  origin: typeof location === "undefined" ? "" : location.origin,
  ask: () => apiRequest<{ url: string | null }>("/api/address"),
  storage: storageOf(),
});

export const useAddress = () => useSyncExternalStore(addressWatcher.subscribe, addressWatcher.get);
