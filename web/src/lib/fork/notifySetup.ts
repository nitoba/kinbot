// fork: the one step that turns notifications on ("Tell me when a bot needs me"): what state this device is in, what to
// say about it, and the two calls (turn on, send a test). `components/fork/NotificationsStep.tsx` draws it in Settings
// and on Home; the onboarding (R6) mounts the same component, so there is one place that knows how this works.
import {
  disablePushNotifications,
  enablePushNotifications,
  pushDeviceStatus,
  pushTurnedOff,
  type PushDeviceStatus,
} from "../push.ts";

/** off: can be turned on · on: this device is registered at the gateway · the rest explain why it can't be. */
export type NotifyStage = "unsupported" | "insecure" | "blocked" | "off" | "on";

export type NotifyState = {
  stage: NotifyStage;
  permission: PushDeviceStatus["permission"];
  endpoint?: string;
  devices: number | null;
};

export function notifyStage(device: PushDeviceStatus, registered: boolean): NotifyStage {
  if (!device.secure) return "insecure";
  if (!device.supported) return "unsupported";
  if (device.permission === "denied") return "blocked";
  // On only when the gateway confirms it holds this endpoint: one it refused or forgot shows off and can register again.
  return device.subscribed && registered ? "on" : "off";
}

/** The browser's side (permission, subscription) and the gateway's (does it hold this endpoint, how many devices). */
export async function loadNotifyState(): Promise<NotifyState> {
  const device = await pushDeviceStatus();
  let registered = false;
  let devices: number | null = null;
  try {
    const query = device.endpoint ? `?endpoint=${encodeURIComponent(device.endpoint)}` : "";
    const response = await fetch(`/api/push${query}`, { cache: "no-store" });
    if (response.ok) {
      const body = (await response.json()) as { devices?: unknown; registered?: unknown };
      if (typeof body.devices === "number") devices = body.devices;
      registered = body.registered === true;
    }
  } catch {
    // The device count is informational; without an answer the device shows as off and can try again.
  }
  return { stage: notifyStage(device, registered), permission: device.permission, endpoint: device.endpoint, devices };
}

export type NotifyCopy = { title: string; text: string };

export function notifyCopy(stage: NotifyStage): NotifyCopy {
  switch (stage) {
    case "on":
      return {
        title: "Notifications are on",
        text: "You'll hear from Kinbot when a bot needs you, finishes a job, or a routine fails. It works with this tab closed, as long as your browser is running. While you're busy at your computer, your phone stays quiet.",
      };
    case "blocked":
      return {
        title: "Notifications are blocked",
        text: "Your browser is blocking them for this site. Open the lock icon next to the address, allow Notifications, then check again.",
      };
    case "insecure":
      return {
        title: "Notifications need a secure address",
        text: "Open Kinbot through its HTTPS address (Tailscale or a Cloudflare link), or from this computer at 127.0.0.1.",
      };
    case "unsupported":
      return {
        title: "This browser can't notify a closed app",
        text: "Use Chrome, Edge or Brave, or install Kinbot as an app. On iPhone and iPad, add Kinbot to the Home Screen first.",
      };
    default:
      return {
        title: "Tell me when a bot needs me",
        text: "Get a notification when a bot asks for approval, finishes a job, or a routine fails, even when this tab is closed.",
      };
  }
}

/** Ask the browser (once) and register this device. A browser exception ("AbortError: …") becomes a sentence a person can act on. */
export async function turnOnNotifications(): Promise<{ ok: boolean; reason?: string }> {
  const result = await enablePushNotifications();
  return result.ok || !result.reason ? result : { ...result, reason: plainReason(result.reason) };
}

/** The browser's errors, in words: our own reasons (gateway, push off) are already sentences and pass through. */
export function plainReason(reason: string): string {
  const browser = /^([A-Za-z]+Error): /.exec(reason);
  if (!browser) return reason;
  if (browser[1] === "AbortError" || /push service/i.test(reason))
    return "This browser has no push service turned on. In Brave, turn on “Use Google services for push messaging” in Settings › Privacy. Or open Kinbot in Chrome, Edge or Firefox.";
  if (browser[1] === "NotAllowedError")
    return "Your browser didn't allow notifications. Check its site settings, then try again.";
  return "Your browser couldn't turn notifications on. Try again, or open Kinbot in Chrome, Edge or Firefox.";
}

export async function turnOffNotifications(): Promise<{ ok: boolean; reason?: string }> {
  return disablePushNotifications();
}

/** Why a test didn't arrive, in the terms a person can act on. `ok` tests have no cause. */
export type TestCause =
  | "permission-denied"
  | "no-subscription"
  | "expired"
  | "vapid"
  | "service"
  | "network"
  | "rate-limited"
  | "too-large"
  | "rejected"
  | "gateway"
  | "unknown";

