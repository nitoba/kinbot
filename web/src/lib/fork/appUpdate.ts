// fork: "New version · Reload" (docs/design/ROUND-APP.md, R4). An installed app can stay open for weeks. Two things kept it
// on the old bundle after an upgrade: nothing asked the browser to look for a newer service worker while the window was
// open (it only looks on a navigation, or when a day has passed), and the worker that did take over reloaded the page
// without saying so, or not at all. Now the page looks by itself: when it becomes visible, when the network or the
// gateway comes back (a gateway that restarted is how an upgrade ends), and every ten minutes. A new worker that takes
// over from an old one turns on `ready`, and the app shows a notice with one button. The worker no longer navigates the
// window itself (sw.ts), so a person in the middle of something is never reloaded under their hands.
import { useSyncExternalStore } from "react";

/** How often an open, visible window looks for a newer worker. A check is one conditional request for /sw.js. */
export const CHECK_MS = 10 * 60 * 1000;

export interface UpdateState {
  /** A newer version of the app is installed and waiting for a reload. */
  ready: boolean;
  /** The person said "later"; the notice stays away until the next version. */
  dismissed: boolean;
  /** Reload was pressed. */
  reloading: boolean;
}

/** What the watcher needs from the page: the service worker container and the document, or stand-ins in a test. */
export interface UpdateEnv {
  serviceWorker: {
    controller: unknown;
    addEventListener(type: "controllerchange", listener: () => void): void;
    removeEventListener(type: "controllerchange", listener: () => void): void;
    getRegistration(): Promise<{ update(): Promise<unknown>; active?: unknown } | undefined>;
  };
  document: {
    visibilityState: string;
    addEventListener(type: "visibilitychange", listener: () => void): void;
    removeEventListener(type: "visibilitychange", listener: () => void): void;
  };
  window: {
    addEventListener(type: "online" | "vite:preloadError", listener: () => void): void;
    removeEventListener(type: "online" | "vite:preloadError", listener: () => void): void;
    setInterval(listener: () => void, ms: number): number;
    clearInterval(id: number): void;
  };
  /** Calls back when the gateway answers again after being away (the store's connection, wired in main.tsx). */
  onReconnect?: (listener: () => void) => () => void;
  reload: () => void;
}

export function createUpdateWatcher(env: UpdateEnv) {
  let state: UpdateState = { ready: false, dismissed: false, reloading: false };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<UpdateState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  // A worker that takes over from another one means a newer build is installed. The first worker of a first visit
  // claims a page that had none: that is the app arriving, not an update.
  let controller = env.serviceWorker.controller;
  // A hard reload (Shift+Reload) loads the page with no controller although a worker is installed: the next one to
  // claim it is still a newer build, not the app arriving.
  let installed = Boolean(controller);
  void env.serviceWorker
    .getRegistration()
    .then((registration) => {
      if (registration?.active) installed = true;
    })
    .catch(() => {});
  const onController = () => {
    const next = env.serviceWorker.controller;
    const replaced = Boolean(installed && next && controller !== next);
    installed = installed || Boolean(next);
    controller = next;
    if (replaced) set({ ready: true, dismissed: false });
  };
  env.serviceWorker.addEventListener("controllerchange", onController);

  /** Ask the browser to fetch /sw.js now; a different one installs, takes over, and `onController` fires. */
  const check = () =>
    env.serviceWorker
      .getRegistration()
      .then((registration) => registration?.update())
      .then(() => undefined)
      .catch(() => {}); // offline or signed out: the next check tries again
  const onVisible = () => {
    if (env.document.visibilityState === "visible") void check();
  };
  env.document.addEventListener("visibilitychange", onVisible);
  env.window.addEventListener("online", check);
  // A page still on the old build asks for one of its lazy chunks (a PDF, a diagram) after the new build replaced it:
  // the import fails. Say so again, even after "Later": the reload is what brings the chunk back.
  const onStale = () => set({ ready: true, dismissed: false });
  env.window.addEventListener("vite:preloadError", onStale);
  const stopReconnect = env.onReconnect?.(check);
  const timer = env.window.setInterval(onVisible, CHECK_MS);

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    check,
    dismiss: () => set({ dismissed: true }),
    reload() {
      set({ reloading: true });
      env.reload();
    },
    stop() {
      env.serviceWorker.removeEventListener("controllerchange", onController);
      env.document.removeEventListener("visibilitychange", onVisible);
      env.window.removeEventListener("online", check);
      env.window.removeEventListener("vite:preloadError", onStale);
      stopReconnect?.();
      env.window.clearInterval(timer);
      listeners.clear();
    },
  };
}

export type UpdateWatcher = ReturnType<typeof createUpdateWatcher>;

let shared: UpdateWatcher | null = null;

/** Start watching for a newer version. Called once, from main.tsx, where the service worker is registered. */
export function watchAppUpdate(env: UpdateEnv): UpdateWatcher {
  return (shared ??= createUpdateWatcher(env));
}

const none: UpdateState = { ready: false, dismissed: false, reloading: false };

/** The notice's state, live; `reload` and `dismiss` are the two buttons. */
export function useAppUpdate() {
  const watcher = shared;
  const state = useSyncExternalStore(
    (listener) => watcher?.subscribe(listener) ?? (() => {}),
    () => watcher?.get() ?? none,
  );
  return { ...state, reload: () => watcher?.reload(), dismiss: () => watcher?.dismiss() };
}
