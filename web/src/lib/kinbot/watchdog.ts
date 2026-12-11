// The gateway's stuck-thread watchdog (`GET /api/watchdog`, server/watchdog.mts) as Kinbot's screens read it: a
// task that loops, keeps failing, has been quiet for an hour or has waited over two hours for an answer. The gateway
// only observes; nothing here stops a run. One poll serves every screen that shows it (the conversation's notice, a
// Work card, the Needs you page), and it runs only while one of them is on screen.
import { useSyncExternalStore } from "react";
import { t } from "../i18n.ts";

export type StuckSignal = {
  signal: "looping" | "failing" | "quiet" | "card";
  detail: string;
  /** The run the notice is about (#57): an action on it must be for that run, not whatever is going by then. */
  runId?: string;
  /** When that run started (ISO): what a dismissal of this notice is for, so a new stuck run is a new notice. */
  since?: string;
};
export type StuckMap = Readonly<Record<string, StuckSignal>>;

const SIGNALS = new Set<string>(["looping", "failing", "quiet", "card"]);
export const WATCHDOG_POLL_MS = 20_000;

/** What the gateway sent, keeping the entries that are well formed: one bad entry never hides the others. */
export function parseStuck(value: unknown): StuckMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, StuckSignal> = {};
  for (const [threadId, entry] of Object.entries(value)) {
    if (!entry || typeof entry !== "object") continue;
    const { signal, detail, runId, since } = entry as Record<string, unknown>;
    if (typeof signal === "string" && SIGNALS.has(signal) && typeof detail === "string" && detail.trim())
      result[threadId] = {
        signal: signal as StuckSignal["signal"],
        detail: detail.trim(),
        ...(typeof runId === "string" && runId ? { runId } : {}),
        ...(typeof since === "string" && !Number.isNaN(Date.parse(since)) ? { since } : {}),
      };
  }
  return result;
}

/** The notice's headline: the bot is the subject. A card that waited long is a reminder, not a fault. */
export function stuckTitle(botName: string, signal: StuckSignal["signal"]): string {
  return signal === "card" ? t("wd.stuckWaiting", { name: botName }) : t("wd.stuckMaybe", { name: botName });
}

/** The detail as a sentence ("No progress for over an hour."). */
export const stuckSentence = (detail: string) => (/[.!?]$/.test(detail) ? detail : `${detail}.`);

let cache: StuckMap = {};
/** Notices this page already acted on (`thread:run`): they stay out of the list until the gateway's next scan has caught up. */
const handled = new Set<string>();
const withoutHandled = (map: StuckMap): StuckMap =>
  Object.fromEntries(
    Object.entries(map).filter(([id, signal]) => !(signal.runId && handled.has(`${id}:${signal.runId}`))),
  );
let timer: ReturnType<typeof setInterval> | undefined;
let inflight: AbortController | undefined;
const listeners = new Set<() => void>();
const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

async function refresh() {
  if (!visible()) return;
  inflight?.abort();
  const request = new AbortController();
  inflight = request;
  try {
    const response = await fetch("/api/watchdog", { cache: "no-store", signal: request.signal });
    if (!response.ok) throw new Error("watchdog unavailable");
    const next = parseStuck(await response.json());
    if (inflight !== request) return;
    cache = withoutHandled(next);
  } catch {
    // A superseded request says nothing about the current one; any other failure clears what was shown.
    if (inflight !== request || request.signal.aborted) return;
    cache = {};
  }
  for (const listener of listeners) listener();
}

/**
 * A "Try again" or "Stop" on this run went through: its notice is gone now, not at the gateway's next scan (a minute away,
 * and the page's poll is another twenty seconds behind that). A different run of the same thread is a different notice.
 */
export function markStuckHandled(threadId: string, runId: string | undefined) {
  if (!runId) return;
  handled.add(`${threadId}:${runId}`);
  if (handled.size > 200) handled.delete(handled.values().next().value!);
  cache = withoutHandled(cache);
  for (const listener of listeners) listener();
}

/** Forgets what was acted on (a page that starts over, and tests: run ids repeat there, never in the app). */
export function forgetHandledStuck() {
  handled.clear();
}

const wake = () => {
  if (visible()) void refresh();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refresh();
    timer = setInterval(() => void refresh(), WATCHDOG_POLL_MS);
    document.addEventListener("visibilitychange", wake);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    timer = undefined;
    document.removeEventListener("visibilitychange", wake);
    inflight?.abort();
    inflight = undefined;
  };
}

const EMPTY: StuckMap = {};
const unsubscribed = () => () => {};
const snapshot = () => cache;
const serverSnapshot = () => EMPTY;

/** Every thread the watchdog flagged, by id. Nothing is polled while `enabled` is false or nobody subscribes. */
export function useStuckThreads(enabled = true): StuckMap {
  const map = useSyncExternalStore(enabled ? subscribe : unsubscribed, snapshot, serverSnapshot);
  return enabled ? map : EMPTY;
}

/**
 * What the watchdog says about a thread that is the bot's to answer for: a loop, repeated failures, an hour of silence.
 * A "card" waiting long is a reminder that the answer is the person's, so it is not stuck.
 */
export const isStuckSignal = (signal: StuckSignal | undefined): signal is StuckSignal =>
  !!signal && signal.signal !== "card";

type Shell = { activeRunId?: string | null } | undefined;

/**
 * The notices that are still about what the thread is doing. The gateway scans once a minute and this page polls every
 * twenty seconds, so a notice can outlive its run by a minute and a half: after a retry, the thread is on a new run and the
 * old run's notice is history. A thread this page does not know is left alone (the actions check again before they act).
 */
export function liveStuck(map: StuckMap, shells: Readonly<Record<string, Shell>>): StuckMap {
  const entries = Object.entries(map).filter(([id, signal]) => {
    const shell = shells[id];
    if (!shell) return true;
    return !!shell.activeRunId && (!signal.runId || shell.activeRunId === signal.runId);
  });
  return entries.length === Object.keys(map).length ? map : Object.fromEntries(entries);
}