/** `text` says what happened; `hint` says what to do about it. Both are plain words, never a status code on its own. */
export type TestOutcome = { ok: boolean; text: string; hint?: string; cause?: TestCause; ms?: number };

/** What the gateway's `POST /api/push/test` says: how many sent, and for each one that failed the push service's own answer. */
export type TestAnswer = {
  sent?: unknown;
  removed?: unknown;
  registered?: unknown;
  failures?: unknown;
};

const AGAIN = "Turn notifications off and on again; this device signs up afresh.";

/** The words for one cause. `status` is the push service's HTTP answer, shown only where it helps a person search for it. */
export function testCauseCopy(cause: TestCause, status = 0): { text: string; hint?: string } {
  switch (cause) {
    case "permission-denied":
      return {
        text: "Your browser is blocking notifications for Kinbot.",
        hint: "Click the lock icon next to the address, allow Notifications, then send the test again.",
      };
    case "no-subscription":
      return {
        text: "Kinbot doesn't have this device on its list.",
        hint: "Turn notifications on first. If you already did, turn them off and on again.",
      };
    case "expired":
      return { text: "The push service says this device's sign-up has expired.", hint: AGAIN };
    case "vapid":
      return {
        text: "The push service didn't accept Kinbot's key.",
        hint: `${AGAIN} If it keeps happening, update Kinbot: its notification key changed.`,
      };
    case "service":
      return {
        text: "The push service isn't answering right now.",
        hint: "This isn't about your setup. Try again in a minute.",
      };
    case "network":
      return {
        text: "Kinbot couldn't reach the push service.",
        hint: "Check the internet connection of the computer that runs Kinbot, then try again.",
      };
    case "rate-limited":
      return { text: "The push service asked Kinbot to slow down.", hint: "Wait a minute, then send the test again." };
    case "too-large":
      return {
        text: "The test was too big for the push service.",
        hint: "This shouldn't happen. Update Kinbot and try again.",
      };
    case "rejected":
      return {
        text: `The push service refused the test${status ? ` (error ${status})` : ""}.`,
        hint: AGAIN,
      };
    case "gateway":
      return { text: "Kinbot didn't answer.", hint: "Try again in a moment." };
    default:
      return {
        text: "Your browser's push service didn't take the test. Turn notifications off and on again, then retry.",
      };
  }
}

/** The gateway's answer to a test, as an outcome. Pure: the tests feed it every failure the push services give. */
export function explainTest(answer: TestAnswer, ms?: number): TestOutcome {
  const sent = typeof answer.sent === "number" ? answer.sent : 0;
  if (sent > 0) return { ok: true, text: "Test sent. It should pop up on this device now.", ms };
  const failure = Array.isArray(answer.failures)
    ? (answer.failures as { reason?: unknown; status?: unknown }[]).find((item) => typeof item?.reason === "string")
    : undefined;
  const status = typeof failure?.status === "number" ? failure.status : 0;
  const cause: TestCause =
    answer.registered === false
      ? "no-subscription"
      : failure
        ? (failure.reason as TestCause)
        : typeof answer.removed === "number" && answer.removed > 0
          ? "expired"
          : "unknown";
  return { ok: false, cause, ...testCauseCopy(cause, status), ms };
}

/** Push a test to this device only. `ms` is the round trip to the gateway, not the time the browser takes to show it. */
export async function sendTestNotification(endpoint: string | undefined): Promise<TestOutcome> {
  const blocked = typeof Notification !== "undefined" && Notification.permission === "denied";
  if (blocked) return { ok: false, cause: "permission-denied", ...testCauseCopy("permission-denied") };
  if (!endpoint) return { ok: false, cause: "no-subscription", ...testCauseCopy("no-subscription") };
  const started = performance.now();
  try {
    const response = await fetch("/api/push/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
    if (!response.ok)
      return { ok: false, cause: "gateway", text: `The gateway answered ${response.status}. Try again in a moment.` };
    const answer = (await response.json()) as TestAnswer;
    return explainTest(answer, Math.round(performance.now() - started));
  } catch (error) {
    return { ok: false, cause: "gateway", text: error instanceof Error ? error.message : String(error) };
  }
}

const NUDGE = "kinbot.notify.nudge";

export function nudgeDismissed(): boolean {
  try {
    return localStorage.getItem(NUDGE) === "dismissed";
  } catch {
    return false;
  }
}

export function dismissNudge() {
  try {
    localStorage.setItem(NUDGE, "dismissed");
  } catch {
    // Without storage the card comes back next visit; nothing is lost.
  }
}

/** The card on Home shows only while there is something to turn on, never to someone who said no here or in the browser. */
export function shouldNudge(
  state: NotifyState | null,
  dismissed: boolean,
  turnedOff: boolean = pushTurnedOff(),
): boolean {
  return !!state && state.stage === "off" && state.permission !== "denied" && !dismissed && !turnedOff;
}
