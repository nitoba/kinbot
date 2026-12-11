// Installing Kinbot as an app (docs/design/ROUND-APP.md, R4). Chromium, Edge and Brave fire `beforeinstallprompt`
// once the page can be installed; the page holds the event and shows "Install app", and the button calls `prompt()`.
// The event can arrive before React mounts, so `watchInstall()` runs from main.tsx first thing and keeps the answer in
// a small store the sidebar reads (`useInstall`). The button goes away once the app is installed: in an app window
// (`display-mode: standalone`), or after `appinstalled`. Firefox can't install a web app on Linux, so it gets a short
// note with the way out instead of a button that would do nothing. Nothing here is a native control: the button is the
// app's own and the browser only draws its own confirmation.
import { useSyncExternalStore } from "react";

/** The event Chromium fires; the DOM lib doesn't know it. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** `ready`: Chromium said it can install us. `firefox`: no install here, say so. `safari`: only from its menu, say where. `installed`/`none`: show nothing. */
export type InstallKind = "ready" | "firefox" | "safari" | "installed" | "none";
/** `asking`: the browser's own dialog is open. `accepted`: yes, waiting for the app to appear. */
export type InstallStep = "idle" | "asking" | "accepted";

export interface InstallState {
  kind: InstallKind;
  step: InstallStep;
}

/** What the store needs from the page; the window itself, or a stand-in in a test. */
export interface InstallEnv {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  matchMedia?: (query: string) => {
    matches: boolean;
    addEventListener?: (type: "change", listener: () => void) => void;
    removeEventListener?: (type: "change", listener: () => void) => void;
  };
  navigator: { userAgent: string; standalone?: boolean; maxTouchPoints?: number };
}

/** How long "Installing…" waits for the browser's `appinstalled` before giving up. */
export const ACCEPTED_MS = 20_000;
const DISPLAY_MODES = ["standalone", "minimal-ui", "window-controls-overlay", "fullscreen"] as const;

/** True inside an installed app's own window (and on iOS, from the home screen). */
export function isInstalledWindow(env: Pick<InstallEnv, "matchMedia" | "navigator">): boolean {
  if (env.navigator.standalone === true) return true;
  return DISPLAY_MODES.some((mode) => env.matchMedia?.(`(display-mode: ${mode})`).matches === true);
}

/** Firefox on Linux: a desktop that can't install a web app. (Firefox elsewhere is left alone.) */
export function isFirefoxOnLinux(userAgent: string): boolean {
  return /firefox|fxios/i.test(userAgent) && /linux|x11/i.test(userAgent) && !/android|mobile|tablet/i.test(userAgent);
}

/**
 * Safari on a Mac, 17 or newer: File › Add to Dock makes an app of the page, and there is no event or call for it. Other
 * browsers carry "Safari" in their name too, and an iPad calls itself a Mac (a Mac has no touch screen).
 */
export function isSafariOnMac({ userAgent, maxTouchPoints = 0 }: InstallEnv["navigator"]): boolean {
  if (!/Macintosh/.test(userAgent) || maxTouchPoints > 1) return false;
  if (/Chrom|Edg|OPR|Firefox|FxiOS|CriOS/.test(userAgent)) return false;
  return Number(/Version\/(\d+)[\d.]* Safari\//.exec(userAgent)?.[1] ?? 0) >= 17;
}

export function createInstallStore(env: InstallEnv) {
  let deferred: InstallPromptEvent | null = null;
  let installed = isInstalledWindow(env);
  let step: InstallStep = "idle";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const kindNow = (): InstallKind =>
    installed
      ? "installed"
      : deferred || step === "accepted"
        ? "ready"
        : isFirefoxOnLinux(env.navigator.userAgent)
          ? "firefox"
          : isSafariOnMac(env.navigator)
            ? "safari"
            : "none";
  let state: InstallState = { kind: kindNow(), step };
  const publish = () => {
    const next = { kind: kindNow(), step };
    if (next.kind === state.kind && next.step === state.step) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const onPrompt = (event: Event) => {
    // Without this Chromium shows its own mini bar; we show ours, when the person is looking at it.
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    publish();
  };
  const onInstalled = () => {
    clearTimeout(timer);
    deferred = null;
    installed = true;
    step = "idle";
    publish();
  };
  const modes = DISPLAY_MODES.map((mode) => env.matchMedia?.(`(display-mode: ${mode})`)).filter(Boolean);
  const onMode = () => {
    installed = isInstalledWindow(env);
    publish();
  };
  env.addEventListener("beforeinstallprompt", onPrompt);
  env.addEventListener("appinstalled", onInstalled);
  for (const mode of modes) mode?.addEventListener?.("change", onMode);

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Open the browser's install dialog. An event works once: whatever the answer, the next one is a new event. */
    async install(): Promise<"accepted" | "dismissed" | "unavailable"> {
      const event = deferred;
      if (!event || step === "asking") return "unavailable";
      step = "asking";
      publish();
      try {
        await event.prompt();
        const { outcome } = await event.userChoice;
        deferred = null;
        // Accepted: `appinstalled` follows and ends it. Dismissed: back to nothing until Chromium offers again.
        step = outcome === "accepted" ? "accepted" : "idle";
        publish();
        // `appinstalled` normally ends it; if the browser never says, stop showing "Installing…" after a while.
        if (step === "accepted") timer = setTimeout(() => ((step = "idle"), publish()), ACCEPTED_MS);
        return outcome;
      } catch {
        deferred = null;
        step = "idle";
        publish();
        return "dismissed";
      }
    },
    stop() {
      clearTimeout(timer);
      env.removeEventListener("beforeinstallprompt", onPrompt);
      env.removeEventListener("appinstalled", onInstalled);
      for (const mode of modes) mode?.removeEventListener?.("change", onMode);
      listeners.clear();
    },
  };
}

export type InstallStore = ReturnType<typeof createInstallStore>;

let shared: InstallStore | null = null;

/** Start listening for the install event. Called once, before the app renders. */
export function watchInstall(env: InstallEnv = window): InstallStore {
  return (shared ??= createInstallStore(env));
}

const idle: InstallState = { kind: "none", step: "idle" };

/** What the install button shows, live. */
export function useInstall(): InstallState & { install: () => Promise<"accepted" | "dismissed" | "unavailable"> } {
  const store = shared;
  const state = useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => {}),
    () => store?.get() ?? idle,
  );
  return { ...state, install: () => store?.install() ?? Promise.resolve("unavailable") };
}
