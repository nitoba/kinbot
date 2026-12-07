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
        text: "You'll hear from Kinbot when a bot needs you, finishes a job, or a routine fails. It works with this tab closed, as long as your browser is running.",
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

export type TestOutcome = { ok: boolean; text: string; ms?: number };

/** Push a test to this device only. `ms` is the round trip to the gateway, not the time the browser takes to show it. */
export async function sendTestNotification(endpoint: string | undefined): Promise<TestOutcome> {
  if (!endpoint) return { ok: false, text: "This device isn't registered for notifications yet. Turn them on first." };
  const started = performance.now();
  try {
    const response = await fetch("/api/push/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
    if (!response.ok) return { ok: false, text: `The gateway answered ${response.status}. Try again in a moment.` };
    const { sent } = (await response.json()) as { sent?: unknown };
    const ms = Math.round(performance.now() - started);
    return typeof sent === "number" && sent > 0
      ? { ok: true, text: "Test sent. It should pop up on this device now.", ms }
      : {
          ok: false,
          text: "Your browser's push service didn't take the test. Turn notifications off and on again, then retry.",
          ms,
        };
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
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
