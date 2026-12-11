// What the account screens decide, with no React: how strong a password is, which rules it meets, whether an e-mail
// is finished, what to call a device, how many protections are on, how to say a wait. Words come from the catalog
// (shared/i18n/en/account.mts), read when asked, because the language can change while the app runs.
import { t } from "../../i18n.ts";
import type { AccountDetails, AccountDevice } from "../../../../../shared/account.mts";
import { MAX_ACCOUNT_NAME, MAX_ACCOUNT_PASSWORD, MIN_ACCOUNT_PASSWORD } from "../../../../../shared/account.mts";
import { MAX_KEY_NAME } from "../../../../../shared/access-keys.mts";
import type { AccountError } from "./accountApi.ts";

/** What a new password needs here. The gateway takes eight; the design asks for ten, so the page is the stricter one. */
export const NEW_PASSWORD_LENGTH = 10;
/** From here a password is a passphrase: its length is what makes it strong, so it needs no number. */
export const PASSPHRASE_LENGTH = 20;
export { MAX_KEY_NAME, MAX_ACCOUNT_NAME, MAX_ACCOUNT_PASSWORD, MIN_ACCOUNT_PASSWORD };

export type Strength = 0 | 1 | 2 | 3 | 4;

const mixed = (password: string) =>
  password.length >= PASSPHRASE_LENGTH || (/[a-z]/i.test(password) && /\d/.test(password));

/** 0 nothing typed, 1 too short, 2 short of a letter or a number, 3 good, 4 great (fourteen or more). */
export function strengthOf(password: string): Strength {
  if (!password) return 0;
  if (password.length < NEW_PASSWORD_LENGTH) return 1;
  if (!mixed(password)) return 2;
  return password.length < 14 ? 3 : 4;
}

export type Rules = { length: boolean; mix: boolean; same: boolean };

/** The three chips under the password: ten characters, a letter and a number (or a passphrase), and the two the same. */
export const rulesOf = (password: string, repeat: string): Rules => ({
  length: password.length >= NEW_PASSWORD_LENGTH,
  mix: mixed(password),
  same: repeat !== "" && password === repeat,
});

/** The password is good enough to send: the rules of its own, and under the gateway's longest. */
export const passwordOk = (password: string) => strengthOf(password) >= 3 && password.length <= MAX_ACCOUNT_PASSWORD;

/** The repeat has started and already isn't the start of the password: that is the moment to say so. */
export const repeatWrong = (password: string, repeat: string) => repeat !== "" && !password.startsWith(repeat);

export type EmailCheck = "empty" | "typing" | "incomplete" | "ok";

