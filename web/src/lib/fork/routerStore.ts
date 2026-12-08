// fork (#125): the router's state, read once and shared: Settings (the card, the daily limit row's place in the nav's
// search) and the room's menu (whether "The router picks" is offered, and whether it is paused) look at the same copy.
// It is read again when Settings changes it (`routerChanged`) and whenever a reader asks (`reload`): a pause ends by itself.
import { useEffect, useSyncExternalStore } from "react";
import { onRouterChanged, routerApi, type RouterView } from "./router";

type Snapshot = { view: RouterView | null; loaded: boolean };

let snapshot: Snapshot = { view: null, loaded: false };
const watchers = new Set<() => void>();
let started = false;

const publish = (next: Snapshot) => {
  snapshot = next;
  watchers.forEach((watcher) => watcher());
};

/** Asks the gateway; a failure keeps what was known (the room still works: the lead answers). */
export async function reloadRouter(): Promise<RouterView | null> {
  try {
    const view = await routerApi.get();
    publish({ view, loaded: true });
    return view;
  } catch {
    publish({ view: snapshot.view, loaded: true });
    return snapshot.view;
  }
}

/** Puts a view the gateway just answered in place of the copy, without asking again. */
export const setRouterView = (view: RouterView) => publish({ view, loaded: true });

function subscribe(watcher: () => void) {
  watchers.add(watcher);
  if (!started) {
    started = true;
    onRouterChanged(() => void reloadRouter());
    void reloadRouter();
  }
  return () => void watchers.delete(watcher);
}

export function useRouterView(): Snapshot & { reload: () => Promise<RouterView | null> } {
  const now = useSyncExternalStore(subscribe, () => snapshot);
  useEffect(() => {
    // A reader that mounts after the first read looks again: a pause or a day's limit may have ended.
    if (snapshot.loaded) void reloadRouter();
  }, []);
  return { ...now, reload: reloadRouter };
}

/** For tests: forget what was read. */
export function resetRouterStore() {
  snapshot = { view: null, loaded: false };
  started = false;
  watchers.clear();
}
