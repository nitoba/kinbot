// The first run's "Take it on your phone" step (issue #288, Pencil section 41): the gateway's view of the phone
// (server/phone-link.mts), the calls, and the three rows the step draws from it. No React here, so the rows are tested alone.
import type { AccessState } from "../api.ts";
import { t } from "../i18n.ts";
import { mobileLink } from "../mobileLink.ts";

export type PhoneStatus = {
  seen: boolean;
  installed: boolean;
  phones: number;
  test: { sentAt: number; arrivedAt: number | null } | null;
};

/** How long the step waits for the test to show on the phone before it says it didn't. */
export const TEST_WAIT_MS = 30_000;

async function call(path: string, init?: RequestInit): Promise<PhoneStatus> {
  const response = await fetch(path, { cache: "no-store", ...init });
  if (!response.ok) throw new Error(t("words.somethingWrong"));
  return (await response.json()) as PhoneStatus;
}

export const phoneApi = {
  status: () => call("/api/phone"),
  /** A test push to every phone that allowed notifications. `again`: "Send again", even while one is on its way. */
  test: (again = false) =>
    call("/api/phone/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ again }),
    }),
};

export type RowState = "done" | "current" | "next" | "failed";
export type PhoneRow = { id: "scan" | "install" | "test"; title: string; sub: string; state: RowState };

/** Whether the test went and hasn't shown on the phone for `TEST_WAIT_MS`. */
export const testLate = (status: PhoneStatus | null, now: number) =>
  !!status?.test && status.test.arrivedAt === null && now - status.test.sentAt >= TEST_WAIT_MS;

/** Whether a test should go now: a phone can get one, and none went (or the last one already arrived and this is a new visit). */
export const shouldTest = (status: PhoneStatus | null, asked: boolean) => !!status && status.phones > 0 && !asked;

/**
 * The step's rows on the computer: scan the code, install, get a test. Each one is done by what the phone did; the first one
 * not done is the current one, with what the page is waiting for in its line.
 */
export function computerRows(status: PhoneStatus | null, now: number): PhoneRow[] {
  const scanned = !!status?.seen;
  const installed = !!status?.installed;
  const arrived = !!status?.test?.arrivedAt;
  const late = testLate(status, now);
  const rows: PhoneRow[] = [
    {
      id: "scan",
      title: t("onboarding.phone.scan"),
      sub: scanned ? t("onboarding.phone.scanned") : t("onboarding.phone.waitingPhone"),
      state: scanned ? "done" : "current",
    },
    {
      id: "install",
      title: t("onboarding.phone.install"),
      sub: installed ? t("onboarding.phone.installed") : t("onboarding.phone.installText"),
      state: installed ? "done" : "next",
    },
    {
      id: "test",
      title: t("onboarding.phone.test"),
      sub: arrived
        ? t("onboarding.phone.arrived")
        : late
          ? t("onboarding.phone.late")
          : status?.test
            ? t("onboarding.phone.waitingTest")
            : t("onboarding.phone.testText"),
      state: arrived ? "done" : late ? "failed" : "next",
    },
  ];
  // The first row not done is where the person is; "Install" waits once the phone is there.
  const current = rows.find((row) => row.state !== "done");
  if (current && current.state === "next") {
    current.state = "current";
    if (current.id === "install") current.sub = t("onboarding.phone.waitingInstall");
  }
  return rows;
}

/** What the phone opens: the address of the way in that is on, or null when none is (the step offers to turn one on). */
export const phoneUrl = (access: AccessState | null): string | null => {
  if (!access) return null;
  const link = mobileLink(access);
  return link.kind === "none" ? null : link.url;
};

/** The host shown under the code and in "On · <host>". */
export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Which way in "Use away from home" turns on: Tailscale where it is installed, else the Cloudflare link, else neither here. */
export function awayRoute(access: AccessState): "tailscale" | "tunnel" | null {
  if (access.tailscale.installed) return "tailscale";
  if (access.tunnel.available) return "tunnel";
  return null;
}

/** Whether a way in is on now. */
export const awayOn = (access: AccessState | null) => !!access && mobileLink(access).kind !== "none";

/** "Send the link by email": a draft in the person's own mail app, with the address in it. */
export const mailLink = (url: string) =>
  `mailto:?subject=${encodeURIComponent(t("onboarding.phone.mailSubject"))}&body=${encodeURIComponent(url)}`;

// ---------- the reminder on Home ----------

const NUDGE = "kinbot.phone.nudge";

export function phoneNudgeDismissed(): boolean {
  try {
    return localStorage.getItem(NUDGE) === "dismissed";
  } catch {
    return false;
  }
}

export function dismissPhoneNudge() {
  try {
    localStorage.setItem(NUDGE, "dismissed");
  } catch {
    // Without storage the reminder comes back next visit; nothing is lost.
  }
}