/** "nitoba@exemplo" is incomplete (the end is missing); anything the gateway's own pattern wouldn't take isn't ok. */
export function emailCheck(value: string): EmailCheck {
  const email = value.trim();
  if (!email) return "empty";
  if (!email.includes("@")) return "typing";
  const [local = "", domain = ""] = email.split("@");
  if (!local || !domain || !domain.includes(".") || domain.endsWith(".")) return "incomplete";
  return /^(?!\.)(?!.*\.\.)[A-Za-z0-9_'+\-.]*[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/.test(email)
    ? "ok"
    : "incomplete";
}

export const nameOk = (value: string) => {
  const name = value.trim();
  return name.length >= 1 && name.length <= MAX_ACCOUNT_NAME;
};

/** "4:32": a wait as the clock on the card counts it. */
export function waitText(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export type Daypart = "morning" | "afternoon" | "evening";
export const daypartOf = (hour: number): Daypart =>
  hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";

export const helloText = (name: string, hour = new Date().getHours()) =>
  t(`account.hello.${daypartOf(hour)}` as "account.hello.morning", { name });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "2 hours ago", "há 2 horas": a moment in the page's words. */
export function agoText(at: string | number, now = Date.now()): string {
  const ms = Math.max(0, now - (typeof at === "number" ? at : Date.parse(at)));
  if (!Number.isFinite(ms) || ms < MINUTE) return t("account.ago.now");
  if (ms < HOUR) return t("account.ago.minutes", { count: Math.floor(ms / MINUTE) });
  if (ms < DAY) return t("account.ago.hours", { count: Math.floor(ms / HOUR) });
  if (ms < 30 * DAY) return t("account.ago.days", { count: Math.floor(ms / DAY) });
  if (ms < 365 * DAY) return t("account.ago.months", { count: Math.floor(ms / (30 * DAY)) });
  return t("account.ago.years", { count: Math.floor(ms / (365 * DAY)) });
}

/** What a device is called: "Chrome on Linux", or "App on iPhone" for the installed app, or a plain "Unknown device". */
export function deviceName(device: Pick<AccountDevice, "browser" | "os" | "phone">): string {
  if (device.browser && device.os) return t("account.settings.devices.on", { browser: device.browser, os: device.os });
  if (device.browser) return device.browser;
  if (device.os) return t("account.settings.devices.app", { os: device.os });
  return t("account.settings.devices.unknown");
}

/** Devices still signed in that nobody used for a month: "forgotten", in the protection meter's words. */
export const FORGOTTEN_AFTER = 30 * DAY;

export type Protection = {
  devices: boolean;
  twoSteps: boolean;
  count: number;
  /** Never "good" before the two steps are on: a password alone is the least there can be. */
  level: "great" | "good" | "basic" | "weak";
};

/** The two things the meter counts: no other signed-in device unused for a month, and the two steps. */
export function protectionOf(details: AccountDetails, now = Date.now()): Protection {
  const devices = details.devices.every(
    (device) => !device.signedIn || device.current || now - Date.parse(device.lastSeenAt) < FORGOTTEN_AFTER,
  );
  const twoSteps = details.twoSteps.on;
  return {
    devices,
    twoSteps,
    count: Number(devices) + Number(twoSteps),
    level: twoSteps ? (devices ? "great" : "good") : devices ? "basic" : "weak",
  };
}

/** Devices that are in now, this one first, then the most recently used. */
export const connectedDevices = (details: AccountDetails): AccountDevice[] =>
  details.devices
    .filter((device) => device.signedIn)
    .toSorted((a, b) => Number(b.current) - Number(a.current) || Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));

/** The words for a refusal: one per `code`, and a plain line for the two the gateway never sends. */
export function errorText(error: unknown): string {
  const failure = (error as Partial<AccountError> | null)?.code;
  const retry = (error as Partial<AccountError> | null)?.retryAfterMs ?? 0;
  switch (failure) {
    case "wait":
      return t("account.error.wait", { time: waitText(retry || 60_000) });
    case "name":
      return t("account.error.name", { count: MAX_ACCOUNT_NAME });
    case "key-name":
      return t("account.error.key-name", { count: MAX_KEY_NAME });
    case "password":
      return t("account.error.password", { min: MIN_ACCOUNT_PASSWORD, max: MAX_ACCOUNT_PASSWORD });
    case "wrong":
    case "bad-link":
    case "exists":
    case "not-set-up":
    case "no-account":
    case "signed-out":
    case "code-expired":
    case "email":
    case "color":
    case "two-steps-on":
    case "two-steps-off":
    case "account-unreadable":
    case "localhost-taken":
    case "key-taken":
    case "key-room":
    case "keys-found":
    case "needs-account":
      return t(`account.error.${failure}` as "account.error.wrong");
    case "network":
      return t("account.error.network");
    default:
      return t("account.error.unknown");
  }
}

/** A refusal that says "start from the password again": the code's time ran out. */
export const startsOver = (error: unknown) => (error as Partial<AccountError> | null)?.code === "code-expired";

/** Digits of a pasted code ("418 207" or "418-207"): at most six, nothing else. */
export const digitsOf = (value: string) => value.replace(/\D/g, "").slice(0, 6);

/** A backup code as typed or pasted: trimmed and upper-cased; the gateway's own check decides. */
export const backupOf = (value: string) => value.trim().toUpperCase().slice(0, 32);

/** The command a person runs on the computer where Kinbot is. */
export const COMMANDS = {
  setupLink: "kinbot setup-link",
  password: "kinbot password",
  resetTwoSteps: "kinbot password --reset-2fa",
} as const;

/** The colours the badge offers, in the design's order: the five crew colours, as the avatar palette names them. */
export const BADGE_COLORS = ["green", "blue", "violet", "magenta", "orange"] as const;
export type BadgeColor = (typeof BADGE_COLORS)[number];
