// fork: the one step that turns notifications on ("Tell me when a bot needs me"): what state this device is in, what to
// say about it, and the two calls (turn on, send a test). `components/fork/NotificationsStep.tsx` draws it in Settings
// and on Home; the onboarding (R6) mounts the same component, so there is one place that knows how this works.
import { t } from "../i18n.ts";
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
  const key = stage === "on" || stage === "blocked" || stage === "insecure" || stage === "unsupported" ? stage : "off";
  return { title: t(`notify.stage.${key}.title`), text: t(`notify.stage.${key}.text`) };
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
  if (browser[1] === "AbortError" || /push service/i.test(reason)) return t("notify.reason.push");
  if (browser[1] === "NotAllowedError") return t("notify.reason.denied");
  return t("notify.reason.other");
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

/** The words for one cause. `status` is the push service's HTTP answer, shown only where it helps a person search for it. */
export function testCauseCopy(cause: TestCause, status = 0): { text: string; hint?: string } {
  const AGAIN = t("notify.again");
  switch (cause) {
    case "permission-denied":
      return {
        text: t("notify.test.denied-text"),
        hint: t("notify.test.denied-hint"),
      };
    case "no-subscription":
      return {
        text: t("notify.test.nosub-text"),
        hint: t("notify.test.nosub-hint"),
      };
    case "expired":
      return { text: t("notify.test.expired-text"), hint: AGAIN };
    case "vapid":
      return {
        text: t("notify.test.vapid-text"),
        hint: t("notify.test.vapid-hint", { again: AGAIN }),
      };
    case "service":
      return {
        text: t("notify.test.service-text"),
        hint: t("notify.test.service-hint"),
      };
    case "network":
      return {
        text: t("notify.test.network-text"),
        hint: t("notify.test.network-hint"),
      };
    case "rate-limited":
      return { text: t("notify.test.rate-text"), hint: t("notify.test.rate-hint") };
    case "too-large":
      return {
        text: t("notify.test.large-text"),
        hint: t("notify.test.large-hint"),
      };
    case "rejected":
      return {
        text: t("notify.test.refused-text", { status: status ? t("notify.test.refused-status", { status }) : "" }),
        hint: AGAIN,
      };
    case "gateway":
      return { text: t("notify.test.gateway-text"), hint: t("notify.test.gateway-hint") };
    default:
      return {
        text: t("notify.test.unknown-text"),
      };
  }
}

/** The gateway's answer to a test, as an outcome. Pure: the tests feed it every failure the push services give. */
export function explainTest(answer: TestAnswer, ms?: number): TestOutcome {
  const sent = typeof answer.sent === "number" ? answer.sent : 0;
  if (sent > 0) return { ok: true, text: t("notify.test.sent"), ms };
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
      return { ok: false, cause: "gateway", text: t("notify.test.gatewayStatus", { status: response.status }) };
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
