// Browser side of Web Push. The service worker shows the notification when the app is closed;
// when the app is open, the page's own notification logic remains in charge.
import { clientId, deviceKind, isActive, watchInput } from "./kinbot/activity.ts"; // Quiet while a desktop is active
import { t } from "./i18n.ts";
import { isInstalledWindow } from "./kinbot/install.ts";
function keyBytes(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0)).buffer;
}

/** What a subscription attempt produced, so the Settings panel can say why it failed. */
export type PushResult = { ok: boolean; reason?: string };

export type PushDeviceStatus = {
  supported: boolean;
  /** Web Push needs HTTPS; a plain-HTTP page cannot subscribe even when the API exists. */
  secure: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
  /** This browser's subscription endpoint, so the Settings test reaches this device only. */
  endpoint?: string;
  endpointHost?: string;
};

let pending: Promise<PushResult> | null = null;
// Set by startPushPresence: says again what this device is looking at.
let resendPresence = () => {};

// Set when the user turns push off on this device, so a reload or a first message doesn't quietly
// subscribe it again while the browser's permission is still "granted". Settings › Notifications clears it.
const PUSH_OFF = "kinbot.push.off";
export function pushTurnedOff(): boolean {
  try {
    return localStorage.getItem(PUSH_OFF) === "1";
  } catch {
    return false;
  }
}
function setPushOff(off: boolean) {
  try {
    if (off) localStorage.setItem(PUSH_OFF, "1");
    else localStorage.removeItem(PUSH_OFF);
  } catch {
    /* Storage may be unavailable; the gateway already knows. */
  }
}

/**
 * Registering and turning off run one at a time across this device's tabs (Web Locks), so another
 * tab's registration can't post after this one removed the endpoint. Without the API, just run.
 */
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  return locks?.request ? (locks.request("kinbot.push", work) as Promise<T>) : work();
}

/** A subscription made for another server key cannot receive this gateway's pushes. */
function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const key = subscription.options?.applicationServerKey;
  if (!key) return true;
  const a = new Uint8Array(key);
  const b = new Uint8Array(keyBytes(publicKey));
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function reason(error: unknown): string {
  if (error instanceof Error) return error.name && error.message ? `${error.name}: ${error.message}` : error.message;
  return String(error);
}

/** Subscribe this browser to push when permission is already granted, unless push was turned off here. Safe to call often. */
export function ensurePushSubscription(): Promise<PushResult> {
  if (pushTurnedOff()) return Promise.resolve({ ok: false, reason: t("push.off") });
  if (pending) return pending;
  pending = exclusive(async (): Promise<PushResult> => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      return { ok: false, reason: t("push.noSupport") };
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") {
      return { ok: false, reason: t("push.noPermission") };
    }
    try {
      const registration = await navigator.serviceWorker.ready;
      const response = await fetch("/api/push/key", { cache: "no-store" });
      if (!response.ok) return { ok: false, reason: t("push.noKey", { status: response.status }) };
      const { publicKey } = (await response.json()) as { publicKey?: unknown };
      if (typeof publicKey !== "string" || !publicKey) return { ok: false, reason: t("push.emptyKey") };
      let subscription = await registration.pushManager.getSubscription();
      if (subscription && !sameKey(subscription, publicKey)) {
        // The gateway's VAPID key changed: the old endpoint is useless here.
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      });
      // Push may have been turned off (here or in another tab) while this was in flight.
      if (pushTurnedOff()) return { ok: false, reason: t("push.off") };
      const saved = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON(), device: deviceKind() }), // The gateway keeps a phone quiet while a desktop is active
      });
      if (!saved.ok) {
        const body = (await saved.json().catch(() => null)) as { error?: unknown } | null;
        return {
          ok: false,
          reason: typeof body?.error === "string" ? body.error : t("push.refused", { status: saved.status }),
        };
      }
      // The gateway only now knows this device, so anything said before this was not heard.
      resendPresence();
      return { ok: true };
    } catch (error) {
      console.error("[push] subscription failed", error);
      return { ok: false, reason: reason(error) };
    }
  }).finally(() => {
    pending = null;
  });
  return pending;
}

/** What this browser can do right now: permission, support and whether it has a subscription. */
export async function pushDeviceStatus(): Promise<PushDeviceStatus> {
  const supported =
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined";
  const permission: PushDeviceStatus["permission"] =
    typeof Notification === "undefined" ? "unsupported" : Notification.permission;
  let subscribed = false;
  let endpoint: string | undefined;
  let endpointHost: string | undefined;
  if (supported) {
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      subscribed = Boolean(subscription) && !pushTurnedOff();
      if (subscription) {
        endpoint = subscription.endpoint;
        try {
          endpointHost = new URL(subscription.endpoint).host;
        } catch {
          /* A malformed endpoint still counts as subscribed. */
        }
      }
    } catch {
      /* A registration that cannot be read means no usable subscription yet. */
    }
  }
  return {
    supported,
    secure: typeof isSecureContext === "boolean" ? isSecureContext : true,
    permission,
    subscribed,
    endpoint,
    endpointHost,
  };
}

