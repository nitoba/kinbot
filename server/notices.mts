// Pushes about Kinbot itself (the link to T3, the gateway coming back), as opposed to a bot's
// own. They name no bot or room, so a device that has the app in focus is not sent them: the app's
// lamp already shows it.
import { tr } from "./owner-language.mts";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { PRODUCT_NAME } from "../shared/brand.mts";
import type { PushPayload } from "./push.mts";

/** One tag per kind, so a "back" replaces the "lost" it answers on the device and at the push service. */
const LINK_TAG = "kinbot:t3-link";
const RESTART_TAG = "kinbot:restarted";

/** T3 stopped answering, or answers again. */
export function t3LinkNotice(state: "lost" | "back"): PushPayload {
  return state === "lost"
    ? {
        title: PRODUCT_NAME,
        body: tr("push.t3Lost"),
        tag: LINK_TAG,
        url: "/",
        kind: "failed",
        unlessWatching: true,
        topic: "problem",
        timestamp: Date.now(),
      }
    : {
        title: PRODUCT_NAME,
        body: tr("push.t3Back"),
        tag: LINK_TAG,
        url: "/",
        kind: "finished",
        unlessWatching: true,
        topic: "problem",
        timestamp: Date.now(),
      };
}

/** The gateway started after an unexpected stop (a crash, a power cut). */
export function restartNotice(): PushPayload {
  return {
    title: PRODUCT_NAME,
    body: tr("push.restarted"),
    tag: RESTART_TAG,
    url: "/",
    kind: "finished",
    unlessWatching: true,
    topic: "problem",
    timestamp: Date.now(),
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether the gateway that wrote `pidFile` died without saying goodbye. A clean stop removes its own
 * file, so a file naming another process that is gone means the last run ended by force. A first
 * start has no file and says nothing.
 */
export function stoppedUnexpectedly(
  pidFile: string,
  ownPid: number = process.pid,
  isAlive: (pid: number) => boolean = alive,
): boolean {
  let text: string;
  try {
    text = readFileSync(pidFile, "utf8").trim();
  } catch {
    return false;
  }
  const pid = Number(text);
  return Number.isInteger(pid) && pid > 0 && pid !== ownPid && !isAlive(pid);
}

/** One restart notice per window, however often a crash loop restarts the service (systemd retries every 5 s). */
export const RESTART_NOTICE_WINDOW_MS = 30 * 60 * 1000;

/**
 * Whether to say "Kinbot restarted" now: the last notice, stamped in `stampFile`, is older than the window. Stamps the
 * file when it says yes; a stamp it can't write costs at most one extra notice.
 */
export function restartNoticeDue(
  stampFile: string,
  now: number = Date.now(),
  windowMs: number = RESTART_NOTICE_WINDOW_MS,
): boolean {
  let last = 0;
  try {
    last = statSync(stampFile).mtimeMs;
  } catch {
    // no notice yet
  }
  if (now - last < windowMs) return false;
  try {
    writeFileSync(stampFile, String(now));
  } catch {
    // best effort
  }
  return true;
}
