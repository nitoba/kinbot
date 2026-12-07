// fork: pushes about Kinbot itself (the link to T3, the gateway coming back), as opposed to a bot's
// own. They name no bot or room, so a device that has the app in focus is not sent them: the app's
// lamp already shows it.
import { readFileSync } from "node:fs";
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
        body: "Lost the connection to T3. Your bots wait until it is back.",
        tag: LINK_TAG,
        url: "/",
        kind: "failed",
        unlessWatching: true,
        timestamp: Date.now(),
      }
    : {
        title: PRODUCT_NAME,
        body: "Connected to T3 again. Your bots are back to work.",
        tag: LINK_TAG,
        url: "/",
        kind: "finished",
        unlessWatching: true,
        timestamp: Date.now(),
      };
}

/** The gateway started after an unexpected stop (a crash, a power cut). */
export function restartNotice(): PushPayload {
  return {
    title: PRODUCT_NAME,
    body: "Kinbot stopped unexpectedly and is running again.",
    tag: RESTART_TAG,
    url: "/",
    kind: "finished",
    unlessWatching: true,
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