/**
 * Turn push off on this device. The gateway forgets the endpoint first: if that fails, the browser
 * keeps its subscription, so a retry can still name it. Only then does the browser drop it.
 */
export async function disablePushNotifications(): Promise<PushResult> {
  // Off first, so a registration already in flight (this tab or another) stops before it posts, and
  // wait for one in this tab to settle so its POST can't land after the removal below.
  setPushOff(true);
  await pending?.catch(() => undefined);
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return { ok: true };
  return exclusive(() => removeSubscription());
}

async function removeSubscription(): Promise<PushResult> {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    // Twice at most: if the browser rotated the subscription while this ran (and the worker renewed
    // it on the gateway), the new endpoint is removed too. A renewal landing after that is refused,
    // since the endpoint it replaces is gone.
    for (let pass = 0, last = ""; pass < 2; pass += 1) {
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription || subscription.endpoint === last) break;
      last = subscription.endpoint;
      const response = await fetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (!response.ok) {
        setPushOff(false);
        return { ok: false, reason: t("push.removeFailed", { status: response.status }) };
      }
      // The gateway no longer sends here; a browser that fails to drop the endpoint only keeps a dead one.
      await subscription.unsubscribe().catch(() => false);
    }
    return { ok: true };
  } catch (error) {
    setPushOff(false);
    return { ok: false, reason: reason(error) };
  }
}

// How often a device repeats what it is looking at. The gateway forgets the claim after 30 s
// (WATCHING_MS in server/push.mts), so one lost report doesn't let a push through.
const PRESENCE_MS = 12_000;

/** Whether this page is the installed app (the home screen's, on a phone). */
const installed = () =>
  isInstalledWindow({ navigator, matchMedia: typeof matchMedia === "function" ? matchMedia : undefined });

/** The room, conversation or Bot's chat this page has open, or nothing when it looks away. */
export type PushView = { bot: string | null; room: string | null; thread?: string | null };

/**
 * Keep the gateway told which Bot's conversation or which room this device has open and in focus
 * (nothing when it looks away), so it doesn't push what is already on screen. `watching` is the
 * page's own "the user is looking at this" rule; `onChange` subscribes to whatever can change its
 * answer besides focus.
 */
export function startPushPresence(watching: () => PushView, onChange: (listener: () => void) => void): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  // Said with every report, subscribed or not: a desktop that never turned push on is still the one the person is using.
  const id = clientId();
  const device = deviceKind();
  const input = watchInput(window, Date.now, () => sync());
  const active = () =>
    isActive({
      visible: document.visibilityState === "visible",
      focused: document.hasFocus(),
      lastInputAt: input.lastInputAt(),
      now: Date.now(),
    });
  // undefined: nothing has reached the gateway yet.
  let reported: string | undefined;
  let reportedAt = 0;
  const sync = () => {
    const { bot, room, thread } = watching();
    const here = active();
    const view = room ? `room:${room}` : thread ? `thread:${thread}` : bot ? `bot:${bot}` : "";
    const key = `${view}|${here ? "active" : "idle"}`;
    // Nothing to say (not looking, not active) is said once, to take back an earlier claim, and not repeated.
    const silent = !view && !here;
    if (key === reported && (silent || Date.now() - reportedAt < PRESENCE_MS)) return;
    if (silent && reported === undefined) return;
    reported = key;
    reportedAt = Date.now();
    void (async () => {
      const subscription =
        "PushManager" in window
          ? await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()
          : undefined;
      // keepalive lets the "looked away" report finish while the page is being hidden or closed.
      await fetch("/api/push/presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: subscription?.endpoint,
          bot,
          room,
          thread: thread ?? null,
          // (#288) A phone also says whether it runs as the installed app: the first run's phone step ticks "Install" with it.
          client: { id, device, active: here, ...(device === "phone" ? { installed: installed() } : {}) },
        }),
        keepalive: true,
      });
    })().catch(() => {});
  };
  resendPresence = () => {
    reported = undefined;
    sync();
  };
  onChange(sync);
  for (const type of ["focus", "blur", "pagehide", "pageshow"]) window.addEventListener(type, sync);
  document.addEventListener("visibilitychange", sync);
  setInterval(sync, PRESENCE_MS);
  sync();
}

/** Ask for notification permission and, if granted, register the push subscription. */
export function enablePushNotifications(): Promise<PushResult> {
  if (typeof Notification === "undefined") return Promise.resolve({ ok: false, reason: t("push.noNotifications") });
  // Without the Push API (the Mac app's web view), granted permission still turns on the page's own
  // notifications, so it counts as enabled.
  const subscribe = () => {
    setPushOff(false);
    return "PushManager" in window ? ensurePushSubscription() : Promise.resolve<PushResult>({ ok: true });
  };
  if (Notification.permission === "granted") return subscribe();
  if (Notification.permission === "denied") {
    return Promise.resolve({
      ok: false,
      reason: t("push.blocked"),
    });
  }
  return Notification.requestPermission()
    .then((permission) => (permission === "granted" ? subscribe() : { ok: false, reason: t("push.notGranted") }))
    .catch(() => ({ ok: false, reason: t("push.askFailed") }));
}
